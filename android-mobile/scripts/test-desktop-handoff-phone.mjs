import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createRequire} from 'node:module'
import {randomUUID,createHash} from 'node:crypto'
import {build} from 'esbuild'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const repo=path.resolve(import.meta.dirname,'../..')
const desktop=process.env.MODMIND_DESKTOP_SOURCE||path.resolve(repo,'../modmind')
const root=await fs.mkdtemp(path.join(repo,'android-mobile/test-results/handoff-phone-'))
await build({entryPoints:['linkProjectFiles','linkApply'].map(n=>path.join(desktop,'src/main',n+'.ts')),bundle:true,platform:'node',format:'cjs',packages:'external',outdir:root,outExtension:{'.js':'.cjs'}})
const require=createRequire(import.meta.url)
const {exportProjectBundle,receiveProjectBundle,projectVersion}=require(path.join(root,'linkProjectFiles.cjs'))
const {applyLinkBundle}=require(path.join(root,'linkApply.cjs'))
const controller=new AbortController(),signal=controller.signal
const url='http://127.0.0.1:19087',headers={'x-modmind-token':phoneToken()}
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort(),before=await ids()
async function complete(job){
  for(let i=0;i<120;i++){
    const s=await rpc('job',{operation:'status',jobId:job.id})
    if(s.status==='completed')return s.result
    if(s.status!=='running')throw Error(s.error||s.phase)
    await new Promise(r=>setTimeout(r,300))
  }
  throw Error('手机交接任务超时')
}
const fixtures=[],tickets=[]
const receipts=[]
const text='class Example {}\n',file='src/main/java/Example.java'
try{
  for(const label of ['one','two']){
    const dir=path.join(root,label),logical='handoff-'+randomUUID(),zip=path.join(root,label+'.zip')
    const chat={id:'chat-'+label,title:'交接 '+label,surface:'workspace',messages:[{role:'user',text:'保留 '+label+' 的测试条件'},{role:'assistant',text:'本地草稿 '+label}]}
    await fs.mkdir(path.join(dir,'src/main/java'),{recursive:true})
    const meta={kind:'mod',name:'同名交接项目',namespace:'handoff_'+label,loader:'fabric',minecraftVersion:'1.21.1',createdAt:'2026-11-19T10:00:00Z',studioValues:{'20':'twenty','3':'three',theme:'forest'},projectId:logical,path:dir}
    await fs.writeFile(path.join(dir,'modmind.project.json'),JSON.stringify(meta))
    await fs.writeFile(path.join(dir,'build.gradle'),'plugins {}')
    await fs.writeFile(path.join(dir,file),text)
    await fs.writeFile(path.join(dir,'.env'),'SYNTHETIC_FIXTURE_ONLY=true')
    await fs.mkdir(path.join(dir,'build'));await fs.writeFile(path.join(dir,'build/ignored.tmp'),'fixture')
    const outgoing=await exportProjectBundle(dir,zip,logical,null,[chat],signal)
    assert.ok(!outgoing.files.some(f=>f.path==='.env'||f.path.startsWith('build/')))
    const transfer=await fetch(url+'/import-project?name=desktop.zip',{method:'POST',headers,body:await fs.readFile(zip)})
    const preview=await transfer.json();assert.ok(transfer.ok,JSON.stringify(preview));tickets.push(preview.id)
    assert.equal(preview.link.revision,outgoing.revision)
    const {project}=await complete(await rpc('project',{operation:'import_start',ticket:preview.id}))
    fixtures.push(project.id);tickets.pop()
    const op=(operation,args={})=>rpc('project',{operation,projectId:project.id,...args})
    assert.equal((await op('link_identity')).projectId,logical)
    const chats=(await rpc('ai',{operation:'list',projectId:project.id,surface:'workspace'})).conversations
    assert.deepEqual(chats.map(c=>c.title),[chat.title])
    const doc=await rpc('query',{operation:'read',projectId:project.id,path:file})
    const changed='class Example { /* 手机 '+label+' */ }\n'
    await rpc('write',{operation:'save',projectId:project.id,path:file,revision:doc.revision,content:changed})
    const out=await complete(await op('link_archive',{conversationIds:[chats[0].id]}))
    const response=await fetch(url+'/artifact/'+out.id,{headers})
    assert.ok(response.ok);const bytes=Buffer.from(await response.arrayBuffer())
    assert.equal(createHash('sha256').update(bytes).digest('hex'),out.sha256)
    const received=path.join(root,label+'-back.zip'),staged=path.join(root,label+'-received')
    await fs.writeFile(received,bytes);await fs.mkdir(staged)
    const bundle=await receiveProjectBundle(received,staged,signal)
    assert.equal(bundle.projectId,logical);assert.equal(bundle.baseRevision,outgoing.revision)
    const portable=JSON.parse(await fs.readFile(path.join(staged,'modmind.project.json'),'utf8'))
    assert.equal(portable.createdAt,meta.createdAt);assert.deepEqual(portable.studioValues,meta.studioValues);assert.ok(!('path' in portable))
    assert.deepEqual(bundle.conversations[0].messages,chat.messages)
    assert.equal(await fs.readFile(path.join(staged,file),'utf8'),changed)
    assert.ok(!bundle.files.some(f=>f.path==='.env'||f.path==='mobile.project.json'))
    if(label==='two'){
      await fs.writeFile(path.join(dir,file),'class DesktopConflict {}')
      await assert.rejects(applyLinkBundle(dir,staged,bundle,signal),e=>e.code==='REVISION_MISMATCH')
      assert.equal(await fs.readFile(path.join(dir,file),'utf8'),'class DesktopConflict {}')
      assert.equal(await fs.readFile(path.join(staged,file),'utf8'),changed)
      const local=path.join(dir,file),renamed=path.join(dir,'src/main/java/Renamed.java')
      await fs.rename(local,renamed)
      await assert.rejects(applyLinkBundle(dir,staged,bundle,signal),e=>e.code==='REVISION_MISMATCH')
      assert.equal(await fs.readFile(renamed,'utf8'),'class DesktopConflict {}')
      assert.equal(await fs.readFile(path.join(staged,file),'utf8'),changed)
      await fs.unlink(renamed)
      await assert.rejects(applyLinkBundle(dir,staged,bundle,signal),e=>e.code==='REVISION_MISMATCH')
      await assert.rejects(fs.stat(local),e=>e.code==='ENOENT')
      assert.equal(await fs.readFile(path.join(staged,file),'utf8'),changed)
      assert.equal((await rpc('query',{operation:'read',projectId:project.id,path:file})).content,changed)
    }else{
      const recovery=await applyLinkBundle(dir,staged,bundle,signal)
      assert.equal((await projectVersion(dir)).revision,bundle.revision)
      assert.equal(await fs.readFile(path.join(recovery,'before',file),'utf8'),text)
    }
    receipts.push({logical,phone:project.id,sourceRevision:outgoing.revision,returnedRevision:bundle.revision,files:bundle.files.length,bytes:bundle.sizeBytes})
  }
  assert.notEqual(receipts[0].logical,receipts[1].logical);assert.notEqual(fixtures[0],fixtures[1])
  await fs.writeFile(path.join(root,'result.json'),JSON.stringify(receipts,null,2))
  console.log('PASS Windows 和 OPPO 源码、语义会话双向交接，同名项目独立，快进及恢复点回读；双改、重命名与删改时保留本地状态和收到的版本')
}finally{
  for(const ticket of tickets)await rpc('project',{operation:'import_discard',ticket})
  for(const id of fixtures){
    removePhoneFixtureArtifacts(id);await rpc('project',{operation:'delete',projectId:id,confirmed:true})
    const item=(await rpc('recycle',{operation:'list'})).entries.find(i=>i.projectId===id)
    if(item)await rpc('recycle',{operation:'purge',entryId:item.id,confirmed:true})
  }
  assert.deepEqual(await ids(),before)
}
