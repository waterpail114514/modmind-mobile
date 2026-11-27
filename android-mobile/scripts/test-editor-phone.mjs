// Isolated editor fixture on the installed dev.modmind debug APK.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {execFile} from 'node:child_process'
import {promisify} from 'node:util'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const {phoneRpc}=await import('./phone-rpc.mjs')
const {phonePage}=await import('./phone-page.mjs')
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const run=promisify(execFile)
const command=async (args,encoding='utf8')=>(await run(adb,['-d',...args],{encoding,timeout:15000,maxBuffer:12*1024*1024})).stdout
const stamp=Date.now(),output=path.resolve(import.meta.dirname,'../test-results/editor-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const fixture=await phoneRpc('create',{name:'真机编辑器验证 '+stamp.toString(36),namespace:'editor_phone_'+stamp,kind:'modpack'})
const projectId=fixture.id
await fs.writeFile(path.join(output,'fixture.json'),JSON.stringify({projectId,namespace:fixture.namespace}))
const {page,close}=await phonePage()
const errors=[]
page.on('pageerror',error=>errors.push(error.message))
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.editor-tabs.v1','modmind.mobile.drafts']
const prior=await page.evaluate(keys=>keys.map(key=>[key,localStorage.getItem(key)]),keys)
const editor=page.locator('.cm-content'),scroller=page.locator('.cm-scroller')
const button=name=>page.getByRole('button',{name,exact:true})
const row=name=>page.locator('button.file-row').filter({has:page.getByText(name,{exact:true})})
const read=file=>phoneRpc('query',{operation:'read',projectId,path:file})
const state=()=>editor.evaluate(element=>{
  const state=element.cmTile.root.view.state
  return {text:state.doc.toString(),anchor:state.selection.main.anchor,head:state.selection.main.head}
})
const settled=()=>page.waitForFunction(()=>[...document.querySelectorAll('dialog[open] .sheet-surface')].every(element=>{
  const transform=getComputedStyle(element).transform
  return transform==='none'||Math.abs(new DOMMatrix(transform).m42)<.3
}))
let bounds,succeeded=false
const tap=async locator=>{
  await locator.scrollIntoViewIfNeeded()
  await settled()
  const point=await locator.evaluate(element=>{const r=element.getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2,width:innerWidth}})
  const scale=bounds.width/point.width
  await command(['shell','input','tap',String(Math.round(bounds.left+point.x*scale)),String(Math.round(bounds.top+point.y*scale))])
}
const openTools=async()=>{
  await tap(button('添加项目内容'))
  await tap(button('项目文件'))
  await page.getByLabel('文件列表操作').waitFor()
}
try{
  const first='phone-editor.js',second='phone-editor.yaml'
  const initial=Array.from({length:120},(_,index)=>'const line'+index+' = '+index+';').join('\n')
  for(const [file,content] of [[first,initial],[second,'game: "1.21.1"\n']])await phoneRpc('write',{operation:'save',projectId,path:file,content,revision:null})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  await button('当前项目').waitFor({timeout:30000})
  const dump='/data/local/tmp/modmind-editor-window.xml'
  await command(['shell','uiautomator','dump',dump])
  const xml=await command(['shell','cat',dump])
  const web=xml.match(/<node\b[^>]*class="android\.webkit\.WebView"[^>]*>/)?.[0]
  const dimensions=web?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)
  assert.ok(dimensions,'Android WebView bounds')
  bounds={left:+dimensions[1],top:+dimensions[2],width:+dimensions[3]-Number(dimensions[1])}
  await openTools()
  await tap(row(first))
  await editor.locator('.cm-line span').filter({hasText:/^const$/}).first().waitFor()
  await tap(button('返回文件列表'))
  await tap(row(second))
  await editor.locator('.cm-line span').filter({hasText:'"1.21.1"'}).first().waitFor()
  await tap(button('打开标签 '+first))
  await page.getByText('已保存',{exact:true}).waitFor()
  // Tap a visible line so the system keyboard opens through the real WebView.
  await tap(editor.locator('.cm-line').first())
  const ime=(await command(['shell','dumpsys','input_method']))
  assert.match(ime,/mInputShown=true|mIsInputViewShown=true/,'native IME is shown')
  await editor.evaluate(element=>element.cmTile.root.view.dispatch({selection:{anchor:0}}))
  await command(['shell','input','text','x'])
  await page.waitForFunction(()=>document.querySelector('.cm-content')?.cmTile?.root?.view.state.doc.toString().startsWith('xconst'))
  await command(['shell','input','keyevent','4'])
  const browser=await page.context().newCDPSession(page)
  await editor.focus()
  await editor.press('Control+a')
  await browser.send('Input.imeSetComposition',{text:'const = ;',selectionStart:9,selectionEnd:9})
  await browser.send('Input.insertText',{text:'const = ;'})
  await page.locator('.cm-lintRange-error').first().waitFor()
  await fs.writeFile(path.join(output,'syntax.png'),await command(['exec-out','screencap','-p'],'buffer'))
  const dirty=initial+'\n// 手机草稿'
  await editor.press('Control+a')
  await browser.send('Input.insertText',{text:dirty})
  await page.locator('.cm-lintRange-error').first().waitFor({state:'detached'})
  assert.equal((await state()).text,dirty)
  await editor.evaluate(element=>{
    const view=element.cmTile.root.view
    view.dispatch({selection:{anchor:0,head:view.state.doc.line(1).to}})
    view.scrollDOM.scrollTop=300
  })
  await tap(button('打开标签 '+second))
  assert.equal((await read(second)).content,'game: "1.21.1"\n')
  await tap(button('打开标签 '+first))
  await page.getByText('有未保存修改',{exact:true}).waitFor()
  await page.waitForFunction(()=>Math.abs(document.querySelector('.cm-scroller').scrollTop-300)<5)
  const selected=await state()
  assert.equal(selected.text,dirty)
  assert.deepEqual([selected.anchor,selected.head],[0,'const line0 = 0;'.length])
  await fs.writeFile(path.join(output,'tabs.png'),await command(['exec-out','screencap','-p'],'buffer'))
  await tap(button('关闭标签 '+first))
  await page.reload()
  await openTools()
  await button('打开标签 '+second).waitFor()
  await tap(row(first))
  await page.getByText('已恢复本机草稿',{exact:true}).waitFor()
  assert.equal((await state()).text,dirty)
  await tap(button('保存'))
  await page.getByText('已保存',{exact:true}).waitFor()
  assert.equal((await read(first)).content,dirty)
  assert.equal((await read(second)).content,'game: "1.21.1"\n')
  assert.ok(await scroller.isVisible())
  const viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,scrollWidth:document.documentElement.scrollWidth}))
  assert.equal(viewport.width,viewport.scrollWidth)
  assert.deepEqual(errors,[])
  const result={passed:true,projectId,viewport,checks:['Native Android tap and visible IME with adb text input','JavaScript and YAML highlighting and syntax error cleared after repair','Selection, scroll and draft restored across tabs','Unsaved Unicode content recovered after reload and saved to the correct file']}
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify(result,null,2))
  console.log(JSON.stringify(result,null,2))
  succeeded=true
}finally{
  if(succeeded){
    await phoneRpc('project',{operation:'delete',projectId,confirmed:true})
    const entry=(await phoneRpc('recycle',{operation:'list'})).entries.find(item=>item.projectId===projectId)
    if(entry)await phoneRpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
  }
  await page.evaluate(values=>{for(const [key,value] of values){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)}},prior).catch(()=>{})
  await page.reload().catch(()=>{})
  await close()
}
