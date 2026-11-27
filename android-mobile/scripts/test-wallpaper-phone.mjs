import fs from 'node:fs/promises'
import path from 'node:path'
import {execFileSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import assert from 'node:assert/strict'
import {PNG} from 'pngjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc} from './phone-rpc.mjs'
import {setTimeout as wait} from 'node:timers/promises'
process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const issue=(...args)=>execFileSync(adb,['-d',...args],{encoding:'utf8',timeout:10000})
const tag='mm-bg-'+randomUUID().slice(0,8)
const output=path.resolve(import.meta.dirname,'../test-results/wallpaper-phone',tag)
await fs.mkdir(output,{recursive:true})
const names=[tag+'.png',tag+'.mp4',tag+'-invalid.mp4'], locals=names.map(name=>path.join(output,name))
const png=new PNG({width:160,height:96})
for(let i=0;i<png.width*png.height;i++)png.data.set([20,i%160,110,255],i*4)
await fs.writeFile(locals[0],PNG.sync.write(png))
const ffmpeg=process.env.MODMIND_TEST_FFMPEG||execFileSync('python',['-c','import imageio_ffmpeg; print(imageio_ffmpeg.get_ffmpeg_exe())'],{encoding:'utf8'}).trim()
execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-f','lavfi','-i','testsrc2=size=160x96:rate=12','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-movflags','+faststart',locals[1]])
await fs.writeFile(locals[2],Buffer.from('invalid mp4'))
const remote=names.map(name=>'/sdcard/Download/'+name)
const pushed=[]
const {page,close}=await phonePage(),button=name=>page.getByRole('button',{name,exact:true})
async function native(method,input={}){
  return page.evaluate(({method,input})=>new Promise((resolve,reject)=>{
    const prev=window.__modmindReply,id=crypto.randomUUID()
    const timer=setTimeout(()=>{window.__modmindReply=prev;reject(Error('native timeout'))},15000)
    window.__modmindReply=(key,packet)=>{if(key!==id){prev(key,packet);return}window.__modmindReply=prev;clearTimeout(timer);packet.ok?resolve(packet.value):reject(Error(packet.error?.message))}
    window.ModMindNative.invoke(id,method,JSON.stringify(input))
  }),{method,input})
}
const state=()=>native('wallpaper',{operation:'read'})
async function settings(){
  await button('切换项目').click();await button('设置').click();await button('外观与使用').click()
  await page.locator('summary').filter({hasText:'工作台背景'}).click()
}
function scan(){
  const file='/data/local/tmp/'+tag+'.xml'
  try{issue('shell','uiautomator','dump',file);return issue('shell','cat',file).match(/<node\b[^>]+>/g)??[]}finally{issue('shell','rm','-f',file)}
}
function tap(node){
  const [,l,t,r,b]=node.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/).map(Number)
  issue('shell','input','tap',String(Math.floor((l+r)/2)),String(Math.floor((t+b)/2)))
}
async function choose(index){
  await button(index===0?'选择背景图片':'选择背景视频').click()
  let searched=false
  for(let i=0;i<10;i++){
    const nodes=scan().map(n=>n.replaceAll('&#10;','').replaceAll('&#13;',''))
    const match=nodes.find(n=>(n.includes('text="'+names[index]+'"')||n.includes('content-desc="'+names[index]+'"')||n.includes('text="'+names[index].slice(0,-4)+'"'))&&!n.includes('android.widget.EditText'))
    if(match){tap(match);return}
    // Search only within Android DocumentsUI and only for our unique fixture.
    const search=nodes.find(n=>/documentsui|com\.coloros\.filemanager/.test(n)&&(/resource-id="[^"]*:id\/(?:option_menu_search|action_search)"/.test(n)||/content-desc="(搜索|Search)/.test(n)))
    if(!searched&&search){tap(search);issue('shell','input','text',names[index]);issue('shell','input','keyevent','KEYCODE_ENTER');searched=true}
    await wait(350)
  }
  throw Error('系统文件选择器未找到临时背景素材')
}
let touched=false,picker=false
const savedTheme=(await phoneRpc('settings',{operation:'read'})).theme
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
let fixture
try{
  assert.equal((await state()).kind,'default','检测到已有自定义背景，须保留用户媒体')
  fixture=await phoneRpc('create',{kind:'mod',name:'背景验收',namespace:'background_'+Date.now()})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixture.id);await page.reload()
  for(let i=0;i<3;i++){
    issue('push',locals[i],remote[i]);pushed.push(remote[i])
    issue('shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+remote[i])
  }
  await settings();await button('应用背景色').click()
  await page.locator('summary').filter({hasText:'工作台背景 · 纯色'}).waitFor()
  touched=true;await button('关闭设置').click()
  await page.locator('.mobile-backdrop').waitFor();await settings()
  picker=true;await choose(0);picker=false
  await page.locator('summary').filter({hasText:'工作台背景 · 图片'}).waitFor()
  await button('关闭设置').click();await page.waitForFunction(()=>document.querySelector('.mobile-backdrop img')?.naturalWidth===160)
  await page.screenshot({path:path.join(output,'image.png')})
  for(const theme of ['dark','light']){
    await settings()
    await page.getByLabel('主题模式').selectOption(theme)
    await page.waitForFunction(mode=>document.documentElement.dataset.themeMode===mode,theme)
    await button('关闭设置').click()
    await page.locator('dialog[aria-label="设置"]').waitFor({state:'detached'})
    await page.waitForFunction(()=>document.querySelector('.mobile-backdrop img')?.naturalWidth===160)
    await page.screenshot({path:path.join(output,'image-'+theme+'.png')})
  }
  await settings();await page.getByLabel('主题模式').selectOption(savedTheme);await button('关闭设置').click()
  await settings();picker=true;await choose(1);picker=false
  await page.locator('summary').filter({hasText:'工作台背景 · 视频'}).waitFor();await button('关闭设置').click()
  await page.waitForFunction(()=>document.querySelector('.mobile-backdrop video')?.currentTime>.08)
  issue('shell','input','keyevent','KEYCODE_HOME')
  let unloaded=false
  for(let i=0;i<12;i++){await wait(300);unloaded=await page.evaluate(()=>(document.hidden||window.__modmindActivityPaused)&&!document.querySelector('.mobile-backdrop video'));if(unloaded)break}
  assert.ok(unloaded,'后台视频元素应已卸载')
  issue('shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity')
  await page.waitForFunction(()=>document.querySelector('.mobile-backdrop video')?.currentTime>.08)
  await settings();const current=await state();picker=true;await choose(2);picker=false
  await page.getByRole('alert').filter({hasText:/背景未更换/}).waitFor()
  assert.deepEqual(await state(),current)
  await button('恢复主题背景').click()
  await page.locator('summary').filter({hasText:'工作台背景 · 跟随主题'}).waitFor()
  touched=false;await button('关闭设置').click()
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({photo:[160,96],themes:['light','dark'],video:'H.264 MP4',systemPicker:true,playback:true,pauseInBackground:true,invalidPreservesPrevious:true,restored:true},null,2))
  console.log('PASS 真实系统选图/视频、图片解码、MP4 前台播放/后台卸载、无效输入恢复和恢复主题')
}finally{
  try{
    if(picker)issue('shell','input','keyevent','KEYCODE_BACK')
    if(touched)issue('shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity')
    if(touched)await native('wallpaper',{operation:'reset'})
    for(const file of pushed)issue('shell','rm','-f',file)
    const current=await phoneRpc('settings',{operation:'read'})
    if(current.theme!==savedTheme)await phoneRpc('settings',{operation:'save',revision:current.revision,patch:{theme:savedTheme}})
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior)
    if(fixture){
      await phoneRpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const entry=(await phoneRpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id)
      if(entry)await phoneRpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
    }
    await page.reload().catch(()=>{})
  }finally{await close()}
}
