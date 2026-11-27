import assert from 'node:assert/strict'
import {createHash,randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {command} from './b00-device.mjs'
import {phonePicker} from './phone-picker.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const version='1.21.1',cache=path.resolve(import.meta.dirname,'../test-results/b00/game-'+version)
const minecraft=process.env.MODMIND_GAME_SOURCE||path.join(process.env.APPDATA,'.minecraft')
const output=path.resolve(import.meta.dirname,'../test-results/game-instance-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const metaFile=path.join(cache,'versions',version,version+'.json')
const meta=JSON.parse(await fs.readFile(metaFile,'utf8'))
const sha=bytes=>createHash('sha1').update(bytes).digest('hex')
async function existing(candidates,expected){
  for(const file of candidates){
    try{if(sha(await fs.readFile(file))===expected)return file}catch(e){if(e.code!=='ENOENT')throw e}
  }
  throw Error('缺少摘要匹配的本机游戏文件 '+expected)
}
const names=await fs.readdir(path.join(minecraft,'versions'))
const client=await existing([path.join(cache,'versions',version,version+'.jar'),...names.map(n=>path.join(minecraft,'versions',n,n+'.jar'))],meta.downloads.client.sha1)
const indexPath='assets/indexes/'+meta.assetIndex.id+'.json'
const index=await existing([path.join(cache,indexPath),path.join(minecraft,indexPath)],meta.assetIndex.sha1)
const objects=JSON.parse(await fs.readFile(index,'utf8')).objects
const sample=Object.keys(objects).filter(k=>objects[k].size>0&&objects[k].size<=1048576).sort()[0]
const hash=objects[sample].hash,objPath='assets/objects/'+hash.slice(0,2)+'/'+hash
const object=await existing([path.join(cache,objPath),path.join(minecraft,objPath)],hash)
const name='mm-instance-'+randomUUID().slice(0,8),folder='/sdcard/Download/'+name,xml='/data/local/tmp/'+name+'.xml'
const picker=phonePicker(xml),{page,close}=await phonePage(),button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const before=await ids()
let fixture,created=false,picking=false
try{
  await command(['shell','mkdir',folder]);created=true
  await command(['shell','mkdir','-p',folder+'/versions/'+version,folder+'/assets/indexes',folder+'/assets/objects/'+hash.slice(0,2)])
  for(const [file,relative] of [[client,'versions/'+version+'/'+version+'.jar'],[metaFile,'versions/'+version+'/'+version+'.json'],[index,indexPath],[object,objPath]]){
    await command(['push',file,folder+'/'+relative])
  }
  fixture=await rpc('create',{name:'本地实例验收',kind:'mod',namespace:'instance_'+Date.now()})
  const projectId=fixture.id,read=()=>rpc('project',{projectId,operation:'game_instance_status'})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  async function open(){
    await page.reload()
    await button('添加项目内容').click()
    if(!await button('本地服务端').isVisible())await page.getByText('更多工具',{exact:true}).click()
    await button('本地服务端').click()
    await page.getByText('本地游戏实例',{exact:true}).click()
  }
  await open();assert.equal((await read()).bound,false)
  await button('绑定实例目录').click();picking=true;await picker.focus(/PickerActivity|documentsui/i)
  await command(['shell','input','keyevent','4']);await picker.focus(/dev\.modmind\.mobile\.MainActivity/);picking=false
  assert.equal((await read()).bound,false)
  await button('绑定实例目录').click();picking=true;await picker.selectDownload(name);await picker.confirmFolder();await picker.focus(/dev\.modmind\.mobile\.MainActivity/);picking=false
  await button('重新核对实例').waitFor({timeout:35000})
  const bound=await read()
  assert.equal(bound.clientSha1,meta.downloads.client.sha1);assert.equal(bound.assetIndexSha1,meta.assetIndex.sha1)
  assert.equal(bound.sampleSha1,hash);assert.equal(bound.assetCount,Object.keys(objects).length)
  assert.ok(bound.compatible&&!JSON.stringify(bound).includes('content://'))
  await open();await button('重新核对实例').waitFor()
  const invalid=path.join(output,'corrupt-fixture.bin')
  await fs.writeFile(invalid,Buffer.alloc(objects[sample].size,109));await command(['push',invalid,folder+'/'+objPath])
  await button('重新核对实例').click();await page.getByRole('alert').filter({hasText:'资源对象与索引摘要不符'}).waitFor()
  assert.equal((await read()).checkedAt,bound.checkedAt)
  await command(['push',object,folder+'/'+objPath]);await button('重新核对实例').click()
  const deadline=Date.now()+35000
  while((await read()).checkedAt===bound.checkedAt){if(Date.now()>deadline)throw Error('重新核对实例超时');await new Promise(r=>setTimeout(r,300))}
  await button('解除实例绑定').click();await button('绑定实例目录').waitFor()
  assert.equal((await read()).bound,false)
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({bound,originalProjects:before.length,corruptionDetected:true,unbound:true},null,2))
  console.log('PASS 真实客户端 JAR、资源索引与一个资源对象，系统选择取消、只读绑定、重开、损坏保护及解除绑定',bound.assetCount)
}catch(error){console.error(await page.getByRole('alert').allTextContents());throw error}
finally{
  try{
    if(picking){await command(['shell','input','keyevent','4']);await picker.focus(/dev\.modmind\.mobile\.MainActivity/).catch(()=>{})}
    if(created&&/^\/sdcard\/Download\/mm-instance-[a-f0-9]{8}$/.test(folder))await command(['shell','rm','-rf',folder])
    await command(['shell','rm','-f',xml])
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior);await page.reload()
    if(fixture){await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true});const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id);if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})}
    assert.deepEqual(await ids(),before)
  }finally{await close()}
}
