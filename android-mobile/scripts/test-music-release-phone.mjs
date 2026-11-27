import {verifyFixtureVault} from './phone-publishing-account.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {randomUUID} from 'node:crypto'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import midiLib from '@tonejs/midi'
import {execFileSync} from 'node:child_process'
process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/music-release-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const {page,close}=await phonePage()
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const projects=await ids(), checks=[]
const button=name=>page.getByRole('button',{name,exact:true})
let fixture
try {
  fixture=await rpc('create',{kind:'modpack',name:'乐谱和发布验收',namespace:'music_'+Date.now()})
  const projectId=fixture.id
  const archive=await rpc('write',{operation:'export',projectId,version:'1.2.3',requestId:randomUUID(),summary:'隔离工程验收'})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  async function openTool(name){
    await button('添加项目内容').click()
    if(!await button(name).isVisible())await page.getByText('更多工具',{exact:true}).click()
    await button(name).click()
  }
  const scriptPath='overrides/scripts/diagnostic.zs'
  const writeScript=(content,revision)=>rpc('write',{operation:'save',projectId,path:scriptPath,content,revision})
  const checkScript=revision=>rpc('project',{operation:'modpack_script_check',projectId,path:scriptPath,revision})
  const badText='// recipe\nval ingredient = ;'
  const bad=await writeScript(badText,null)
  const diagnostic=await checkScript(bad.revision)
  assert.equal(diagnostic.diagnostic.line,2)
  assert.equal(diagnostic.role,'crafttweaker')
  const good=await writeScript('// < in a comment\nval i = <item:minecraft:copper_ingot>;\nval smaller = 2 < 3;',bad.revision)
  const repaired=await checkScript(good.revision)
  assert.equal(repaired.syntax,'valid')
  assert.equal(repaired.runtime,'not_run')
  await assert.rejects(checkScript(bad.revision),/CONFLICT|脚本已变化/)
  await rpc('write',{operation:'restore',projectId,path:scriptPath,revision:good.revision})
  assert.equal((await rpc('query',{operation:'read',projectId,path:scriptPath})).content,badText)
  checks.push('手机 Java 解析 CraftTweaker 括号、比较和注释，定位第 2 行、拒绝旧修订并恢复原脚本')
  const notes=Array.from({length:12},()=>[]);notes[0]=[0,8];const drums=Array(16).fill(false);drums[3]=true
  const legacy=await rpc('write',{operation:'save',projectId,path:'music/studio.json',revision:null,content:JSON.stringify({version:1,mode:'music',bpm:132,notes,drums})})
  await openTool('音乐制作')
  await button('导出旧 MIDI').click()
  const midiCard=page.locator('.music-studio [data-artifact-id]');await midiCard.waitFor()
  const midiResponse=await fetch('http://127.0.0.1:19087/artifact/'+await midiCard.getAttribute('data-artifact-id'),{headers:{'x-modmind-token':phoneToken()}})
  assert.equal(midiResponse.status,200)
  const midi=new midiLib.Midi(await midiResponse.arrayBuffer())
  assert.equal(Math.round(midi.header.tempos[0].bpm),132)
  assert.deepEqual(midi.tracks[0].notes.map(n=>n.name),Array(8).fill('C5'));assert.ok(midi.tracks.some(t=>t.channel===9&&t.notes.length===4))
  assert.equal((await rpc('query',{operation:'read',projectId,path:'music/studio.json'})).revision,legacy.revision)
  checks.push('旧版草稿导出标准 MIDI 后逐轨读取速度、音高和鼓点，源文件修订保持一致')
  await page.waitForFunction(()=>document.querySelector('.music-studio .primary-button')?.disabled===false)
  const music=page.frames().find(f=>f.url().includes('/beepbox/'))
  assert.ok(music)
  const composed=await music.evaluate(()=>{
    const song=editor.doc.song.toJsonObject()
    song.beatsPerMinute=154
    song.channels[0].patterns[0].notes=[{pitches:[45],points:[{tick:0,pitchBend:0,volume:100},{tick:2,pitchBend:0,volume:90}]}]
    editor.doc.song.fromJsonObject(song); editor.doc.notifier.changed()
    return editor.doc.song.toBase64String()
  })
  await button('保存乐谱').click()
  await page.getByText('已保存到 music/studio.json',{exact:true}).waitFor()
  const song=JSON.parse((await rpc('query',{operation:'read',projectId,path:'music/studio.json'})).content)
  assert.equal(song.music.beepboxSong,composed)
  await button('关闭音乐制作').click()
  await openTool('音乐制作')
  await page.waitForFunction(()=>document.querySelector('.music-studio .primary-button')?.disabled===false)
  const reopened=page.frames().find(f=>f.url().includes('/beepbox/'))
  assert.deepEqual(await reopened.evaluate(()=>[editor.doc.song.tempo,editor.doc.song.channels[0].patterns[0].notes.length]),[154,1])
  const session=await page.context().newCDPSession(page)
  async function touch(name){
    const loc=reopened.getByRole('button',{name,exact:true})
    await loc.scrollIntoViewIfNeeded()
    const box=await loc.boundingBox()
    assert.ok(box)
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+box.width/2,y:box.y+box.height/2}]})
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  }
  await touch('试听')
  await reopened.getByRole('button',{name:'停止试听',exact:true}).waitFor()
  assert.equal(await reopened.evaluate(()=>editor.doc.synth.playing),true)
  await touch('停止试听')
  await reopened.getByRole('button',{name:'试听',exact:true}).waitFor()
  assert.equal(await reopened.evaluate(()=>editor.doc.synth.playing),false)
  await touch('试听');await reopened.getByRole('button',{name:'停止试听',exact:true}).waitFor()
  const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
  try{
    execFileSync(adb,['-d','shell','input','keyevent','KEYCODE_HOME'])
    await reopened.waitForFunction(()=>!editor.doc.synth.playing,{},{timeout:6000,polling:200})
  }finally{execFileSync(adb,['-d','shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity'])}
  await page.screenshot({path:path.join(output,'music.png'),timeout:9000})
  await button('关闭音乐制作').click()
  await page.locator('iframe[title="BeepBox 音乐编辑器"]').waitFor({state:'detached'})
  assert.ok(reopened.isDetached())
  checks.push('真机写入音符、速度并重开，触摸试听与停止，退出时编辑器已卸载')
  await openTool('导出整合包')
  const artifact=page.locator('[data-artifact-id="'+archive.id+'"]')
  await artifact.locator('summary').filter({hasText:'发布预检'}).click()
  await artifact.getByLabel('目标项目 ID').fill('fixture')
  await artifact.getByLabel('作品版本').fill('1.2.3')
  await artifact.getByLabel('版本说明').fill('本机验收，不上传')
  await artifact.getByRole('button',{name:'核对发布产物'}).click()
  await artifact.getByText('本地预检通过').waitFor()
  await artifact.getByText('产物版本说明建议',{exact:true}).click()
  await artifact.getByRole('button',{name:'使用这份说明'}).click()
  const releaseNotes=await artifact.getByLabel('版本说明').inputValue()
  assert.ok(releaseNotes.includes('隔离工程验收')&&releaseNotes.includes('1.2.3'),releaseNotes)
  await artifact.getByLabel('版本说明').fill('本机验收，不上传')
  await artifact.getByLabel('作品版本').fill('1.2.4')
  await artifact.getByRole('button',{name:'核对发布产物'}).click()
  await artifact.getByText('产物声明版本 1.2.3').waitFor()
  checks.push('手机真实导出的 .mrpack 通过本地发布预检，错误发布版本被拦截')
  await artifact.getByLabel('作品版本').fill('1.2.3')
  await artifact.getByRole('button',{name:'保存发布设置'}).click()
  await artifact.getByText('此平台的发布设置已保存').waitFor()
  const {label}=await verifyFixtureVault(page,projectId,artifact)
  await openTool('导出整合包')
  await artifact.locator('summary').filter({hasText:'发布预检'}).click()
  await artifact.locator('summary').filter({hasText:label}).waitFor()
  assert.equal(await artifact.getByLabel('目标项目 ID').inputValue(),'fixture')
  assert.equal(await artifact.getByLabel('版本说明').inputValue(),'本机验收，不上传')
  await artifact.getByLabel('发布平台').selectOption('github')
  await page.waitForFunction(()=>{const inputs=Array.from(document.querySelectorAll('.release-preflight input'));return inputs.length>0&&inputs.every(i=>!i.value)})
  const metadata=JSON.parse((await rpc('query',{operation:'read',projectId,path:'release/modrinth.json'})).content)
  assert.deepEqual(Object.keys(metadata).sort(),['changelog','destination','target','version'])
  checks.push('项目发布资料保存及重开、不同平台隔离、Android 原生 Keystore 加密账号与令牌、WebView 仅回读账号标识')
  console.log(JSON.stringify(checks))
} finally {
  try {
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior)
    await page.reload()
    if(fixture){
      removePhoneFixtureArtifacts(fixture.id)
      await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id)
      if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
    }
    assert.deepEqual(await ids(),projects)
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,projectsRetained:projects.length},null,2))
  } finally {await close()}
}
