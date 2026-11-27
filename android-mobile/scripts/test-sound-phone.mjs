import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'

import {createHash} from 'node:crypto'
import WavEncoder from 'wav-encoder'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import {phonePage} from './phone-page.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'
import {command} from './b00-device.mjs'
import {phonePicker} from './phone-picker.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'

const output=path.resolve(import.meta.dirname,'../test-results/sound-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const {page,close}=await phonePage()
const button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const projects=await ids(),checks=[]
let fixture
const dirName='mm'+Date.now().toString(36),remoteFolder='/sdcard/Download/'+dirName,xml='/data/local/tmp/'+dirName+'.xml'
const picker=phonePicker(xml)
let folderMade=false,selecting=false
try{
  fixture=await rpc('create',{kind:'modpack',name:'声音真机验收',namespace:'tone_'+Date.now()})
  const projectId=fixture.id,op=(operation,fields={})=>rpc('project',{operation,projectId,...fields})
  const {directory}=await op('sound_import_directory')
  assert.match(projectId,/^[a-f0-9-]{36}$/);assert.equal(directory,'audio/imports')
  const mono=Float32Array.from({length:55125},(_,i)=>Math.sin(i*.05)*.26)
  const bytes=Buffer.from(WavEncoder.encode.sync({sampleRate:44100,channelData:[mono]}))
  const endpoint='http://127.0.0.1:19087/project-asset?',headers={'x-modmind-token':phoneToken()}
  const staged=await fetch(endpoint+new URLSearchParams({projectId,directory,name:'tone.wav'}),{method:'POST',headers,body:bytes})
  assert.ok(staged.ok);const {ticket}=await staged.json()
  const finished=await fetch(endpoint+new URLSearchParams({ticket,bytes:String(bytes.length)}),{method:'POST',headers})
  assert.ok(finished.ok)
  const library=await op('sound_catalog',{sourceType:'library',refresh:true,query:'tone.wav'})
  const imported=await op('sound_audio',{soundId:library.items[0].id})
  assert.deepEqual(Buffer.from(imported.dataUrl.split(',')[1],'base64'),bytes)
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  await button('添加项目内容').click()
  if(!await button('声音工坊').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('声音工坊').click()
  await page.getByLabel('音效预设').selectOption('blip')
  await button('素材库').click()
  await fs.writeFile(path.join(output,'folder.wav'),bytes)
  await command(['shell','mkdir',remoteFolder]);folderMade=true
  await command(['shell','mkdir',remoteFolder+'/sub'])
  await command(['push',path.join(output,'folder.wav'),remoteFolder+'/sub/folder.wav'])
  await page.getByText('添加素材来源',{exact:true}).click()
  const choose=button('从手机导入文件夹')
  await choose.click();selecting=true;await picker.focus(/PickerActivity|documentsui/i)
  await command(['shell','input','keyevent','4']);await picker.focus(/dev\.modmind\.mobile\.MainActivity/);selecting=false
  assert.equal((await op('sound_catalog',{query:'folder.wav',refresh:true})).total,0)
  await choose.click();selecting=true;await picker.focus(/PickerActivity|documentsui/i)
  await picker.selectDownload(dirName);await picker.confirmFolder();await picker.focus(/dev\.modmind\.mobile\.MainActivity/);selecting=false
  await page.getByText('已导入 1 个声音文件',{exact:true}).waitFor()
  const treeItems=await op('sound_catalog',{sourceType:'library',query:'folder.wav',refresh:true})
  assert.equal(treeItems.total,1)
  const treeSound=await op('sound_audio',{soundId:treeItems.items[0].id})
  assert.deepEqual(Buffer.from(treeSound.dataUrl.split(',')[1],'base64'),bytes)
  checks.push('系统目录选择器取消、授权，实际回读子目录 WAV 的全部字节')
  await page.getByLabel('搜索声音').fill('folder.wav')
  await page.getByLabel('声音来源').selectOption('library')
  await button('查询声音').click()
  const row=page.locator('.task').filter({has:page.getByText('folder.wav',{exact:true})})
  await row.getByRole('button',{name:'载入试听'}).click()
  const player=page.locator('audio')
  await player.waitFor()
  await page.waitForFunction(()=>document.querySelector('audio')?.readyState>=2)
  assert.ok(Math.abs(await player.evaluate(a=>a.duration)-1.25)<.03)
  // A real tap on the native media controller starts playback on Android.
  async function play(){
    await player.scrollIntoViewIfNeeded()
    const rect=await player.boundingBox(),x=rect.x+22,y=rect.y+rect.height/2
    const session=await page.context().newCDPSession(page)
    try{await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})}finally{await session.detach()}
    await page.waitForFunction(()=>document.querySelector('audio')?.currentTime>.04)
    await player.evaluate(a=>a.pause())
  }
  await play()
  await row.getByRole('button',{name:'加入混音'}).click()
  await page.getByText('1 · folder.wav',{exact:true}).waitFor()
  await button('保存音效草稿').click()
  await page.getByText('已保存到 audio/effect.json',{exact:true}).waitFor()
  const doc=await rpc('query',{projectId,operation:'read',path:'audio/effect.json'})
  assert.equal(JSON.parse(doc.content).effect.layers[0].name,'folder.wav')
  await page.getByLabel('声音导出格式').selectOption('ogg')
  await button('生成音效').click()
  await button('载入产物试听').waitFor({timeout:30000})
  await button('载入产物试听').click()
  await page.waitForFunction(()=>document.querySelector('audio')?.src.startsWith('data:audio/ogg')&&document.querySelector('audio')?.readyState>=2)
  await play()
  const artifactId=await page.locator('[data-artifact-id]').getAttribute('data-artifact-id')
  const receipt=await op('sound_result',{artifactId})
  const ogg=Buffer.from(receipt.dataUrl.split(',')[1],'base64')
  assert.equal(ogg.toString('ascii',0,4),'OggS');assert.ok(ogg.includes(Buffer.from('vorbis')))
  checks.push('搜索真实素材、Android 播放 WAV、实际合成带图层 OGG、系统解码播放、回读 Vorbis 头与草稿')
  await page.screenshot({path:path.join(output,'mix.png')})
  await button('声音事件').click()
  await page.getByLabel('事件 ID').fill('test')
  await page.getByLabel('事件定义').fill(JSON.stringify({sounds:[fixture.namespace+':missing']}))
  await button('保存声音事件').click()
  await page.getByText('声音事件已保存',{exact:true}).waitFor()
  const events=await op('sound_catalog',{sourceType:'project',query:':test',refresh:true})
  assert.equal(events.events.length,1);assert.equal(events.items[0].available,false)
  await button('撤销事件写入').click()
  await button('撤销写入').click()
  await page.getByText('已撤销事件写入',{exact:true}).waitFor()
  assert.equal((await op('sound_catalog',{sourceType:'project',query:':test',refresh:true})).eventTotal,0)
  checks.push('整合包声音事件写入、缺失引用及撤销回读')
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,oggBytes:ogg.length,oggSha256:createHash('sha256').update(ogg).digest('hex'),projectsRetained:projects.length},null,2))
  console.log(checks)
}catch(error){console.error('UI',await page.getByRole('alert').allTextContents());throw error}
finally{
  try{
    if(selecting)await command(['shell','input','keyevent','4'])
    if(folderMade){
      await command(['shell','rm','-f',remoteFolder+'/sub/folder.wav'])
      await command(['shell','rmdir',remoteFolder+'/sub',remoteFolder])
    }
    await command(['shell','rm','-f',xml])
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior);await page.reload()
    if(fixture){removePhoneFixtureArtifacts(fixture.id);await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true});const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id);if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})}
    assert.deepEqual(await ids(),projects)
  }finally{await close()}
}
