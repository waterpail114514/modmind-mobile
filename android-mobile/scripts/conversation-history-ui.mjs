import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'

export const historyMessage=index=>`历史验收消息 ${String(index).padStart(3,'0')}`

export function historyFixture(conversationId) {
  const time=new Date().toISOString()
  const events=Array.from({length:350},(_,index)=>{
    const turnId=randomUUID(),runId=randomUUID()
    const common={conversationId,generation:0,turnId,runId,time}
    return [
      {...common,eventId:randomUUID(),sequence:index*2+1,kind:'user',payload:{prompt:historyMessage(index+1)}},
      {...common,eventId:randomUUID(),sequence:index*2+2,kind:'output',payload:{...common,kind:'answer',content:`第 ${index+1} 条历史回复`}}
    ]
  }).flat()
  return events.map(event=>JSON.stringify(event)).join('\n')+'\n'
}

export async function checkConversationHistory({page,rpc,projectId,conversationId,otherId,output,pass}) {
  const button=name=>page.getByRole('button',{name,exact:true})
  const open=async title=>{
    await button('对话历史').click()
    await page.getByRole('button',{name:new RegExp(title)}).first().click()
  }
  const conversation=page.locator('.conversation')
  const turnAtTop=()=>conversation.evaluate(el=>{
    const top=el.getBoundingClientRect().top
    const turn=[...el.querySelectorAll('[data-turn-id]')].find(turn=>turn.getBoundingClientRect().bottom>top)
    return {id:turn?.dataset.turnId,top:turn?.getBoundingClientRect().top}
  })
  const read=selector=>rpc('ai',{operation:'read',projectId,conversationId,...selector})
  const tail=await read({tail:true}),prior=await read({beforeSequence:tail.windowStart})
  assert.deepEqual(tail.events.map(event=>event.sequence),Array.from({length:100},(_,i)=>601+i))
  assert.deepEqual(prior.events.map(event=>event.sequence),Array.from({length:100},(_,i)=>501+i))
  await open('长历史夹具')
  await page.getByText(historyMessage(350),{exact:true}).waitFor()
  assert.equal(await conversation.locator('.chat-turn').count(),50)
  assert.equal(await page.getByText(historyMessage(300),{exact:true}).count(),0)

  const older=button('读取更早的记录')
  await conversation.evaluate(el=>{el.scrollTop=0})
  await older.waitFor()
  await page.waitForFunction(()=>document.querySelector('.conversation').scrollTop===0)
  const first=await turnAtTop()
  await older.click()
  await page.getByText(historyMessage(251),{exact:true}).waitFor({state:'attached'})
  assert.ok(first.id)
  const retained=await conversation.locator(`[data-turn-id="${first.id}"]`).evaluate(turn=>turn.getBoundingClientRect().top)
  assert.ok(Math.abs(retained-first.top)<=4,`Scroll anchor moved ${retained-first.top}px`)
  for(const index of [201,151,101,51,1]){
    await older.click()
    await page.getByText(historyMessage(index),{exact:true}).waitFor({state:'attached'})
    assert.ok(await conversation.locator('.chat-turn').count()<=120)
  }
  assert.equal(await older.count(),0)
  assert.equal(await page.getByText(historyMessage(350),{exact:true}).count(),0)
  await button('读取较新的记录').click()
  await older.waitFor()
  await button('回到最新消息').click()
  await page.getByText(historyMessage(350),{exact:true}).waitFor()
  await page.screenshot({path:path.join(output,'conversation-history.png')})
  if(otherId){
    await open('短历史夹具')
    await page.getByText('今天想做点什么？',{exact:true}).waitFor()
    assert.equal(await conversation.locator('.chat-turn').count(),0)
    await open('长历史夹具')
    await page.getByText(historyMessage(350),{exact:true}).waitFor()
    assert.equal(await conversation.locator('.chat-turn').count(),50)
  }
  pass('700 条实际日志按位置分页，保留阅读锚点和最新区，每个窗口最多 240 条事件')
}
