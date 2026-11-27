import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import path from 'node:path'

export async function checkWorkLedger({page,rpc,projectId,output,pass}) {
  const button=name=>page.getByRole('button',{name,exact:true})
  const field=name=>page.getByLabel('台账'+name,{exact:true})
  const read=()=>rpc('query',{operation:'work_ledger',projectId})
  const filePath='docs/evidence.txt'
  const source=await rpc('write',{operation:'save',projectId,path:filePath,content:'UI evidence fixture\n',revision:null})
  const open=async()=>{
    await button('添加项目内容').click()
    await button('项目知识').click()
    await button('制作台账').click()
    await field('类别').waitFor()
  }
  await open()
  await field('类别').selectOption('evidence')
  await field('状态').selectOption('fact')
  await field('内容').fill('保存实际文件的验收证据')
  await field('来源类型').selectOption('file')
  await field('来源').fill(filePath)
  await button('保存记录').click()
  await page.getByRole('status').filter({hasText:'已保存台账'}).waitFor()
  const saved=await read(),[entry]=saved.entries
  assert.equal(entry.evidence.revision,source.revision)
  await page.getByText('来源校验',{exact:true}).click()
  await page.getByText(source.revision,{exact:true}).waitFor()
  await page.screenshot({path:path.join(output,'work-ledger-evidence.png')})
  await button('关闭项目知识').click()
  await page.getByRole('dialog',{name:'项目知识',exact:true}).waitFor({state:'detached'})
  await open()
  await field('记录').selectOption(entry.id)
  const draft='在旧修订上仍保留的证据说明'
  await field('内容').fill(draft)
  const hypothesis={id:randomUUID(),kind:'hypothesis',state:'inference',text:'假设上次失败来自源数据',source:{kind:'reference',value:'维护者观察'}}
  const concurrent=await rpc('write',{operation:'work_ledger_save',projectId,revision:saved.revision,entry:hypothesis})
  await button('保存记录').click()
  await page.getByRole('alert').filter({hasText:/项目台账已变化/}).waitFor()
  assert.equal(await field('内容').inputValue(),draft)
  assert.deepEqual(await read(),concurrent)
  await button('刷新').click()
  await field('记录').locator('option').filter({hasText:hypothesis.text}).waitFor({state:'attached'})
  await button('保存记录').click()
  await page.getByRole('status').filter({hasText:'已保存台账'}).waitFor()
  const final=await read()
  assert.deepEqual(final.entries.map(({kind,state,text})=>({kind,state,text})),[
    {kind:'evidence',state:'fact',text:draft},{kind:'hypothesis',state:'inference',text:hypothesis.text}
  ])
  await field('记录').selectOption('')
  await field('内容').fill('后续需要复跑场景')
  await field('来源').fill('用户待确认的场景')
  await button('保存记录').click()
  await page.getByRole('status').filter({hasText:'已保存台账'}).waitFor()
  const requirement=(await read()).entries[2]
  assert.equal(requirement.kind,'requirement')
  assert.equal(requirement.state,'unverified')
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),await page.evaluate(()=>innerWidth))
  pass('真实界面保存文件证据、推断和未验需求，重开回读，旧修订保留草稿并可刷新后保存')
}
