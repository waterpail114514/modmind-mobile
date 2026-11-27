import assert from 'node:assert/strict'
import {execFileSync,spawn} from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {createHash} from 'node:crypto'
import {PNG} from 'pngjs'
import {ZipFile} from 'yazl'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'
import {sample as resources} from './b00-device.mjs'
process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/model-plans-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const {page,close}=await phonePage(),button=name=>page.getByRole('button',{name,exact:true})
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const projects=await ids(),checks=[]
let fixture,deviceSession
async function inspectMcp(projectId,model,revision){
  const session=await rpc('session',{projectId,readOnly:true});deviceSession=session.configFile
  assert.match(session.configFile,/^\/(?:data\/user\/0|data\/data)\/dev\.modmind\/files\/home\/\.modmind-mobile\/mcp-[a-f0-9]{16}\.json$/)
  const config=JSON.parse(execFileSync(adb,['-d','exec-out','run-as','dev.modmind','cat',session.configFile],{encoding:'utf8'}))
  const temp=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-qa-model-')),file=path.join(temp,'session.json')
  let child
  try{
    await fs.writeFile(file,JSON.stringify({...config,port:19087}),{mode:0o600})
    child=spawn(process.execPath,[path.resolve(import.meta.dirname,'../dist/runtime/mcp-server.mjs')],{env:{...process.env,MODMIND_BRIDGE_CONFIG:file},stdio:['pipe','pipe','ignore']})
    const pending=new Map(),lines=createInterface({input:child.stdout});let serial=0
    lines.on('line',line=>{const value=JSON.parse(line);pending.get(value.id)?.(value.result)})
    const call=(method,params)=>new Promise((res,rej)=>{const id=++serial,timer=setTimeout(()=>rej(Error('stdio 请求超时')),9000);pending.set(id,value=>{clearTimeout(timer);pending.delete(id);res(value)});child.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')})
    await call('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'local-model-qa',version:'1'}})
    const result=await call('tools/call',{name:'modmind_mobile_project',arguments:{operation:'model_preview_read',path:model,revision}})
    assert.ok(!result.isError)
    const pictures=result.content.filter(c=>c.type==='image')
    assert.equal(pictures.length,3)
    for(const [i,p] of pictures.entries()){
      const bytes=Buffer.from(p.data,'base64'),image=PNG.sync.read(bytes)
      await fs.writeFile(path.join(output,'view-'+i+'.png'),bytes)
      assert.equal(image.width,160)
      let visible=0
      for(let at=3;at<image.data.length;at+=4)if(image.data[at])visible++
      assert.ok(visible>100&&visible<image.width*image.height*.9,'三视图需要真实可见几何轮廓')
    }
    return pictures.map(c=>createHash('sha256').update(Buffer.from(c.data,'base64')).digest('hex'))
  }finally{child?.stdin.end();child?.kill();await fs.rm(temp,{recursive:true,force:true});if(deviceSession)execFileSync(adb,['-d','shell','run-as','dev.modmind','rm','-f',deviceSession])}
}
try{
  fixture=await rpc('create',{kind:'mod',name:'模型程序测试',namespace:'plan_'+Date.now()})
  const projectId=fixture.id,model='sample.bbmodel',get=()=>rpc('models',{operation:'read',projectId,path:model})
  await rpc('models',{operation:'create',projectId,path:model})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId);await page.reload()
  await button('添加项目内容').click();if(!await button('项目文件').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('项目文件').click();await page.getByText(model,{exact:true}).first().click()
  await page.getByText('结构化建模与三视图',{exact:true}).click()
  const mode=page.getByLabel('建模操作'),text=page.getByLabel('结构化程序')
  await mode.selectOption('intent')
  const program=JSON.parse(await text.inputValue())
  program.animation={name:'nod',length:1,loop:'loop',tracks:[{part:'head',channel:'rotation',keyframes:[{time:0,value:[0,0,0]},{time:.5,value:[12,0,0]}]}]}
  await text.fill(JSON.stringify(program));const original=await get()
  async function preview(){
    await button('编译并预览').click()
    await page.getByText('三视图已就绪',{exact:true}).waitFor({timeout:35000})
    assert.equal(await page.getByAltText('等距视图').count(),1)
    await page.locator('iframe[title="候选模型渲染器"]').waitFor({state:'detached'})
  }
  await preview()
  assert.equal((await get()).revision,original.revision)
  await button('应用此候选').click();await button('应用模型').click()
  await page.getByText('候选模型已保存',{exact:true}).waitFor()
  const built=await get(),content=JSON.parse(built.content)
  assert.ok(content.elements.some(e=>e.name==='head_volume'))
  assert.ok(content.animations.some(a=>a.name==='nod'&&JSON.stringify(a).includes('rotation')))
  assert.ok(content.textures[0].source.startsWith('data:image/png'));assert.equal(content.modmind_asset.source,'GENERATED')
  checks.push('真实编辑器编译部件、自动附带纹理与动画关键帧，候选独立预览，确认才保存')
  await mode.selectOption('refine');await preview()
  const views=await inspectMcp(projectId,model,built.revision)
  await page.screenshot({path:path.join(output,'candidate.png')})
  await button('应用此候选').click();await button('应用模型').click()
  await page.getByText('候选模型已保存',{exact:true}).waitFor()
  const refined=await get(),data=JSON.parse(refined.content),body=data.elements.find(e=>e.name==='body_volume')
  assert.equal(body.to[0]-body.from[0],10);assert.equal(data.modmind_asset.source,'REFINED')
  assert.deepEqual(data.elements.find(e=>e.name==='head_volume').from,content.elements.find(e=>e.name==='head_volume').from)
  assert.deepEqual(data.textures[0].source,content.textures[0].source)
  await assert.rejects(rpc('project',{projectId,operation:'model_preview_read',path:model,revision:built.revision}),/修订|变化/)
  checks.push('细化仅作用于 body，头部与嵌入纹理一致、旧修订拒绝；真实只读 MCP 回传三张当前模型图像')
  await mode.selectOption('inspect')
  await button('生成模型三视图').click();await page.getByText('三视图已就绪',{exact:true}).waitFor({timeout:35000})
  await button('导出模型与三视图').click()
  const artifact=page.locator('.model-plan [data-artifact-id]');await artifact.waitFor()
  const response=await fetch('http://127.0.0.1:19087/artifact/'+await artifact.getAttribute('data-artifact-id'),{headers:{'x-modmind-token':phoneToken()}})
  assert.equal(response.status,200)
  const archive=path.join(output,'model.zip')
  await fs.writeFile(archive,Buffer.from(await response.arrayBuffer()))
  execFileSync('python',['-c',`import sys,zipfile,json,hashlib,base64
with zipfile.ZipFile(sys.argv[1]) as z:
 m=json.loads(z.read('manifest.json'))
 assert m['revision']==sys.argv[2] and m['metadata']['source']=='REFINED'
 assert all(hashlib.sha256(z.read(f['path'])).hexdigest()==f['sha256'] for f in m['files'])
 model=json.loads(z.read('model.bbmodel'))
 assert len(m['textures'])==1 and z.read(m['textures'][0]['file'])==base64.b64decode(model['textures'][0]['source'].split(',')[1])
 assert len([f for f in z.namelist() if f.startswith('views/')])==3
 assert hashlib.sha256(z.read('model.bbmodel')).hexdigest()==sys.argv[2]`,archive,refined.revision])
  await button('撤销上次应用').click();await button('恢复模型').click();await page.getByText('已恢复上次模型',{exact:true}).waitFor()
  assert.equal((await get()).content,built.content)
  await button('打开 Blockbench').click()
  await page.waitForFunction(()=>document.querySelector('.blockbench-editor .primary-button')?.disabled===false)
  const editor=page.frames().find(f=>f.url().startsWith('https://studio.modmind.invalid/'))
  await editor.evaluate(()=>{
    Modes.options.animate.select()
    Animation.all.find(a=>a.name==='nod').select()
    Timeline.start()
  })
  await editor.waitForFunction(()=>Timeline.playing&&Timeline.time>0,{},{timeout:6500})
  try{
    execFileSync(adb,['-d','shell','input','keyevent','KEYCODE_HOME'])
    await editor.waitForFunction(()=>!Timeline.playing,{},{polling:200,timeout:6500})
  }finally{execFileSync(adb,['-d','shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity'])}
  await button('返回预览').click()
  if(await button('保留并离开').isVisible())await button('保留并离开').click()
  await page.locator('iframe[title="Blockbench 建模工作区"]').waitFor({state:'detached'})
  checks.push('保存关键帧后重开完整编辑器并播放，时间前进；系统 Home 后暂停，退出释放渲染器')
  if(!await mode.isVisible())await page.getByText('结构化建模与三视图',{exact:true}).click()
  await mode.selectOption('advanced')
  const rigProgram=JSON.parse(await text.inputValue())
  const brokenRig=structuredClone(rigProgram)
  brokenRig.rig.weightRules[0].upperBone='absent'
  await text.fill(JSON.stringify(brokenRig));await button('编译并预览').click()
  await page.getByText('Weight rule references an unknown bone',{exact:true}).waitFor()
  assert.equal((await get()).revision,built.revision)
  await text.fill(JSON.stringify(rigProgram));await preview()
  await button('应用此候选').click();await button('应用模型').click()
  await page.getByText('候选模型已保存',{exact:true}).waitFor()
  const rigged=await get(),rigModel=JSON.parse(rigged.content)
  await fs.writeFile(path.join(output,'rigged.bbmodel'),rigged.content)
  const mesh=rigModel.elements.find(e=>e.name==='joint_mesh')
  assert.ok(mesh&&Object.keys(mesh.faces).length>=8)
  for(const face of Object.values(mesh.faces)){
    assert.deepEqual(Object.keys(face.uv).sort(),face.vertices.slice().sort())
    assert.ok(new Set(Object.values(face.uv).map(p=>p.join(','))).size>=3)
    assert.ok(Object.values(face.uv).flat().every(x=>Number.isFinite(x)&&x>=0&&x<=32))
  }
  const painted=PNG.sync.read(Buffer.from(rigModel.textures[0].source.split(',')[1],'base64'))
  assert.deepEqual([...painted.data.subarray(0,4)],[44,96,124,255])
  const mark=(32*2+5)*4
  assert.deepEqual([...painted.data.subarray(mark,mark+4)],[232,166,49,255])
  await button('打开 Blockbench').click()
  await page.waitForFunction(()=>document.querySelector('.blockbench-editor .primary-button')?.disabled===false)
  const rigEditor=page.frames().find(f=>f.url().startsWith('https://studio.modmind.invalid/'))
  const reopened=await rigEditor.evaluate(()=>{
    const mesh=Mesh.all.find(m=>m.name==='joint_mesh')
    const [base,tip]=['base','tip'].map(name=>ArmatureBone.all.find(b=>b.name===name))
    const target=NullObject.all.find(t=>t.name==='handle')
    const socket=Locator.all.find(l=>l.name==='socket')
    return {hierarchy:tip.parent===base&&base.parent.name==='skeleton',socket:socket?.parent===mesh.parent&&socket.parent.name==='joint',
      target:target?.ik_target===tip.uuid&&target?.ik_source===base.uuid&&target?.lock_ik_target_rotation,
      weights:[base,tip].map(b=>b.vertex_weights),meshUuid:mesh.uuid,vertices:Object.keys(mesh.vertices)}
  })
  assert.ok(reopened.hierarchy&&reopened.socket&&reopened.target,JSON.stringify(reopened))
  assert.ok(reopened.weights.every(w=>w&&Object.keys(w).length>0))
  for(const vertex of reopened.vertices){
    const key=reopened.meshUuid.slice(0,6)+':'+vertex
    const sum=reopened.weights.reduce((n,weights)=>n+(weights[key]??0),0)
    assert.equal(sum,1)
  }
  await button('返回预览').click()
  if(await button('保留并离开').isVisible())await button('保留并离开').click()
  await page.locator('iframe[title="Blockbench 建模工作区"]').waitFor({state:'detached'})
  if(await button('撤销上次应用').isVisible()){
    await button('撤销上次应用').click();await button('恢复模型').click()
  }else await rpc('write',{projectId,path:model,operation:'restore',revision:rigged.revision})
  assert.equal((await get()).content,built.content)
  checks.push('真机自动网格 UV 与两处真实贴图像素、重开骨架层级/顶点权重/定位点/IK，坏骨骼引用保护原模型')
  const invalid=structuredClone(content);invalid.outliner.push('missing-element')
  const bad=await rpc('write',{operation:'save',projectId,path:model,revision:built.revision,content:JSON.stringify(invalid)})
  const checked=await rpc('project',{operation:'model_plan',projectId,path:model,revision:bad.revision,mode:'inspect'})
  assert.ok(checked.diagnostics.some(d=>d.severity==='error'&&d.message.includes('missing-element')))
  checks.push('资产 ZIP 逐文件核对摘要与嵌入贴图、三视图绑定当前修订；撤销恢复原字节，结构检查发现失效引用')
  const headers={'x-modmind-token':phoneToken()}
  async function stage(source,bytes){
    const endpoint='http://127.0.0.1:19087/project-asset?'
    const pending=await fetch(endpoint+new URLSearchParams({projectId,name:source}),{method:'POST',headers,body:bytes})
    assert.ok(pending.ok,await pending.clone().text())
    const {ticket}=await pending.json()
    const placed=await fetch(endpoint+new URLSearchParams({ticket,bytes:String(bytes.length)}),{method:'POST',headers})
    assert.ok(placed.ok,await placed.clone().text())
  }
  const ysmZip=new ZipFile(),skin=new PNG({width:16,height:16})
  for(let p=0;p<skin.data.length;p+=4)skin.data.set([68,97,143,255],p)
  const player={model:{main:'hero.geo.json'},texture:['hero.png'],animation:{main:'idle.json'}}
  const bone={name:'body',pivot:[0,0,0],cubes:[{origin:[-3,0,-2],size:[6,8,4],uv:[0,0]}]}
  const geo={format_version:'1.12.0','minecraft:geometry':[{description:{identifier:'geometry.phone',texture_width:16,texture_height:16},bones:[bone]}]}
  const anim={format_version:'1.8.0',animations:{'animation.idle':{loop:true,animation_length:1,bones:{body:{rotation:[0,10,0]}}}}}
  for(const [file,data] of Object.entries({'ysm.json':{metadata:{name:'手机角色'},files:{player}},'hero.geo.json':geo,'idle.json':anim,'hero.png':PNG.sync.write(skin)})){
    ysmZip.addBuffer(Buffer.isBuffer(data)?data:Buffer.from(JSON.stringify(data)),'character/'+file)
  }
  ysmZip.end()
  const chunks=[];for await(const chunk of ysmZip.outputStream)chunks.push(chunk)
  await stage('editable.zip',Buffer.concat(chunks))
  await assert.rejects(rpc('project',{operation:'model_plan',projectId,path:model,revision:bad.revision,mode:'ysm',program:'secret.ysm'}),/加密/)
  await page.reload()
  await button('添加项目内容').click();if(!await button('项目文件').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('项目文件').click();await page.getByText(model,{exact:true}).first().click()
  await page.getByText('结构化建模与三视图',{exact:true}).click();await mode.selectOption('ysm')
  await page.getByLabel('YSM 来源').fill('editable.zip');await preview()
  await button('应用此候选').click();await button('应用模型').click();await page.getByText('候选模型已保存',{exact:true}).waitFor()
  const imported=await get(),ysmModel=JSON.parse(imported.content)
  assert.equal(ysmModel.meta.model_format,'bedrock')
  assert.deepEqual(PNG.sync.read(Buffer.from(ysmModel.textures[0].source.split(',')[1],'base64')).data,skin.data)
  assert.ok(ysmModel.animations.some(a=>a.name==='animation.idle'))
  await mode.selectOption('inspect');await button('生成模型三视图').click();await page.getByText('三视图已就绪',{exact:true}).waitFor({timeout:35000})
  await button('导出模型与三视图').click();await artifact.waitFor()
  const ysmResult=await fetch('http://127.0.0.1:19087/artifact/'+await artifact.getAttribute('data-artifact-id'),{headers})
  assert.ok(ysmResult.ok)
  const ysmBytes=Buffer.from(await ysmResult.arrayBuffer());await fs.writeFile(path.join(output,'bedrock-source.zip'),ysmBytes)
  await stage('roundtrip.zip',ysmBytes)
  const again=await rpc('project',{operation:'model_plan',projectId,path:model,revision:imported.revision,mode:'ysm',program:'roundtrip.zip'})
  const document=again.actions[0].document,geometry=document.model['minecraft:geometry'][0]
  assert.deepEqual(geometry.bones.find(b=>b.name==='body').cubes[0].size,[6,8,4])
  assert.deepEqual(PNG.sync.read(Buffer.from(document.textures[0].dataUrl.split(',')[1],'base64')).data,skin.data)
  assert.ok(JSON.parse(document.animations[0].content).animations['animation.idle'].bones.body)
  checks.push('可编辑 YSM ZIP 的基岩几何、默认纹理和动画实际导入，并按当前修订导出及二次解析；加密来源提示明确')
  const reference=new PNG({width:32,height:24})
  for(let y=4;y<=19;y++){
    const half=2+Math.min(y-4,19-y)
    for(let x=16-half;x<=16+half;x++)reference.data.set([46,151,98,255],(y*32+x)*4)
  }
  await stage('轮廓.png',PNG.sync.write(reference))
  const blank=new PNG({width:16,height:16});await stage('blank.png',PNG.sync.write(blank))
  await assert.rejects(rpc('project',{operation:'model_plan',projectId,path:model,revision:imported.revision,mode:'reference',program:'blank.png'}),/可见内容/)
  const plan=await rpc('project',{operation:'model_plan',projectId,path:model,revision:imported.revision,mode:'reference',program:'轮廓.png'})
  assert.deepEqual(plan.reference.alphaBounds,{left:7,top:4,right:25,bottom:19})
  const baseMemory=await resources('model-reference-before')
  const started=Date.now()
  await mode.selectOption('reference');await page.getByLabel('参考图 PNG').fill('轮廓.png')
  await preview();const elapsedMs=Date.now()-started
  assert.equal((await get()).revision,imported.revision)
  await button('应用此候选').click();await button('应用模型').click();await page.getByText('候选模型已保存',{exact:true}).waitFor()
  const projected=JSON.parse((await get()).content),profileMesh=projected.elements.find(e=>e.name==='reference_profile_mesh')
  assert.ok(Object.keys(profileMesh.vertices).length>=16)
  const uvs=Object.values(profileMesh.faces).flatMap(face=>Object.values(face.uv))
  const u=uvs.map(p=>p[0]),v=uvs.map(p=>p[1])
  for(const [actual,want] of [[Math.min(...u),7],[Math.max(...u),25],[Math.min(...v),4],[Math.max(...v),19]])assert.ok(Math.abs(actual-want)<1.1,actual+' / '+want)
  assert.equal(projected.modmind_asset.intentHash,plan.intentHash)
  assert.deepEqual(PNG.sync.read(Buffer.from(projected.textures[0].source.split(',')[1],'base64')).data,reference.data)
  const afterMemory=await resources('model-reference-after')
  await fs.writeFile(path.join(output,'reference.json'),JSON.stringify({elapsedMs,vertices:Object.keys(profileMesh.vertices).length,pssKiB:[baseMemory.totalPssKiB,afterMemory.totalPssKiB],bounds:plan.reference.alphaBounds}))
  checks.push('参考 PNG 轮廓提取、挤出网格、原贴图像素和透明边距 UV 可回读，空白图片拒绝编译')
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,revisions:[original.revision,built.revision,refined.revision],views},null,2));console.log(checks)
}catch(error){console.error('模型 UI',await page.getByRole('alert').allTextContents());throw error}
finally{
  try{await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior);await page.reload()
    if(fixture){removePhoneFixtureArtifacts(fixture.id);await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true});const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id);if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})}assert.deepEqual(await ids(),projects)
  }finally{await close()}
}
