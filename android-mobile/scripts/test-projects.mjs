import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {Readable} from 'node:stream'
import {createRequire} from 'node:module'
import {createHash,randomBytes} from 'node:crypto'
import {execFileSync,spawn} from 'node:child_process'
import readline from 'node:readline'
import {gzipSync} from 'node:zlib'
const require=createRequire(import.meta.url),yazl=require('yazl'),yauzl=require('yauzl')
const {startMobileServer}=await import('../dist/runtime/server.mjs')
const root=await fs.mkdtemp(path.resolve('test-results/projects-')),token='d'.repeat(64),port=20091
const {server,workspace,projectFiles,jobs}=await startMobileServer({root,runtime:path.resolve('dist/runtime'),gradleHome:path.join(root,'gradle'),token,port})
const checks=[];const pass=name=>{checks.push(name);console.log('PASS '+name)}
const checkJarReferences=process.argv.includes('--jar-compatibility')
const checkPackMigration=process.argv.includes('--pack-migration')
const checkVersionAdditions=process.argv.includes('--version-additions')
async function rpc(action,input,credential=token,status=200){const r=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'x-modmind-token':credential,'content-type':'application/json'},body:JSON.stringify({action,input})});const v=await r.json();assert.equal(r.status,status,JSON.stringify(v));return v}
async function zip(files){const z=new yazl.ZipFile(),chunks=[];for(const [name,data]of Object.entries(files))z.addBuffer(Buffer.isBuffer(data)?data:Buffer.from(data),name);z.outputStream.on('data',b=>chunks.push(b));const done=new Promise((r,j)=>{z.outputStream.on('end',r);z.outputStream.on('error',j)});z.end();await done;return Buffer.concat(chunks)}
async function upload(bytes,name='source.zip',credential=token,status=200){const r=await fetch('http://127.0.0.1:'+port+'/import-project?name='+name,{method:'POST',headers:{'x-modmind-token':credential},body:Readable.from(bytes),duplex:'half'});const v=await r.json();assert.equal(r.status,status,JSON.stringify(v));return v}
async function assetRequest(params, { body, credential = token, status = 200, method = 'POST' } = {}) {
  const response = await fetch('http://127.0.0.1:'+port+'/project-asset?'+new URLSearchParams(params), {
    method, headers: { 'x-modmind-token': credential }, ...(body ? { body: Readable.from(body), duplex: 'half' } : {})
  })
  assert.equal(response.status, status, response.ok ? '' : await response.clone().text())
  return method === 'GET' && response.ok ? Buffer.from(await response.arrayBuffer()) : response.json()
}
async function complete(job){for(let i=0;i<500;i++){const value=await rpc('job',{operation:'status',jobId:job.id});if(value.status==='completed')return value.result;if(value.status!=='running')throw Error(value.error||value.phase);await new Promise(r=>setTimeout(r,20))}throw Error('job timeout')}
async function content(bytes,name){return new Promise((resolve,reject)=>{yauzl.fromBuffer(bytes,{lazyEntries:true},(e,z)=>{if(e)return reject(e);z.on('error',reject);z.on('entry',entry=>{if(entry.fileName!==name)return z.readEntry();z.openReadStream(entry,(e,s)=>{if(e)return reject(e);const chunks=[];s.on('data',b=>chunks.push(b));s.on('error',reject);s.on('end',()=>{z.close();resolve(Buffer.concat(chunks))})})});z.on('end',()=>resolve(null));z.readEntry()})})}
const fixtureLevel=gzipSync(Buffer.concat([
  Buffer.from([10,0,0,10,0,4]),Buffer.from('Data'),
  Buffer.from([8,0,9]),Buffer.from('LevelName'),Buffer.from([0,13]),Buffer.from('Fixture world'),
  Buffer.from([3,0,11]),Buffer.from('DataVersion'),Buffer.from([0,0,15,220,0,0])
]))
async function readFixtureFiles(directory,prefix=''){
  const files={}
  for(const entry of await fs.readdir(directory,{withFileTypes:true})){
    const relative=prefix+entry.name
    const source=path.join(directory,entry.name)
    if(entry.isDirectory())Object.assign(files,await readFixtureFiles(source,relative+'/'))
    else if(entry.isFile())files[relative]=await fs.readFile(source)
  }
  return files
}
async function jarReferenceFixtures(project){
  assert.ok(process.env.JAVA_HOME,'Set JAVA_HOME to Java 21 for the class compatibility test')
  const javac=path.join(process.env.JAVA_HOME,'bin',process.platform==='win32'?'javac.exe':'javac')
  const temp=await fs.mkdtemp(path.join(root,'class-reference-'))
  const oldClasses=path.join(temp,'old')
  const newClasses=path.join(temp,'new')
  const consumerClasses=path.join(temp,'consumer')
  const source=async(name,value)=>{
    const file=path.join(temp,name+'.java')
    await fs.writeFile(file,value)
    return file
  }
  const removed=await source('Removed','package api; public class Removed {}')
  const changed=await source('Changed','package api; public class Changed { public static int value(){ return 1; } }')
  const moved=await source('Moved','package api; public class Moved { public static int value(){ return 1; } }')
  execFileSync(javac,['--release','17','-d',oldClasses,removed,changed,moved],{windowsHide:true})
  const consumer=await source('Consumer','package proof; public class Consumer extends api.Removed { int uses(){return api.Changed.value()+api.Moved.value();} }\n'
    +Array.from({length:25},(_,index)=>'class Page'+index+' {}').join('\n'))
  execFileSync(javac,['--release','17','-classpath',oldClasses,'-d',consumerClasses,consumer],{windowsHide:true})
  await source('Changed','package api; public class Changed { public static int value(){ return 2; } }')
  execFileSync(javac,['--release','17','-d',newClasses,changed],{windowsHide:true})
  const old=await readFixtureFiles(oldClasses), next=await readFixtureFiles(newClasses)
  const manifest=version=>'Manifest-Version: 1.0\nImplementation-Version: '+version+'\n\n'
  const archives={
    'reference-before.jar':await zip({...old,'META-INF/MANIFEST.MF':manifest('1.0')}),
    'reference-after.jar':await zip({...next,'META-INF/versions/17/api/Moved.class':old['api/Moved.class'],'META-INF/MANIFEST.MF':manifest('2.0')}),
    'reference-consumer.jar':await zip({...await readFixtureFiles(consumerClasses),'META-INF/MANIFEST.MF':manifest('1.0')})
  }
  for(const [file,bytes] of Object.entries(archives))await fs.writeFile(path.join(project,file),bytes)
  return archives
}
const controllers=[]
async function connectMcp(session) {
  const client=spawn(process.execPath,['dist/runtime/mcp-server.mjs'],{env:{...process.env,MODMIND_BRIDGE_CONFIG:session.configFile},stdio:['pipe','pipe','pipe'],windowsHide:true})
  controllers.push(client)
  let next=0
  const pending=new Map()
  readline.createInterface({input:client.stdout}).on('line',line=>{
    const response=JSON.parse(line)
    pending.get(response.id)?.(response)
  })
  const request=(method,params)=>new Promise((resolve,reject)=>{
    const id=++next
    const timer=setTimeout(()=>{pending.delete(id);reject(Error('MCP timeout'))},10000)
    pending.set(id,response=>{clearTimeout(timer);pending.delete(id);resolve(response)})
    client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
  })
  await request('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'transfer-check',version:'1'}})
  return request
}

async function checkModsRefreshUi(projectId) {
  const {preview}=await import('vite')
  const {chromium}=await import('playwright')
  const web=await preview({configFile:false,root:process.cwd(),build:{outDir:'dist/web'},preview:{port:0,host:'127.0.0.1'},logLevel:'error'})
  let browser
  try {
    browser=await chromium.launch({headless:true})
    const page=await browser.newPage({viewport:{width:320,height:716},isMobile:true,hasTouch:true,deviceScaleFactor:1})
    const errors=[]
    page.on('pageerror',error=>errors.push(error.message))
    await page.exposeFunction('__androidFixture',(method,input)=>method==='rpc'?rpc(input.action,input.input):{connected:true,bundled:true,version:'fixture'})
    await page.addInitScript(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      window.ModMindNative={invoke(call,method,input){
        void window.__androidFixture(method,JSON.parse(input)).then(
          value=>window.__modmindReply(call,{ok:true,value}),
          error=>window.__modmindReply(call,{ok:false,error:{message:error.message}})
        )
      }}
    },projectId)
    await page.goto('http://127.0.0.1:'+web.httpServer.address().port)
    const button=name=>page.getByRole('button',{name,exact:true})
    await button('添加项目内容').click()
    await button('项目文件').click()
    await page.getByLabel('文件列表操作').click()
    await button('对账模组').click()
    await page.getByText('已更新清单',{exact:false}).waitFor()
    await page.getByText('重复 1 组',{exact:true}).click()
    await page.getByText(/内容相同.*copy.jar/).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    await page.screenshot({path:'test-results/mods-reconcile-320.png'})
    await button('返回文件').click()
    await page.getByLabel('文件列表操作').click()
    await button('对账模组').click()
    await button('扫描并更新清单').click()
    await page.getByText('清单已是最新',{exact:false}).waitFor()
    await page.getByText('来源锁',{exact:true}).click()
    await button('核验来源锁').click()
    await page.getByText('重复记录 1 组',{exact:true}).waitFor()
    await page.getByText('预览 · 备份后将 2 条记录合并为 1 条。',{exact:true}).waitFor()
    await button('修复重复记录').click()
    await button('备份并修复').click()
    await page.getByText('来源锁已修复，原记录已备份。',{exact:true}).waitFor()
    await button('撤销上次修复').click()
    await button('撤销修复').click()
    await page.getByText('已恢复修复前的来源锁。',{exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    await page.screenshot({path:'test-results/mods-lock-320.png'})
    await button('返回文件').click()
    await page.getByLabel('文件列表操作').click()
    await button('分类浏览').click()
    await page.getByLabel('内容分类',{exact:true}).selectOption('config')
    await page.getByLabel('按文件路径筛选').fill('refresh_fixture-server.toml')
    const config=page.getByRole('button').filter({hasText:'可能关联 refresh_fixture'})
    await config.waitFor()
    await page.screenshot({path:'test-results/pack-content-320.png'})
    await config.click()
    const editor=page.locator('.cm-content')
    await editor.filter({hasText:'unknown_flag'}).waitFor()
    await editor.fill('enabled = false\nunknown_flag = "retain"\n')
    await button('保存').click()
    await page.getByText('已保存',{exact:true}).first().waitFor()
    const saved=await rpc('query',{operation:'read',projectId,path:'overrides/config/refresh_fixture-server.toml'})
    assert.equal(saved.content,'enabled = false\nunknown_flag = "retain"\n')
    await page.getByLabel('文件操作',{exact:true}).click()
    await button('恢复上次保存').click()
    await button('恢复文件').click()
    await page.getByText('已恢复文件',{exact:true}).waitFor()
    const restored=await rpc('query',{operation:'read',projectId,path:saved.path})
    assert.equal(restored.content,'enabled = true\nunknown_flag = "retain"\n')
    await button('返回文件列表').click()
    await page.getByLabel('文件列表操作').click()
    await button('分类浏览').click()
    await page.getByLabel('内容分类',{exact:true}).selectOption('scripts')
    await page.getByRole('button').filter({hasText:'syntax-bad.js'}).click()
    await button('检查 JavaScript 语法').click()
    await button('定位到第 2 行').click()
    await editor.fill('// source check only\nthrow new Error("not executed")\n')
    assert.equal(await button('检查 JavaScript 语法').isDisabled(),true)
    await button('保存').click()
    await button('检查 JavaScript 语法').click()
    await page.getByText('语法检查通过 · 游戏运行待验证',{exact:true}).waitFor()
    await button('返回文件列表').click()
    await page.getByLabel('文件列表操作').click()
    await button('分类浏览').click()
    await page.getByLabel('内容分类',{exact:true}).selectOption('worlds')
    await page.getByText('使用项目内的 ZIP',{exact:true}).click()
    await page.getByLabel('世界 ZIP 项目相对路径').fill('world-ui.zip')
    await button('预览导入').click()
    await page.getByLabel('世界导入预览').getByText('Fixture world',{exact:true}).waitFor()
    await button('确认导入').click()
    await button('取消').click()
    const worlds=await rpc('project',{operation:'modpack_content',projectId,kind:'worlds',refresh:true})
    assert.ok(!worlds.entries.some(entry=>entry.path.endsWith('/world-ui')))
    await button('确认导入').click()
    await button('导入副本').click()
    await page.getByLabel('世界目录检查').getByText('Fixture world',{exact:true}).waitFor()
    await button('准备世界 ZIP').click()
    await page.getByRole('button',{name:'导出',exact:true}).waitFor()
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    await page.screenshot({path:'test-results/pack-world-320.png'})
    await button('打开目录').click()
    await page.getByRole('button',{name:/^level\.dat\b/}).waitFor()
    if(checkPackMigration){
      await page.getByLabel('文件列表操作').click()
      await button('分类浏览').click()
      await page.getByText('版本迁移',{exact:true}).click()
      const migration=page.getByLabel('整合包迁移预览')
      assert.equal(await migration.getByRole('button',{name:'预览影响'}).isDisabled(),true)
      await migration.getByLabel('迁移目标').selectOption('fabric/1.20.1')
      await button('预览影响').click()
      await migration.getByText('世界降级有损，世界存档默认排除。',{exact:true}).waitFor()
      await migration.getByText(/refresh_fixture 需要 minecraft/).first().waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
      await migration.scrollIntoViewIfNeeded()
      await page.screenshot({path:'test-results/pack-migration-320.png'})
      await migration.getByLabel('迁移目标').selectOption('quilt/1.20.1')
      assert.equal(await migration.getByText(/世界降级有损/).count(),0)
      await button('预览影响').click()
      await migration.getByText('更换加载器时请核对模组替代版本及模块 API。',{exact:true}).waitFor()
      await migration.getByText('世界降级有损，世界存档默认排除。',{exact:true}).waitFor()
    }
    await button('关闭项目文件').click()
    if(checkJarReferences){
      await button('添加项目内容').click()
      await button('项目文件').click()
      await page.getByRole('button',{name:/^reference-before\.jar\b/}).click()
      await button('比较版本').click()
      await page.getByRole('button',{name:/^reference-after\.jar\b/}).click()
      await button('检查依赖类引用').click()
      await page.getByLabel('使用方 JAR',{exact:true}).fill('reference-consumer.jar')
      await button('检查类引用').click()
      await page.getByText('目标 JAR 缺少类',{exact:true}).waitFor()
      await page.getByText('api.Removed',{exact:true}).waitFor()
      await page.getByText('类条目已变更',{exact:true}).waitFor()
      await page.getByText('目标只有版本化类条目',{exact:true}).waitFor()
      await page.getByText('JAR 来源和版本',{exact:true}).click()
      await page.getByText(/目标 · reference-after.jar · 2.0/).waitFor()
      await page.getByText('JAR 来源和版本',{exact:true}).click()
      await page.getByText('api.Removed',{exact:true}).scrollIntoViewIfNeeded()
      await page.screenshot({path:'test-results/jar-compatibility-320.png'})
      await button('下一页').click()
      await page.getByText('本页未发现相关差异',{exact:true}).waitFor()
      await button('上一页').click()
      await page.getByText('api.Removed',{exact:true}).waitFor()
      assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
      await button('关闭项目文件').click()
    }
    await button('灵感台').click()
    await button('添加项目内容').click()
    await button('项目文件').click()
    await page.getByLabel('文件列表操作').click()
    assert.equal(await button('对账模组').count(),0)
    await button('分类浏览').click()
    await page.getByLabel('按文件路径筛选').fill('refresh_fixture-server.toml')
    await config.click()
    assert.equal(await button('保存').isDisabled(),true)
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
    assert.deepEqual(errors,[])
  } finally {
    await browser?.close()
    await new Promise(resolve=>web.httpServer.close(resolve))
  }
}

try{
  const texture=randomBytes(128),archive=await zip({'Desktop/build.gradle':'plugins {}','Desktop/gradle/wrapper/gradle-wrapper.properties':'distributionUrl=https\\://services.gradle.org/distributions/gradle-9.5.1-bin.zip','Desktop/src/main/resources/fabric.mod.json':JSON.stringify({schemaVersion:1,id:'transfer_test',name:'Transfer',version:'1.0'}),'Desktop/src/main/resources/assets/transfer_test/textures/item/a.png':texture,'Desktop/src/main/java/Test.java':'class Test {}','Desktop/.gradle/cache.bin':randomBytes(200),'Desktop/build/libs/ignored.jar':'generated'})
  const preview=await upload(archive);assert.equal(preview.kind,'mod');assert.equal(preview.namespace,'transfer_test');assert.equal(preview.files,5);assert.equal(preview.skipped,2);pass('streamed project ZIP inspection keeps source assets and excludes build caches')
  const imported=await complete(await rpc('project',{operation:'import_start',ticket:preview.id,name:'桌面导入测试'})),project=imported.project
  assert.equal(project.name,'桌面导入测试');const info=await workspace.project(project.id)
  assert.deepEqual(await fs.readFile(path.join(info.path,'src/main/resources/assets/transfer_test/textures/item/a.png')),texture)
  assert.equal(await fs.stat(path.join(info.path,'.gradle')).catch(()=>null),null);pass('confirmed import atomically creates a managed project with intact resources')
  const report=await complete(await rpc('project',{operation:'check',projectId:project.id}));assert.ok(report.failed>0);assert.equal(report.gameVerified,false);assert.ok(report.checks.some(c=>c.id==='game-runtime'&&c.status==='not_run'));pass('static verification detects invalid PNG bytes and never claims a game run')
  const exported=await complete(await rpc('project',{operation:'archive',projectId:project.id})),response=await fetch('http://127.0.0.1:'+port+'/artifact/'+exported.id,{headers:{'x-modmind-token':token}}),bytes=Buffer.from(await response.arrayBuffer())
  assert.equal(response.headers.get('content-type'),'application/zip');assert.deepEqual(await content(bytes,'src/main/resources/assets/transfer_test/textures/item/a.png'),texture);assert.equal(await content(bytes,'.gradle/cache.bin'),null);assert.ok(await content(bytes,'modmind-transfer.json'));pass('source export is a real ZIP with resource bytes and portable project metadata')
  const again=await upload(bytes),roundtrip=await complete(await rpc('project',{operation:'import_start',ticket:again.id}));assert.equal(roundtrip.project.namespace,project.namespace);pass('exported source ZIP round trips without duplicate transfer metadata')
  const handoffFiles={
    'build.gradle': 'plugins {}',
    'modmind.project.json': JSON.stringify({kind:'mod',loader:'fabric',minecraftVersion:'1.21.1',name:'交接测试',namespace:'handoff_test',projectId:'desktop-project'}),
    'src/main/java/Example.java': 'class Example {}'
  }
  const list=Object.entries(handoffFiles).map(([path,text])=>({path,sizeBytes:Buffer.byteLength(text),sha256:createHash('sha256').update(text).digest('hex')}))
  const revision=createHash('sha256').update('modmind-project-revision-v1\0'+list.map(file=>[file.path,file.sizeBytes,file.sha256,''].join('\0')).join('')).digest('hex')
  const history=[{role:'user',text:'调整配方'},{role:'assistant',text:'已修改测试配方'}]
  const handoff={format:'modmind.project-zip.v1',projectId:'desktop-project',baseRevision:null,revision:'sha256-'+revision,
    files:list,sizeBytes:list.reduce((sum,file)=>sum+file.sizeBytes,0),conversations:[{id:'ws-from-desktop',title:'桌面工作台对话',surface:'workspace',messages:history}]}
  const packageFiles={'handoff.json':JSON.stringify(handoff),...Object.fromEntries(Object.entries(handoffFiles).map(([name,text])=>['project/'+name,text]))}
  const handoffPreview=await upload(await zip(packageFiles),'handoff.zip')
  assert.equal(handoffPreview.link.conversations,1)
  assert.equal(handoffPreview.link.revision,handoff.revision)
  const handoffImport=await complete(await rpc('project',{operation:'import_start',ticket:handoffPreview.id}))
  const copy=await workspace.project(handoffImport.project.id)
  assert.equal(await fs.readFile(path.join(copy.path,'src/main/java/Example.java'),'utf8'),handoffFiles['src/main/java/Example.java'])
  const portableChats=(await rpc('ai',{operation:'list',projectId:copy.id,surface:'workspace'})).conversations
  assert.equal(portableChats.length,1)
  assert.equal(portableChats[0].title,'桌面工作台对话')
  await fs.writeFile(path.join(copy.path,'.env'),'PRIVATE_TEST_VALUE=1')
  const handoffExport=await complete(await rpc('project',{operation:'link_archive',projectId:copy.id,conversationIds:[portableChats[0].id]}))
  const outgoing=await fetch('http://127.0.0.1:'+port+'/artifact/'+handoffExport.id,{headers:{'x-modmind-token':token}}).then(async r=>{assert.ok(r.ok);return Buffer.from(await r.arrayBuffer())})
  const outgoingManifest=JSON.parse(await content(outgoing,'handoff.json'))
  assert.equal(outgoingManifest.projectId,handoff.projectId)
  assert.equal(outgoingManifest.baseRevision,handoff.revision)
  assert.deepEqual(outgoingManifest.conversations[0].messages,history)
  assert.equal(await content(outgoing,'project/.env'),null)
  assert.equal((await upload(outgoing,'roundtrip.zip')).link.conversations,1)
  pass('desktop handoff ZIP imports and exports with selected conversation text, logical identity and no private environment file')
  const corruptHandoff=await upload(await zip({...packageFiles,'project/src/main/java/Example.java':'class Corrupt {}'}),'corrupt-handoff.zip')
  await assert.rejects(complete(await rpc('project',{operation:'import_start',ticket:corruptHandoff.id})),/校验失败/)
  assert.equal(await fs.readFile(path.join(copy.path,'src/main/java/Example.java'),'utf8'),handoffFiles['src/main/java/Example.java'])
  await rpc('project',{operation:'import_discard',ticket:corruptHandoff.id})
  pass('tampered handoff payload fails before changing the existing project')
  for(const target of [
    {loader:'forge',minecraft:'1.20.1',version:'1.20.1-47.4.0',java:17,plugin:'net.minecraftforge.gradle',property:'loader_version',descriptor:'mods.toml',id:'forge_fixture',idField:'forge_fixture'},
    {loader:'neoforge',minecraft:'1.21.1',version:'21.1.244',java:21,plugin:'net.neoforged.moddev',property:'neo_version',descriptor:'neoforge.mods.toml',id:'neo_fixture',idField:'${mod_id}'}
  ]){
    const files={
      'build.gradle':`plugins { id '${target.plugin}' }`,
      'gradle.properties':`minecraft_version=${target.minecraft}\n${target.property}=${target.version}\nmod_id=${target.id}\n`,
      [`src/main/resources/META-INF/${target.descriptor}`]:`modLoader="javafml"\nloaderVersion="[47,)"\n[[mods]]\nmodId="${target.idField}"\nversion="0.1.0"\n[[dependencies.${target.id}]]\nmodId="minecraft"\nversionRange="[${target.minecraft}]"\n`
    }
    const preview=await upload(await zip(files),target.loader+'.zip')
    assert.deepEqual([preview.loader,preview.minecraftVersion,preview.loaderVersion,preview.namespace],[target.loader,target.minecraft,target.version,target.id])
    const imported=(await complete(await rpc('project',{operation:'import_start',ticket:preview.id}))).project
    const details=await workspace.project(imported.id)
    assert.deepEqual([details.loader,details.loaderVersion,details.javaVersion,details.namespace],[target.loader,target.version,target.java,target.id])
    for(const [relative,expected] of Object.entries(files))assert.equal(await fs.readFile(path.join(details.path,relative),'utf8'),expected)
    const unknown=await upload(await zip({...files,'gradle.properties':`minecraft_version=${target.minecraft}\n${target.property}=1.+\nmod_id=${target.id}\n`}),target.loader+'-range.zip')
    assert.equal(unknown.loaderVersion,undefined)
    await rpc('project',{operation:'import_discard',ticket:unknown.id})
    const explicitVersion=target.loader==='forge'?'1.20.1-47.4.1':'21.1.243'
    const explicit=await upload(await zip({...files,'modmind.project.json':JSON.stringify({loader:target.loader,loaderVersion:explicitVersion,namespace:'declared_mod'})}),target.loader+'-explicit.zip')
    assert.deepEqual([explicit.loaderVersion,explicit.namespace],[explicitVersion,'declared_mod'])
    await rpc('project',{operation:'import_discard',ticket:explicit.id})
  }
  pass('Forge and NeoForge ZIPs preserve exact loader and descriptor identity without treating version ranges as installed loader versions')
  const before=(await workspace.list()).projects.length,unsafe=await zip({'aa/bb':'x'});for(let i=0;i<unsafe.length-5;i++)if(unsafe.subarray(i,i+5).toString()==='aa/bb'){Buffer.from('../bb').copy(unsafe,i);i+=4}await upload(unsafe,'unsafe.zip',token,400);assert.equal((await workspace.list()).projects.length,before);pass('path traversal is rejected before a project can be committed')
  await upload(await zip({'build.gradle':'x','Icon.png':'a','icon.png':'b'}),'duplicates.zip',token,400);pass('case-colliding archive paths are rejected instead of overwriting')
  const readonly=await rpc('session',{projectId:project.id,readOnly:true}),readToken=JSON.parse(await fs.readFile(readonly.configFile,'utf8')).token
  await upload(archive,'source.zip',readToken,403);
  await rpc('project',{operation:'snapshot',projectId:project.id},readToken,403)
  const readonlyCheck=await complete(await rpc('project',{operation:'check',projectId:project.id},readToken));assert.equal(readonlyCheck.gameVerified,false);pass('inspiration can request non-mutating validation without build permissions')
  await rpc('project',{operation:'search',projectId:roundtrip.project.id,query:'Test'},readToken,403);pass('read-only sessions cannot import, checkpoint or cross project boundaries')
  const assetDirectory = 'src/main/resources', assetData = randomBytes(257)
  const assetParams = { projectId: project.id, directory: assetDirectory, name: '用户贴图.png' }
  const assetPath = assetDirectory + '/' + assetParams.name
  await assetRequest(assetParams, { body: assetData, credential: readToken, status: 403 })
  await assetRequest({ ...assetParams, directory: '../' }, { body: assetData, status: 400 })
  await assetRequest({ ...assetParams, name: 'bad/name.png' }, { body: assetData, status: 400 })
  await assetRequest({ ...assetParams, directory: '.git' }, { body: assetData, status: 400 })
  const incomplete = await assetRequest(assetParams, { body: assetData })
  await assert.rejects(fs.stat(path.join(info.path, assetPath)), { code: 'ENOENT' })
  await assetRequest({ ticket: incomplete.ticket, bytes: '258' }, { status: 400 })
  assert.deepEqual(await fs.readdir(path.join(root, 'asset-import')), [])
  const stagedAsset = await assetRequest(assetParams, { body: assetData })
  await fs.writeFile(path.join(info.path, assetPath), 'same-name')
  await assetRequest({ ticket: stagedAsset.ticket, bytes: String(assetData.length) }, { status: 409 })
  assert.equal(await fs.readFile(path.join(info.path, assetPath), 'utf8'), 'same-name')
  await fs.unlink(path.join(info.path, assetPath))
  const finalAsset = await assetRequest(assetParams, { body: assetData })
  await assetRequest({ ticket: finalAsset.ticket, bytes: String(assetData.length) })
  await assetRequest(assetParams, { body: assetData, status: 409 })
  const assetInfo = await rpc('query', { operation: 'asset', projectId: project.id, path: assetPath }, readToken)
  assert.equal(assetInfo.size, assetData.length)
  assert.ok(assetInfo.previewable && !('file' in assetInfo))
  assert.deepEqual(await assetRequest({ projectId: project.id, path: assetPath }, { method: 'GET' }), assetData)
  await assetRequest({ projectId: project.id, path: assetPath }, { method: 'GET', credential: readToken, status: 403 })
  await rpc('query', { operation: 'asset', projectId: roundtrip.project.id, path: assetPath }, readToken, 403)
  const renamedAsset = assetDirectory + '/moved.png'
  await rpc('project', { operation: 'move', projectId: project.id, path: assetPath, to: renamedAsset, revision: assetInfo.revision })
  const movedAsset = await rpc('query', { operation: 'asset', projectId: project.id, path: renamedAsset })
  const recycledAsset = await rpc('project', { operation: 'remove_file', projectId: project.id, path: renamedAsset, revision: movedAsset.revision, confirmed: true })
  await rpc('project', { operation: 'restore_recycled', projectId: project.id, entryId: recycledAsset.entry.id, confirmed: true })
  assert.deepEqual(await fs.readFile(path.join(info.path, renamedAsset)), assetData)
  pass('asset import stages exact bytes, rejects conflicts and unsafe paths, and supports scoped preview and recovery')
  await complete(await rpc('project',{operation:'snapshot',projectId:project.id,label:'before'}));let recovery=await rpc('project',{operation:'snapshots',projectId:project.id});const first=recovery.points[0]
  let doc=await rpc('query',{operation:'read',projectId:project.id,path:'src/main/java/Test.java'});await rpc('write',{operation:'save',projectId:project.id,path:doc.path,content:'class Changed {}',revision:doc.revision})
  await complete(await rpc('project',{operation:'snapshot',projectId:project.id,label:'after'}));recovery=await rpc('project',{operation:'snapshots',projectId:project.id});const second=recovery.points[0]
  const rel='src/main/resources/assets/transfer_test/textures/item/a.png',one=await fs.stat(path.join(root,'recovery',first.id,'files',rel)),two=await fs.stat(path.join(root,'recovery',second.id,'files',rel)),live=await fs.stat(path.join(info.path,rel));assert.equal(one.ino,two.ino);assert.notEqual(one.ino,live.ino);pass('unchanged recovery files share storage while remaining independent of live files')
  await complete(await rpc('project',{operation:'restore_snapshot',projectId:project.id,snapshotId:first.id,confirmed:true}));doc=await rpc('query',{operation:'read',projectId:project.id,path:'src/main/java/Test.java'});assert.equal(doc.content,'class Test {}');assert.ok((await rpc('project',{operation:'snapshots',projectId:project.id})).points.some(p=>p.label==='恢复前'));pass('recovery verifies hashes and protects a before-restore version')
  for(let i=0;i<4;i++)await complete(await rpc('project',{operation:'snapshot',projectId:project.id,label:'limit '+i}));recovery=await rpc('project',{operation:'snapshots',projectId:project.id});assert.equal(recovery.points.length,3);assert.ok(recovery.bytes<=recovery.limit);pass('recovery retention is bounded to three points and its global disk budget')
  await rpc('project',{operation:'move',projectId:project.id,path:doc.path,to:'src/main/java/Moved.java',revision:'0'.repeat(64)},token,400)
  await rpc('project',{operation:'move',projectId:project.id,path:doc.path,to:'src/main/java/Moved.java',revision:doc.revision});const moved=await rpc('query',{operation:'read',projectId:project.id,path:'src/main/java/Moved.java'});assert.equal(moved.content,doc.content);assert.equal((await rpc('project',{operation:'search',projectId:project.id,query:'class Test',content:true})).matches[0].path,moved.path);pass('file move checks revisions and project content search finds real saved text')
  await rpc('project',{operation:'remove_file',projectId:project.id,path:moved.path,revision:moved.revision,confirmed:true});assert.equal((await rpc('query',{operation:'read',projectId:project.id,path:moved.path})).exists,false);pass('file removal creates a recovery point and removes only the bound file')
  const packZip=await zip({'Pack/modmind.project.json':JSON.stringify({kind:'modpack',name:'导入整合包',namespace:'import_pack',loader:'fabric',minecraftVersion:'1.21.1'}),'Pack/mods/local.jar':await fs.readFile('dist/runtime/gradle-wrapper.jar'),'Pack/config/a.json':'{"value":true}'}),packPreview=await upload(packZip),pack=(await complete(await rpc('project',{operation:'import_start',ticket:packPreview.id}))).project
  assert.equal((await rpc('query',{operation:'pack',projectId:pack.id})).mods.length,1);assert.equal(JSON.parse((await rpc('query',{operation:'read',projectId:pack.id,path:'overrides/config/a.json'})).content).value,true);pass('pack source import rebases config and adopts actual bundled JARs')
  const localJar = await fs.readFile('dist/runtime/gradle-wrapper.jar')
  const index = {formatVersion:1,game:'minecraft',versionId:'1',name:'侧别覆盖',files:[],dependencies:{minecraft:'1.21.1','fabric-loader':'0.16.14'}}
  const layers = {'overrides/config/test.txt':'common','client-overrides/config/test.txt':'client','server-overrides/config/test.txt':'server'}
  const packInput = {'modrinth.index.json':JSON.stringify(index),'overrides/mods/local.jar':localJar,...layers}
  const mrPreview = await upload(await zip(packInput), 'local.mrpack')
  const mrpack = (await complete(await rpc('project', {operation:'import_start',ticket:mrPreview.id}))).project
  const mrInfo = await workspace.project(mrpack.id)
  assert.equal(mrInfo.loaderVersion, '0.16.14')
  const manifestWithEmbeddedJar = await rpc('query', {operation:'pack',projectId:mrpack.id})
  assert.deepEqual(manifestWithEmbeddedJar.mods.map(mod => mod.fileName), ['local.jar'])
  assert.deepEqual(await fs.readFile(path.join(mrInfo.path,'mods/local.jar')), localJar)
  for (const [relative, expected] of Object.entries(layers)) {
    assert.equal(await fs.readFile(path.join(mrInfo.path,relative),'utf8'), expected)
  }
  const mrArtifact = await workspace.exportPack(mrpack.id)
  const mrResponse = await fetch('http://127.0.0.1:'+port+'/artifact/'+mrArtifact.id,{headers:{'x-modmind-token':token}})
  assert.ok(mrResponse.ok)
  const mrBytes = Buffer.from(await mrResponse.arrayBuffer())
  assert.deepEqual(await content(mrBytes,'overrides/mods/local.jar'), localJar)
  for (const [relative, expected] of Object.entries(layers)) {
    assert.equal((await content(mrBytes,relative)).toString('utf8'), expected)
  }
  const exportedIndex = JSON.parse((await content(mrBytes,'modrinth.index.json')).toString('utf8'))
  assert.deepEqual(exportedIndex.dependencies, index.dependencies)
  const collision = await upload(await zip({...packInput,'mods/LOCAL.jar':localJar}), 'collision.mrpack')
  const countBeforeCollision = (await workspace.list()).projects.length
  await assert.rejects(complete(await rpc('project', {operation:'import_start',ticket:collision.id})), /含同名模组/)
  assert.equal((await workspace.list()).projects.length, countBeforeCollision)
  await rpc('project', {operation:'import_discard',ticket:collision.id})
  pass('local mrpack import registers embedded JARs, preserves side layers and loader version, and rejects collisions')
  const missingIndex = {...index,files:[{path:'mods/pending.jar',downloads:['https://cdn.modrinth.com/data/example/pending.jar'],hashes:{sha1:'1'.repeat(40),sha512:'2'.repeat(128)},fileSize:2048}]}
  const incompletePackPreview = await upload(await zip({...packInput,'modrinth.index.json':JSON.stringify(missingIndex)}),'incomplete.mrpack')
  const partialPack = await complete(await rpc('project', {operation:'import_start',ticket:incompletePackPreview.id}))
  assert.equal(partialPack.unresolvedDependencies,1)
  assert.equal((await rpc('query', {operation:'pack',projectId:partialPack.project.id})).source.unresolvedDependencies,1)
  await assert.rejects(workspace.exportPack(partialPack.project.id), /1 个必需文件未完成/)
  pass('local-only imports retain the unresolved count and cannot export an incomplete mrpack')
  const packPath=(await workspace.project(pack.id)).path
  const manifest=path.join(packPath,'modmind.pack.json'), manifestBytes=await fs.readFile(manifest)
  await fs.writeFile(manifest,'invalid manifest fixture')
  await rpc('project',{operation:'rename',projectId:pack.id,name:'失败时保留原名'},token,400)
  assert.equal((await rpc('query',{operation:'project',projectId:pack.id})).name,pack.name)
  await fs.writeFile(manifest,manifestBytes)
  const descriptor=path.join(packPath,'modmind.project.json')
  const metadata={...JSON.parse(await fs.readFile(descriptor,'utf8')),fixtureField:'kept'}
  await fs.writeFile(descriptor,JSON.stringify(metadata))
  const oldConfig=await fs.readFile(path.join(packPath,'overrides/config/a.json'))
  const renamed=await rpc('project',{operation:'rename',projectId:pack.id,name:'修改后的显示名'})
  assert.equal(renamed.namespace,pack.namespace)
  assert.equal((await rpc('query',{operation:'project',projectId:pack.id})).name,renamed.name)
  assert.equal((await rpc('query',{operation:'pack',projectId:pack.id})).name,renamed.name)
  assert.deepEqual(JSON.parse(await fs.readFile(descriptor,'utf8')),{...metadata,name:renamed.name})
  assert.deepEqual(await fs.readFile(path.join(packPath,'overrides/config/a.json')),oldConfig)
  pass('display-name edits preserve the namespace, other metadata, and source; invalid manifests leave the previous name')
  const request=await connectMcp(readonly)
  const result=await request('tools/call',{name:'modmind_mobile_project',arguments:{operation:'search',query:'build.gradle'}});assert.ok(!result.result.isError&&result.result.content.some(c=>c.text?.includes('build.gradle')))
  const catalog = await request('tools/list', {})
  assert.ok(catalog.result.tools.find(tool => tool.name === 'modmind_mobile_query').inputSchema.properties.operation.enum.includes('asset'))
  const assetTool = await request('tools/call', { name: 'modmind_mobile_query', arguments: { operation: 'asset', path: renamedAsset } })
  assert.equal(JSON.parse(assetTool.result.content[0].text).size, assetData.length)
  const denied=await request('tools/call',{name:'modmind_mobile_project',arguments:{operation:'remove_snapshot',snapshotId:recovery.points[0].id,confirmed:true}});assert.ok(denied.result.isError);pass('actual MCP transport searches the bound project and enforces write denial')
  const refresh={operation:'modpack_mods_refresh',projectId:pack.id,confirmed:true}
  const refreshCall=(client,args)=>client('tools/call',{name:'modmind_mobile_project',arguments:{...refresh,...args}}).then(response=>response.result)
  const firstJar=await zip({'fabric.mod.json':JSON.stringify({schemaVersion:1,id:'refresh_fixture',version:'1.0'}),'padding.bin':randomBytes(2048)})
  const nextJar=await zip({'fabric.mod.json':JSON.stringify({schemaVersion:1,id:'refresh_fixture',version:'2.0',depends:{minecraft:'1.21.1'}}),'padding.bin':randomBytes(2048)})
  const modsPath=path.join(packPath,'mods')
  await fs.mkdir(modsPath,{recursive:true})
  for(const name of ['removed.jar','replaced.jar'])await fs.writeFile(path.join(modsPath,name),firstJar)
  await complete(await rpc('project',refresh))
  await fs.unlink(path.join(modsPath,'removed.jar'))
  await fs.writeFile(path.join(modsPath,'replaced.jar'),nextJar)
  await fs.writeFile(path.join(modsPath,'copy.jar'),nextJar)
  const lockPath=path.join(packPath,'modmind.modpack.lock.json')
  const readLock=()=>fs.readFile(lockPath).catch(error=>{if(error.code==='ENOENT')return null;throw error})
  const upstream=await readLock()
  const writer=await connectMcp(await rpc('session',{projectId:pack.id,readOnly:false}))
  const reader=await connectMcp(await rpc('session',{projectId:pack.id,readOnly:true}))
  const projectTool=(await writer('tools/list',{})).result.tools.find(tool=>tool.name==='modmind_mobile_project')
  assert.ok(projectTool.inputSchema.properties.operation.enum.includes(refresh.operation))
  assert.equal((await refreshCall(reader)).isError,true)
  assert.equal((await refreshCall(writer,{projectId:project.id})).isError,true)
  assert.equal((await refreshCall(writer,{confirmed:undefined})).isError,true)
  assert.equal((await refreshCall(writer,{directory:'../mods'})).isError,true)
  const submitted=await refreshCall(writer)
  assert.ok(!submitted.isError,JSON.stringify(submitted))
  const jobId=JSON.parse(submitted.content[0].text).id
  await complete({id:jobId})
  const jobResult=await writer('tools/call',{name:'modmind_mobile_job',arguments:{operation:'status',jobId}})
  const reconciled=JSON.parse(jobResult.result.content[0].text).result
  assert.deepEqual(reconciled.added,{count:1,files:['copy.jar']})
  assert.deepEqual(reconciled.missing,{count:1,files:['removed.jar']})
  assert.deepEqual(reconciled.replaced,{count:1,files:['replaced.jar']})
  assert.deepEqual(reconciled.duplicates,{count:1,groups:[{kind:'bytes',count:2,files:['copy.jar','replaced.jar']}]})
  assert.equal(reconciled.updated,true)
  assert.deepEqual(await fs.readFile(path.join(modsPath,'copy.jar')),nextJar)
  assert.deepEqual(await fs.readFile(path.join(modsPath,'replaced.jar')),nextJar)
  assert.deepEqual(await readLock(),upstream)
  pass('actual MCP reconciles manual JAR changes, preserves bytes and upstream lock, and enforces scope and confirmation')

  const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
  const locked=(provider,jar)=>({provider,projectId:provider+'-fixture',versionId:'record-v1',versionName:'Fixture',
    fileName:'replaced.jar',sha256:hash(jar),size:jar.length,side:'both',sources:[],installedAt:'2026-11-01T00:00:00Z'})
  const originalLock=Buffer.from(JSON.stringify({version:1,minecraftVersion:pack.minecraftVersion,loader:pack.loader,mods:[
    locked('modrinth',nextJar),locked('curseforge',firstJar)
  ]},null,2)+'\n')
  const lockCall=(client,arguments_)=>client('tools/call',{name:'modmind_mobile_project',arguments:arguments_}).then(response=>response.result)
  const lockInspect=async()=>{
    const result=await lockCall(reader,{operation:'modpack_lock_inspect'})
    assert.ok(!result.isError,JSON.stringify(result))
    return complete(JSON.parse(result.content[0].text))
  }
  await fs.writeFile(lockPath,originalLock)
  const lockPreview=await lockInspect()
  assert.equal(lockPreview.canRepair,true)
  assert.deepEqual(lockPreview.duplicateFiles,['replaced.jar'])
  assert.equal(lockPreview.recordsAfterRepair,1)
  const repair={operation:'modpack_lock_repair',revision:lockPreview.revision,confirmed:true}
  assert.equal((await lockCall(reader,repair)).isError,true)
  await fs.writeFile(path.join(modsPath,'replaced.jar'),firstJar)
  const stale=await rpc('project',{...repair,projectId:pack.id})
  await assert.rejects(complete(stale),/已变化/)
  assert.deepEqual(await readLock(),originalLock)
  await fs.writeFile(path.join(modsPath,'replaced.jar'),Buffer.from('external drift'))
  const drifted=await lockInspect()
  assert.equal(drifted.canRepair,false)
  assert.equal(drifted.errors[0].actualSha256,hash(Buffer.from('external drift')))
  await fs.writeFile(path.join(modsPath,'replaced.jar'),nextJar)
  const lockApproval=async (input,allow)=>{
    const submitted=lockCall(writer,input)
    for(let attempt=0;attempt<100;attempt++){
      const {pending}=await rpc('settings',{operation:'approvals'})
      if(pending.length){
        await rpc('settings',{operation:'decide',id:pending[0].id,allow})
        return submitted
      }
      await new Promise(resolve=>setTimeout(resolve,25))
    }
    return submitted
  }
  assert.equal((await lockApproval(repair,false)).isError,true)
  assert.deepEqual(await readLock(),originalLock)
  const accepted=await lockApproval(repair,true)
  assert.ok(!accepted.isError,JSON.stringify(accepted))
  const repairJob=JSON.parse(accepted.content[0].text)
  const repaired=await complete(repairJob)
  assert.equal(repaired.repaired,true)
  const afterRepair=await readLock()
  assert.deepEqual(JSON.parse(afterRepair).mods.map(mod=>mod.provider),['modrinth'])
  const undo={operation:'modpack_lock_restore',repairId:repairJob.id,confirmed:true}
  await fs.writeFile(lockPath,Buffer.concat([afterRepair,Buffer.from(' ')]))
  await assert.rejects(complete(await rpc('project',{...undo,projectId:pack.id})),/已变化/)
  await fs.writeFile(lockPath,afterRepair)
  const restored=await lockApproval(undo,true)
  assert.ok(!restored.isError,JSON.stringify(restored))
  assert.equal((await complete(JSON.parse(restored.content[0].text))).restored,true)
  assert.deepEqual(await readLock(),originalLock)
  assert.deepEqual(await fs.readFile(path.join(modsPath,'replaced.jar')),nextJar)
  pass('actual MCP audits lock drift, previews a byte-verified repair, requires approval and restores the exact prior lock')

  const configFile='overrides/config/refresh_fixture-server.toml'
  for(const file of [configFile,'overrides/defaultconfigs/world.toml','overrides/serverconfig/host.toml','overrides/config/unknown.bin','overrides/options.txt','server-overrides/config/host-only.toml']){
    await fs.mkdir(path.dirname(path.join(packPath,file)),{recursive:true})
    await fs.writeFile(path.join(packPath,file),'enabled = true\nunknown_flag = "retain"\n')
  }
  for(let index=0;index<25;index++)await fs.writeFile(path.join(packPath,'overrides/config',`extra-${index}.toml`),'active = true\n')
  await fs.writeFile(path.join(packPath,'modmind.pack-content.json'),JSON.stringify({version:1,items:[{
    path:'resourcepacks/remote.zip',kind:'resourcepacks',scope:'client',delivery:'remote',
    sourceUrl:'https://example.test/path?credential=synthetic-private-value',addedAt:'2026-11-01'
  }]}))
  const inventory=async args=>{
    const result=await lockCall(reader,{operation:'modpack_content',...args})
    assert.ok(!result.isError,JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  }
  const configPage=await inventory({kind:'config',refresh:true})
  assert.equal(configPage.nextOffset,24)
  assert.equal((await inventory({kind:'config',offset:24})).entries.length,configPage.total-24)
  const grouped=await inventory({kind:'config',query:'refresh_fixture-server.toml'})
  assert.deepEqual(grouped.entries[0].ownerHint,{id:'refresh_fixture',name:'refresh_fixture'})
  assert.equal(grouped.entries[0].editable,true)
  assert.equal(grouped.entries[0].path,configFile)
  const serverInventory=await inventory({kind:'server'})
  assert.ok(serverInventory.entries.every(row=>row.scope==='server'))
  assert.ok(serverInventory.entries.some(row=>row.path==='server-overrides/config/host-only.toml'&&row.editable))
  assert.equal((await inventory({kind:'other',query:'unknown.bin'})).entries[0].editable,false)
  assert.equal((await inventory({kind:'client'})).entries[0].path,'overrides/options.txt')
  const missingOrigin=(await inventory({kind:'resourcepacks'})).entries.find(row=>row.path.endsWith('/remote.zip'))
  assert.equal(missingOrigin.present,false)
  assert.equal(missingOrigin.recordedOrigin,'example.test')
  assert.doesNotMatch(JSON.stringify(missingOrigin),/synthetic-private-value/)
  assert.equal((await lockCall(reader,{operation:'modpack_content',projectId:project.id})).isError,true)
  pass('actual read-only MCP pages categorized files, links config names to parsed JAR identities, labels unknown files and stale origins')
  const script='overrides/kubejs/server_scripts/syntax-bad.js'
  const writeScript=(file,content)=>rpc('write',{operation:'save',projectId:pack.id,path:file,revision:null,content})
  const invalidScript=await writeScript(script,'// fixture\nconst value = ;\n')
  const validScript=await writeScript('overrides/kubejs/client_scripts/syntax-ok.js','throw new Error("never run this fixture")\n')
  const zenScript=await writeScript('overrides/scripts/recipes.zs','// crafttweaker fixture\n')
  const checkScript=(doc,args={})=>lockCall(reader,{operation:'modpack_script_check',path:doc.path,revision:doc.revision,...args})
  const invalidSyntax=JSON.parse((await checkScript(invalidScript)).content[0].text)
  assert.equal(invalidSyntax.syntax,'error')
  assert.equal(invalidSyntax.diagnostic.line,2)
  const validSyntax=JSON.parse((await checkScript(validScript)).content[0].text)
  assert.equal(validSyntax.syntax,'valid')
  assert.equal(validSyntax.role,'client_scripts')
  assert.equal(validSyntax.runtime,'not_run')
  const zenSyntax=JSON.parse((await checkScript(zenScript)).content[0].text)
  assert.equal(zenSyntax.role,'crafttweaker')
  assert.equal(zenSyntax.syntax,'valid')
  assert.equal((await checkScript(validScript,{revision:'0'.repeat(64)})).isError,true)
  assert.equal((await checkScript(validScript,{projectId:project.id})).isError,true)
  pass('actual MCP checks saved KubeJS syntax and line diagnostics without executing the source or accepting stale revisions')
  const region=Buffer.from('fixture region bytes')
  const originalWorld=process.env.MODMIND_WORLD_SOURCE?await readFixtureFiles(process.env.MODMIND_WORLD_SOURCE):{'level.dat':fixtureLevel,'region/r.0.0.mca':region}
  const worldArchive=await zip(Object.fromEntries(Object.entries(originalWorld).map(([file,bytes])=>['Backup/'+file,bytes])))
  await fs.writeFile(path.join(packPath,'world.zip'),worldArchive)
  await fs.writeFile(path.join(packPath,'world-ui.zip'),await zip({'level.dat':fixtureLevel,'region/r.0.0.mca':region}))
  await fs.writeFile(path.join(packPath,'invalid-world.zip'),await zip({'level.dat':'invalid NBT'}))
  await fs.writeFile(path.join(packPath,'case-world.zip'),await zip({'level.dat':fixtureLevel,'Region/r.0.0.mca':region,'region/r.1.0.mca':region}))
  const worldCall=(client,input)=>lockCall(client,input).then(result=>{
    assert.ok(!result.isError,JSON.stringify(result))
    return JSON.parse(result.content[0].text)
  })
  const worldPlan=await worldCall(reader,{operation:'pack_world_preview',path:'world.zip'})
  assert.equal(worldPlan.files,Object.keys(originalWorld).length)
  assert.equal(worldPlan.path,'overrides/saves/world')
  assert.equal(worldPlan.requiredBytes,worldPlan.bytes+128*1024*1024)
  for(const invalid of ['invalid-world.zip','case-world.zip','../world.zip'])assert.equal((await lockCall(reader,{operation:'pack_world_preview',path:invalid})).isError,true)
  const worldImport={operation:'pack_world_import',path:worldPlan.source,revision:worldPlan.revision,confirmed:true}
  assert.equal((await lockCall(reader,worldImport)).isError,true)
  assert.equal((await lockCall(writer,{...worldImport,projectId:project.id})).isError,true)
  assert.equal((await lockApproval(worldImport,false)).isError,true)
  const corrupt=await zip({'level.dat':fixtureLevel,'region/r.0.0.mca':region})
  const central=Buffer.from([0x50,0x4b,0x01,0x02])
  const corruptCrc=corrupt.indexOf(central,corrupt.indexOf(central)+4)+16
  corrupt[corruptCrc]^=1
  const corruptSource=path.join(packPath,'corrupt-world.zip')
  await fs.writeFile(corruptSource,corrupt)
  const corruptPlan=await worldCall(reader,{operation:'pack_world_preview',path:'corrupt-world.zip'})
  await assert.rejects(complete(await rpc('project',{...worldImport,projectId:pack.id,path:corruptPlan.source,revision:corruptPlan.revision})),/校验失败/)
  await assert.rejects(fs.stat(path.join(packPath,corruptPlan.path)),{code:'ENOENT'})
  assert.ok(!(await fs.readdir(path.join(packPath,'.modmind'))).some(name=>name.startsWith('world-import-')))
  assert.deepEqual(await fs.readFile(corruptSource),corrupt)
  const worldFile=path.join(packPath,worldPlan.path,'level.dat')
  await assert.rejects(fs.stat(worldFile),{code:'ENOENT'})
  await fs.writeFile(path.join(packPath,'world.zip'),await zip({'level.dat':fixtureLevel}))
  assert.equal((await lockCall(writer,worldImport)).isError,true)
  await fs.writeFile(path.join(packPath,'world.zip'),worldArchive)
  const importedWorld=await lockApproval(worldImport,true)
  assert.ok(!importedWorld.isError,JSON.stringify(importedWorld))
  assert.equal((await complete(JSON.parse(importedWorld.content[0].text))).path,worldPlan.path)
  assert.deepEqual(await readFixtureFiles(path.join(packPath,worldPlan.path)),originalWorld)
  assert.deepEqual(await fs.readFile(path.join(packPath,'world.zip')),worldArchive)
  assert.equal((await lockCall(reader,{operation:'pack_world_preview',path:'world.zip'})).isError,true)
  const worldDetails=await worldCall(reader,{operation:'pack_world_inspect',path:worldPlan.path})
  const exportWorld={operation:'pack_world_export',path:worldDetails.path,revision:worldDetails.revision}
  const originalRegion=Object.entries(originalWorld).find(([file,bytes])=>file.endsWith('.mca')&&bytes.length)
  assert.ok(originalRegion)
  const [regionName,regionBytes]=originalRegion
  const regionPath=path.join(packPath,worldPlan.path,regionName)
  const altered=Buffer.from(regionBytes);altered[0]^=1
  await fs.writeFile(regionPath,altered)
  await assert.rejects(complete(await rpc('project',{...exportWorld,projectId:pack.id})),/已变化/)
  await fs.writeFile(regionPath,regionBytes)
  const worldArtifact=await complete(await worldCall(writer,exportWorld))
  const worldResponse=await fetch('http://127.0.0.1:'+port+'/artifact/'+worldArtifact.id,{headers:{'x-modmind-token':token}})
  assert.equal(worldResponse.status,200)
  const worldOutput=Buffer.from(await worldResponse.arrayBuffer())
  for(const [file,bytes] of Object.entries(originalWorld))assert.deepEqual(await content(worldOutput,'world/'+file),bytes)
  assert.ok((await inventory({kind:'worlds',refresh:true})).entries.some(entry=>entry.path===worldPlan.path&&entry.directory))
  const directory=await worldCall(reader,{operation:'directory_info',path:worldPlan.path})
  const recycled=await worldCall(writer,{operation:'remove_directory',path:worldPlan.path,revision:directory.revision,confirmed:true})
  await assert.rejects(fs.stat(worldFile),{code:'ENOENT'})
  await worldCall(writer,{operation:'restore_recycled',entryId:recycled.entry.id,confirmed:true})
  assert.deepEqual(await readFixtureFiles(path.join(packPath,worldPlan.path)),originalWorld)
  pass('actual MCP previews bounded world ZIPs, denies invalid and stale inputs, imports only an approved copy, and exports byte-identical files')
  if(checkPackMigration){
    const migration={operation:'modpack_migration_preview',migrationTarget:'fabric/1.20.1'}
    assert.ok(projectTool.inputSchema.properties.operation.enum.includes(migration.operation))
    const before=await readFixtureFiles(packPath)
    const preview=await worldCall(reader,migration)
    assert.deepEqual(preview.source,{loader:'fabric',minecraftVersion:'1.21.1'})
    assert.equal(preview.target.javaVersion,17)
    assert.equal(preview.loaderChanged,false)
    assert.equal(preview.downgrade,true)
    assert.equal(preview.content.find(item=>item.kind==='worlds').copyByDefault,false)
    assert.ok(preview.content.find(item=>item.kind==='worlds').paths.some(file=>file.startsWith(worldPlan.path)))
    assert.equal(preview.content.find(item=>item.kind==='scripts').status,'review')
    assert.ok(preview.findings.some(item=>item.id.startsWith('depends:client:')&&item.detail.includes('1.21.1')))
    assert.ok(preview.findings.some(item=>item.id==='duplicate:server:refresh_fixture'))
    const quilt=await worldCall(reader,{...migration,migrationTarget:'quilt/1.20.1'})
    assert.equal(quilt.loaderChanged,true)
    assert.equal(quilt.content.find(item=>item.kind==='worlds').copyByDefault,false)
    assert.ok(quilt.findings.some(item=>item.label==='加载器兼容性'&&item.detail.includes('fabric')))
    for(const target of ['fabric/1.21.1','fabric/1.19.1','../mods']){
      assert.equal((await lockCall(reader,{...migration,migrationTarget:target})).isError,true)
    }
    assert.equal((await lockCall(reader,{...migration,projectId:project.id})).isError,true)
    assert.equal((await lockCall(request,migration)).isError,true)
    assert.deepEqual(await readFixtureFiles(packPath),before)
    pass('actual read-only MCP previews Fabric version and Quilt loader changes, reports local JAR conflicts and blocks world downgrade without writing')
    const replacement='replacement.jar'
    const bytes=await zip({'fabric.mod.json':JSON.stringify({schemaVersion:1,id:'refresh_fixture',version:'3.0',depends:{minecraft:'1.20.4'}}),
      'proof/Entry.class':Buffer.from('cafebabe0000003d','hex'),'padding.bin':randomBytes(2048)})
    await fs.writeFile(path.join(packPath,replacement),bytes)
    const expanded={...migration,migrationTarget:'fabric/1.20.4'}
    const updated=await worldCall(reader,expanded)
    assert.ok(updated.replacements,JSON.stringify(updated))
    const source=updated.replacements.find(item=>item.path==='mods/replaced.jar')
    assert.ok(source,JSON.stringify(updated.replacements))
    const verified=await worldCall(reader,{...expanded,operation:'modpack_migration_jar',path:replacement})
    assert.equal(verified.sha256,hash(bytes))
    const apply={...expanded,operation:'modpack_migration_apply',revision:updated.revision,copyContent:true,confirmed:true,
      replacements:[{source:source.path,...verified}]}
    assert.equal((await lockCall(reader,apply)).isError,true)
    const rejected=await lockApproval(apply,false)
    assert.equal(rejected.isError,true)
    const accepted=await lockApproval(apply,true)
    assert.ok(!accepted.isError,JSON.stringify(accepted))
    const copy=await complete(JSON.parse(accepted.content[0].text))
    assert.equal(copy.minecraftVersion,'1.20.4')
    const copyPath=path.join(path.dirname(packPath),copy.id)
    assert.deepEqual(await fs.readFile(path.join(copyPath,'mods',replacement)),bytes)
    await assert.rejects(fs.stat(path.join(copyPath,worldPlan.path)),{code:'ENOENT'})
    assert.deepEqual(await fs.readFile(path.join(copyPath,configFile)),await fs.readFile(path.join(packPath,configFile)))
    const history=await worldCall(reader,{operation:'modpack_migration_history'})
    assert.equal(history.records[0].targetProjectId,copy.id)
    assert.ok(history.records[0].omitted.includes(worldPlan.path+'/level.dat'))
    const undone=await lockApproval({operation:'modpack_migration_undo',targetProjectId:copy.id,confirmed:true},true)
    assert.ok(!undone.isError,JSON.stringify(undone))
    assert.equal((await complete(JSON.parse(undone.content[0].text))).state,'undone')
    assert.equal((await worldCall(reader,{operation:'modpack_migration_history'})).records[0].state,'undone')
    await assert.rejects(fs.stat(copyPath),{code:'ENOENT'})
    await fs.rm(path.join(packPath,replacement))
    assert.deepEqual(await readFixtureFiles(packPath),before)
    pass('actual MCP applies manual replacement to a 1.20.4 pack copy and undoes to recycle without changing source bytes')

  }
  if (checkVersionAdditions) {
    const addonCall = (client, operation, other = {}) => client('tools/call', {
      name: 'modmind_mobile_project', arguments: { operation, ...other }
    }).then(reply => reply.result)
    const addonTargets = [
      ['bedrock', '1.20.80', '1.10.0'], ['bedrock', '1.21.100', '2.0.0'], ['bedrock', '1.26.30', '2.8.0'],
      ['bedrock', '1.26.40', '2.9.0'], ['bedrock', '1.26.50', '2.10.0'],
      ...['netease-pc', 'netease-mobile'].flatMap(loader => [['3.8', '1.21.0'], ['3.9', '1.21.120'], ['3.10', '1.21.130']].map(([version, engine]) => [loader, version, engine]))
    ]
    for (const [index, [loader, minecraftVersion, dependency]] of addonTargets.entries()) {
      const addon = await rpc('create', { name: 'Addon ' + index, namespace: 'addon_' + index, kind: 'mod', loader, minecraftVersion })
      const { path: addonPath } = await workspace.project(addon.id)
      const projectId = addon.id
      const operation = (operation, more = {}) => rpc('project', { projectId, operation, ...more })
      assert.equal((await complete(await operation('addon_check'))).success, true)
      const result = await complete(await operation('addon_package'))
      assert.equal(result.gameVerified, false)
      const packaged = await fetch('http://127.0.0.1:' + port + '/artifact/' + result.artifact.id, { headers: { 'x-modmind-token': token } })
      assert.equal(packaged.status, 200)
      const bytes = Buffer.from(await packaged.arrayBuffer())
      assert.equal(hash(bytes), result.artifact.sha256)
      if (loader === 'bedrock') {
        assert.ok(result.artifact.name.endsWith('.mcaddon'))
        const behavior = await content(bytes, addon.namespace + '-behavior.mcpack')
        const resources = await content(bytes, addon.namespace + '-resources.mcpack')
        const manifest = JSON.parse(await content(behavior, 'manifest.json'))
        assert.equal(manifest.dependencies.find(item => item.module_name === '@minecraft/server').version, dependency)
        assert.equal(manifest.header.min_engine_version.join('.'), minecraftVersion)
        assert.equal(manifest.dependencies[0].uuid, JSON.parse(await content(resources, 'manifest.json')).header.uuid)
        assert.ok(await content(behavior, 'scripts/main.js'))
      } else {
        assert.ok(result.artifact.name.endsWith(loader === 'netease-pc' ? '-pc.zip' : '-mobile.zip'))
        assert.equal(JSON.parse(await content(bytes, 'behavior_pack/manifest.json')).header.min_engine_version.join('.'), dependency)
        assert.match((await content(bytes, 'behavior_pack/modMain.py')).toString(), /RegisterSystem/)
        assert.match((await rpc('query', { operation: 'read', projectId, path: 'behavior_pack/modMain.py' })).content, /RegisterSystem/)
      }
      assert.equal((await fs.readdir(addonPath)).includes('build'), false)
      if (index === 4 || index === 10) {
        const archive = await complete(await operation('archive'))
        const source = await fs.readFile((await workspace.artifactFile(archive.id, addon.id)).file)
        const ticket = await upload(source, 'addon-source.zip')
        const restored = (await complete(await rpc('project', { operation: 'import_start', ticket: ticket.id }))).project
        assert.deepEqual([restored.loader, restored.minecraftVersion], [loader, minecraftVersion])
        const read = await connectMcp(await rpc('session', { projectId, readOnly: true }))
        assert.ok((await read('tools/list', {})).result.tools.find(tool => tool.name === 'modmind_mobile_project').inputSchema.properties.operation.enum.includes('addon_package'))
        const check = await addonCall(read, 'addon_check')
        assert.equal((await complete(JSON.parse(check.content[0].text))).success, true)
        assert.equal((await addonCall(read, 'addon_package')).isError, true)
        assert.equal((await addonCall(read, 'addon_check', { projectId: restored.id })).isError, true)
        const writable = await connectMcp(await rpc('session', { projectId, readOnly: false }))
        const deliver = await addonCall(writable, 'addon_package')
        assert.equal((await complete(JSON.parse(deliver.content[0].text))).success, true)
        const manifestFile = path.join(addonPath, 'behavior_pack', 'manifest.json')
        const original = await fs.readFile(manifestFile)
        const manifest = JSON.parse(original)
        manifest.header.min_engine_version = [0, 0, 0]
        await fs.writeFile(manifestFile, JSON.stringify(manifest))
        assert.equal((await complete(await operation('addon_check'))).success, false)
        await assert.rejects(complete(await operation('addon_package')), /最低引擎版本/)
        await fs.writeFile(manifestFile, original)
      }
    }
    pass('all eleven Bedrock and NetEase targets validate and package; source round trips and scoped MCP checks pass')
    for (const [loader, source, target, expectedApi] of [
      ['paper', '1.20.4', '1.21.4', '1.21.4-R0.1-SNAPSHOT'],
      ['spigot', '1.21.4', '1.21.11', '1.21.11-R0.2-SNAPSHOT'],
      ['folia', '1.20.4', '1.21.11', '1.21.11-R0.1-SNAPSHOT']
    ]) {
      const created = await rpc('create', { name: loader + ' migration fixture', namespace: loader + '_target', kind: 'server-plugin', loader, minecraftVersion: source })
      const projectId = created.id
      const before = await rpc('query', { operation: 'server_plugin', projectId })
      const preview = await rpc('project', { operation: 'fabric_migration_preview', projectId, target })
      assert.deepEqual(preview.blockers, [])
      assert.ok(preview.changes.some(change => change.after === expectedApi))
      const { project: migrated } = await complete(await rpc('project', { operation: 'fabric_migration_apply', projectId, target, revision: preview.revision, confirmed: true }))
      const after = await rpc('query', { operation: 'server_plugin', projectId: migrated.id })
      assert.equal(after.target.apiVersion, expectedApi)
      assert.equal(after.target.javaVersion, 21)
      assert.equal(after.descriptor.apiVersion, target)
      if (loader === 'folia') assert.equal(after.descriptor.foliaSupported, true)
      assert.deepEqual(await rpc('query', { operation: 'server_plugin', projectId }), before)
    }
    pass('Paper, Spigot and Folia create and migrate using exact API, Java and plugin.yml without changing the source')
    for (const [minecraftVersion, dataFormat, resourceFormat, directory] of [
      ['1.20.4', 26, 22, 'recipes'],
      ['1.21.4', 61, 46, 'recipe'],
      ['1.21.11', [94, 1], [75, 0], 'recipe']
    ]) {
      const { id: projectId } = await rpc('create', { kind: 'modpack', name: 'Format ' + minecraftVersion, namespace: 'version_formats', minecraftVersion })
      const op = (operation, extra = {}) => rpc('project', { operation, projectId, ...extra })
      const { root: dataRoot } = await op('data_pack_create', { name: 'format_fixture' })
      const entry = await op('data_pack_entry', { root: dataRoot, kind: 'recipe-shapeless', namespace: 'version_formats', entry: 'format_proof' })
      assert.equal(entry.path, 'data/version_formats/' + directory + '/format_proof.json')
      const validation = await complete(await op('data_pack_validate', { root: dataRoot }))
      assert.equal(validation.valid, true, JSON.stringify(validation))
      const dataArtifact = await complete(await op('data_pack_export', { root: dataRoot }))
      const dataBytes = await fs.readFile((await workspace.artifactFile(dataArtifact.id, projectId)).file)
      const data = JSON.parse(await content(dataBytes, 'pack.mcmeta')).pack
      assert.deepEqual(data.pack_format ?? data.min_format, dataFormat)
      if (Array.isArray(dataFormat)) assert.deepEqual(data.max_format, dataFormat)
      assert.ok(await content(dataBytes, entry.path))
      const resourcePack = await op('resource_pack_create', { name: 'format_fixture' })
      const resourceArtifact = await complete(await op('resource_pack_export', { packId: resourcePack.id }))
      const resourceBytes = await fs.readFile((await workspace.artifactFile(resourceArtifact.id, projectId)).file)
      const resource = JSON.parse(await content(resourceBytes, 'pack.mcmeta')).pack
      assert.deepEqual(resource.pack_format ?? resource.min_format, resourceFormat)
      if (Array.isArray(resourceFormat)) assert.deepEqual(resource.max_format, resourceFormat)
    }
    pass('new Java versions generate, validate and export their actual data/resource pack format and recipe paths')
  }
  if(checkJarReferences){
    const archives=await jarReferenceFixtures(packPath)
    const input={operation:'jar_compatibility',path:'reference-consumer.jar',beforePath:'reference-before.jar',afterPath:'reference-after.jar'}
    const referenceCall=(extra={})=>reader('tools/call',{name:'modmind_mobile_query',arguments:{...input,...extra}}).then(response=>response.result)
    assert.ok((await reader('tools/list',{})).result.tools.find(tool=>tool.name==='modmind_mobile_query').inputSchema.properties.operation.enum.includes(input.operation))
    const readReferences=async(extra={})=>{
      const result=await referenceCall(extra)
      assert.ok(!result.isError,JSON.stringify(result))
      return JSON.parse(result.content[0].text)
    }
    const references=await readReferences()
    assert.equal(references.runtime,'not_evaluated')
    assert.equal(references.before.declaredVersion.value,'1.0')
    assert.equal(references.after.declaredVersion.value,'2.0')
    assert.equal(references.source.sha256,hash(archives[input.path]))
    assert.deepEqual(references.findings.map(({symbol,sourceClass,status})=>[symbol,sourceClass,status]).sort(),[
      ['api.Changed','proof/Consumer.class','changed'],['api.Moved','proof/Consumer.class','versioned'],['api.Removed','proof/Consumer.class','missing']
    ])
    assert.equal(references.nextOffset,24)
    assert.equal((await readReferences({offset:24,revision:references.revision})).coverage.scanned,2)
    assert.equal((await readReferences({query:'removed'})).totalFindings,1)
    assert.equal((await referenceCall({offset:24})).isError,true)
    assert.equal((await referenceCall({afterPath:'../other.jar'})).isError,true)
    assert.equal((await referenceCall({projectId:project.id})).isError,true)
    await fs.writeFile(path.join(packPath,input.afterPath),archives[input.beforePath])
    assert.equal((await referenceCall({offset:24,revision:references.revision})).isError,true)
    await fs.writeFile(path.join(packPath,input.afterPath),archives[input.afterPath])
    pass('actual MCP reads real javac class references, separates absent, changed and versioned class entries, and protects paging and project scope')
  }
  if(process.argv.includes('--mods-refresh-ui')){
    await checkModsRefreshUi(pack.id)
    pass('320px ModMind verifies reconciliation, lock, config, script and world preview, cancellation, import and export')
  }
  await rpc('project',{operation:'rename',projectId:project.id,name:'重命名成功'});assert.equal((await workspace.project(project.id)).name,'重命名成功');pass('project rename updates the durable project descriptor')
  await fs.writeFile(path.join(info.path,'bad.json'),'broken');await rpc('project',{operation:'import_start',ticket:'f'.repeat(36)},token,200).then(complete).then(()=>assert.fail('missing import must fail'),()=>{});assert.equal((await workspace.project(project.id)).name,'重命名成功');pass('failed staged imports leave existing projects untouched')
  await fs.writeFile('test-results/projects-verification.json',JSON.stringify({checked:checks,verifiedAt:new Date().toISOString()},null,2));console.log(JSON.stringify({passed:checks.length}))
}finally{for(const child of controllers){child.stdin.end();child.kill()}await new Promise(r=>server.close(r))}
