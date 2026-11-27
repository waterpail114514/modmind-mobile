import assert from 'node:assert/strict'
import {spawn, spawnSync} from 'node:child_process'
import {createHash, randomUUID} from 'node:crypto'
import fs from 'node:fs/promises'
import http from 'node:http'
import {createRequire} from 'node:module'
import os from 'node:os'
import path from 'node:path'
import {createInterface} from 'node:readline'
import {Readable} from 'node:stream'
import {buffer} from 'node:stream/consumers'
import {setTimeout as wait} from 'node:timers/promises'
import {fileURLToPath, pathToFileURL} from 'node:url'
import {fromBuffer} from 'yauzl'

const require = createRequire(import.meta.url)
const {build} = require('esbuild')
const {ZipFile} = require('yazl')
const repo = fileURLToPath(new URL('../..', import.meta.url))
const hashes = data => Object.fromEntries(['sha1', 'sha512'].map(algorithm => [algorithm, createHash(algorithm).update(data).digest('hex')]))
const payloads = {shared:Buffer.from('shared config'),client:Buffer.from('client config'),server:Buffer.from('server config'),override:Buffer.from('remote override')}
const record = (name, env) => ({path:`config/${name}.txt`,env,hashes:hashes(payloads[name]),fileSize:payloads[name].length,downloads:[`https://cdn.modrinth.com/${name}`]})
const index = {
  formatVersion:1, game:'minecraft', versionId:'test', name:'Modrinth import fixture', dependencies:{minecraft:'1.21.1','fabric-loader':'0.19.3'},
  files:[record('shared'),record('client',{client:'required',server:'unsupported'}),record('server',{client:'unsupported',server:'optional'}),record('override',{client:'required',server:'unsupported'})]
}
const fabricApi = {
  path:'mods/fabric-api-0.116.17+1.21.1.jar', fileSize:2452735,
  hashes:{sha1:'810b2b0195371a012906241d8b85a32a1d6de53c',sha512:'98c478217da19181f0e4df3ea6c2da6bdbda271c7544a4aea048513a49b444f1ff5b71dc0df6303017c48e8ff69b7bb6af6179bdf0d0e09ab3c1ee08411857a8'},
  downloads:['https://cdn.modrinth.com/data/P7dR8mSH/versions/Mys3P7lK/fabric-api-0.116.17%2B1.21.1.jar']
}
const archive = async (files, layers = {}, name = index.name) => {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify({...index,files,name})), 'modrinth.index.json')
  zip.addBuffer(Buffer.from('common override wins'), 'overrides/config/override.txt')
  for (const [file, value] of Object.entries(layers)) zip.addBuffer(Buffer.from(value),file)
  zip.end()
  return buffer(zip.outputStream)
}
const readIndex = async files => Readable.from(await archive(files))
const curseForgeArchive = async (manifest, layers = {}) => {
  const zip = new ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify(manifest)), 'manifest.json')
  for (const [file,value] of Object.entries(layers)) zip.addBuffer(Buffer.from(value),file)
  zip.end()
  return buffer(zip.outputStream)
}
const fixtureJar = async (id,environment='*',depends={},extra={}) => {
  const zip=new ZipFile()
  zip.addBuffer(Buffer.from(JSON.stringify({schemaVersion:1,id,version:'1.0.0',environment,depends,...extra})),'fabric.mod.json')
  zip.addBuffer(Buffer.alloc(2048),'fixture.bin',{compress:false})
  zip.end()
  return buffer(zip.outputStream)
}
const localJars = async () => ({
  'overrides/mods/modmind-common-fixture.jar':await fixtureJar('fixture_common'),
  'client-overrides/mods/modmind-client-fixture.jar':await fixtureJar('fixture_client','client',{minecraft:['>=1.21.2 <1.22','1.20.4'],fabricloader:'^0.18'}),
  'client-overrides/mods/modmind-duplicate-fixture.jar':await fixtureJar('fixture_common','client'),
  'server-overrides/mods/modmind-server-fixture.jar':await fixtureJar('fixture_server','server',{},{breaks:{fixture_common:'1.0.0'}}),
  'server-overrides/mods/modmind-wrong-side-fixture.jar':await fixtureJar('fixture_wrong','client')
})
const zipContents = bytes => new Promise((resolve,reject)=>{
  fromBuffer(bytes,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(error)
    const files = new Map()
    zip.on('error',reject);zip.on('end',()=>resolve(files))
    zip.on('entry',entry=>zip.openReadStream(entry,(error,stream)=>{
      if(error){zip.close();reject(error);return}
      void buffer(stream).then(value=>{files.set(entry.fileName,value);zip.readEntry()},reject)
    }))
    zip.readEntry()
  })
})
const serve = (data, statusCode = 200, headers = {}) => ({ok:statusCode < 400,statusCode,body:Readable.from([data]),headers:{get:name=>headers[name]??null}})
const open = async (moduleFile, root) => {
  const {MobileWorkspace,MobileProjectFiles,httpTransport} = await import(pathToFileURL(moduleFile).href)
  const workspace = new MobileWorkspace({root,runtime:root,gradleHome:path.join(root,'gradle')})
  await workspace.initialize()
  const files = new MobileProjectFiles(workspace, undefined)
  await files.initialize()
  return {workspace,files,httpTransport}
}
const signal = new AbortController().signal
const progress = () => {}
const [,script,mode,workerModule,workerRoot,workerTicket] = process.argv

if (mode === '--phone-fixtures') {
  if (!workerModule) throw Error('Expected an output folder after --phone-fixtures')
  const output = path.resolve(workerModule)
  await fs.mkdir(output,{recursive:true})
  const layers = {'client-overrides/config/client-fixture.txt':'client only','server-overrides/config/server-fixture.txt':'server only'}
  await fs.writeFile(path.join(output,'modmind-online-valid.mrpack'),await archive([fabricApi],layers,'ModMind 在线导入验收'),{flag:'wx'})
  await fs.writeFile(path.join(output,'modmind-online-bad-sha.mrpack'),await archive([{...fabricApi,hashes:{...fabricApi.hashes,sha1:'0'.repeat(40)}}],layers,'ModMind 校验失败验收'),{flag:'wx'})
  const local = {...layers,...await localJars()}
  await fs.writeFile(path.join(output,'modmind-local-sides.mrpack'),await archive([],local,'ModMind 本地整合包验收'),{flag:'wx'})
  console.log(output)
  process.exit(0)
}

if (mode === 'crash-worker') {
  const {files,httpTransport} = await open(workerModule, workerRoot)
  httpTransport.request = async (source, options) => {
    const url = new URL(source)
    await options.validateUrl(url, url)
    if (url.pathname === '/shared') return serve(payloads.shared)
    const half = payloads.client.subarray(0, 4)
    const cache = path.join(workerRoot,'transfers',workerTicket,'downloads')
    const body = Readable.from((async function* () {
      yield half
      for (;;) {
        const partial = (await fs.readdir(cache)).find(name=>name.includes('.partial-')&&!name.endsWith('.json'))
        if (partial && (await fs.stat(path.join(cache,partial))).size === half.length) process.exit(39)
        await wait(10)
      }
    })())
    return {...serve(payloads.client),body,headers:{get:name=>({'content-length':String(payloads.client.length),etag:'"client-v1"'})[name]??null}}
  }
  await files.commit(workerTicket, undefined, signal, progress, true)
  throw Error('Expected process interruption')
}

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'modmind-mrpack-'))
try {
  const moduleFile = path.join(root, 'backend.mjs')
  await build({
    absWorkingDir:repo,
    stdin:{resolveDir:repo,contents:`export { MobileWorkspace } from './android-mobile/backend/workspace.ts'; export { MobileProjectFiles } from './android-mobile/backend/projectFiles.ts'; export { startMobileServer } from './android-mobile/backend/server.ts'; export { httpTransport } from './src/main/networkRequest.ts'`},
    outfile:moduleFile,bundle:true,platform:'node',format:'esm',target:'node22',external:['electron','sharp','7zip-bin','ffmpeg-static'],
    banner:{js:"import {createRequire as __createRequire} from 'node:module';const require=__createRequire(import.meta.url);"}
  })
  const {workspace,files,httpTransport} = await open(moduleFile, root)
  const realRequest = httpTransport.request
  const requested = []
  let failing
  httpTransport.request = async (source, options) => {
    const url = new URL(source)
    await options.validateUrl(url,url)
    const name = url.pathname.slice(1)
    requested.push(name)
    if (failing === 'cancel') throw Error('unexpected request after cancellation')
    if (failing === 'redirect') await options.validateUrl(new URL('https://example.invalid/payload'), url)
    if (failing === 'corrupt') return serve(Buffer.alloc(payloads[name].length, 42))
    if (failing === 'dns') throw Error('getaddrinfo ENOTFOUND private-proxy-name')
    if (failing === 'tls') throw Error('unable to verify the first certificate at private-proxy-name')
    if (failing === 'proxy') throw Error('Proxy response (407) !== 200 when HTTP Tunneling private-proxy-name')
    if (failing === 'http') return serve(Buffer.from('private-proxy-name'), 404)
    if (name === 'client' && options.headers.Range) {
      assert.equal(options.headers.Range, 'bytes=4-')
      assert.equal(options.headers['If-Range'], '"client-v1"')
      if (failing === 'ignore-range') {
        requested.push('range-ignored')
        return serve(payloads.client,200,{'content-length':String(payloads.client.length),etag:'"client-v2"'})
      }
      return serve(payloads.client.subarray(4),206,{'content-range':`bytes 4-${payloads.client.length-1}/${payloads.client.length}`,'content-length':String(payloads.client.length-4),etag:'"client-v1"'})
    }
    return serve(payloads[name])
  }

  const offline = await files.receive(await readIndex(index.files),'offline.mrpack')
  assert.deepEqual(offline.remote,{files:3,bytes:payloads.shared.length+payloads.client.length+payloads.server.length})
  const offlineResult = await files.commit(offline.id,undefined,signal,progress)
  assert.equal(offlineResult.unresolvedDependencies,index.files.length)
  assert.deepEqual(requested,[])
  console.log('PASS preview estimates verified side downloads and default import stays offline')

  const ticket = await files.receive(await readIndex(index.files),'restart.mrpack')
  const worker = spawnSync(process.execPath,[script,'crash-worker',moduleFile,root,ticket.id],{timeout:15_000,encoding:'utf8'})
  assert.equal(worker.status,39,worker.stderr || String(worker.error ?? ''))
  assert.equal((await workspace.list()).projects.length,1)
  const downloadCache = path.join(root,'transfers',ticket.id,'downloads')
  assert.deepEqual(await fs.readFile(path.join(downloadCache,hashes(payloads.shared).sha512)),payloads.shared)
  // Age the crashed worker's lease to exercise recovery without a 30 second sleep.
  for (const entry of await fs.readdir(downloadCache)) if (entry.endsWith('.lock')) await fs.utimes(path.join(downloadCache,entry),new Date(0),new Date(0))
  const [imported,duplicate] = await Promise.all([files.commit(ticket.id,'Resumed pack',signal,progress,true),files.commit(ticket.id,'Resumed pack',signal,progress,true)])
  assert.equal(imported.project.id,ticket.id)
  assert.equal(imported.unresolvedDependencies,0)
  assert.equal(duplicate.project.id,ticket.id)
  assert.equal(duplicate.alreadyImported,true)
  assert.deepEqual(requested,['client','server'])
  assert.equal((await workspace.list()).projects.length,2)
  const project = await workspace.project(imported.project.id)
  for (const [name, layer] of [['shared','overrides'],['client','client-overrides'],['server','server-overrides']]) {
    assert.deepEqual(await fs.readFile(path.join(project.path,layer,'config',name+'.txt')),payloads[name])
  }
  assert.equal(await fs.readFile(path.join(project.path,'overrides/config/override.txt'),'utf8'),'common override wins')
  assert.equal(await fs.stat(path.join(root,'transfers',ticket.id)).catch(()=>null),null)
  console.log('PASS process restart keeps verified bytes, resumes Range, applies overrides, and publishes one project for concurrent retries')

  const dangerous = await files.receive(await readIndex([{...record('shared'),downloads:['https://cdn.modrinth.com@127.0.0.1/file']}]),'unsafe.mrpack')
  assert.match(dangerous.remote.error,/不受信任/)
  await assert.rejects(files.commit(dangerous.id,undefined,signal,progress,true),/不受信任/)
  await files.discard(dangerous.id)
  const failures = {
    redirect:'下载地址或重定向超出允许范围', corrupt:'文件哈希与整合包清单不符',
    dns:'域名解析失败', tls:'TLS 握手或证书校验失败', proxy:'代理拒绝连接（HTTP 407）', http:'下载源返回 HTTP 404'
  }
  for (failing of Object.keys(failures)) {
    const invalid = await files.receive(await readIndex([record('shared')]),failing+'.mrpack')
    await assert.rejects(files.commit(invalid.id,undefined,signal,progress,true),error=>{
      assert.match(error.message,/无法获取整合包文件/)
      assert.ok(error.message.includes(failures[failing]),error.message)
      assert.doesNotMatch(error.message,/private-proxy-name|https:\/\//)
      return true
    })
    assert.equal(await fs.stat(path.join(root,'transfers',invalid.id,'content')).catch(()=>null),null)
    await files.discard(invalid.id)
  }
  assert.equal((await workspace.list()).projects.length,2)
  console.log('PASS unsafe downloads cannot publish a project and report sanitized redirect, hash, DNS, TLS, proxy and HTTP failures')

  const cancelled = await files.receive(await readIndex(index.files),'cancel.mrpack')
  const abort = new AbortController()
  failing = undefined
  await assert.rejects(files.commit(cancelled.id,undefined,abort.signal,phase=>{
    if (phase === '正在校验整合包文件 2 / 3') { failing = 'cancel'; abort.abort(Error('用户已取消')) }
  },true),/用户已取消/)
  const cancelledDir = path.join(root,'transfers',cancelled.id)
  assert.deepEqual((await fs.readdir(cancelledDir)).sort(),['source.zip','transfer.json'])
  assert.equal((await workspace.list()).projects.length,2)
  failing = undefined
  console.log('PASS explicit cancellation clears import-owned stage and downloads, preserving the picked ZIP')

  await assert.rejects(workspace.exportPack(offlineResult.project.id),/必需文件未完成/)
  assert.equal((await workspace.packExports(offlineResult.project.id)).version,'0.1.0')
  const release = {version:'1.4.2',summary:'First bundled release',requestId:randomUUID()}
  const [bundled, retried] = await Promise.all([workspace.exportPack(imported.project.id,release),workspace.exportPack(imported.project.id,release)])
  assert.deepEqual(retried,bundled)
  assert.equal(bundled.release.version,release.version)
  assert.equal((await workspace.packExports(imported.project.id)).version,'1.4.3')
  const exported = await workspace.artifactFile(bundled.id,imported.project.id)
  const exportedBytes = await fs.readFile(exported.file)
  assert.equal(createHash('sha256').update(exportedBytes).digest('hex'),bundled.sha256)
  const roundTrip = await files.receive(Readable.from(exportedBytes),bundled.name)
  const roundTripResult = await files.commit(roundTrip.id,undefined,signal,progress)
  const roundTripProject = await workspace.project(roundTripResult.project.id)
  assert.equal(roundTripResult.unresolvedDependencies,0)
  for (const [name, layer] of [['shared','overrides'],['client','client-overrides'],['server','server-overrides']]) {
    assert.deepEqual(await fs.readFile(path.join(roundTripProject.path,layer,'config',name+'.txt')),payloads[name])
  }
  const exportedIndex = JSON.parse(await fs.readFile(path.join(roundTripProject.path,'modrinth.index.json'),'utf8'))
  assert.equal(exportedIndex.versionId,release.version)
  assert.equal(exportedIndex.summary,release.summary)
  console.log('PASS incomplete imports cannot export, and the completed bundled export round-trips all sides')

  const pendingReceipt = path.join(project.path,'exports','.mobile-pack-exports.json.pending')
  await fs.mkdir(pendingReceipt)
  const beforeFailure = (await fs.readdir(workspace.artifactsRoot)).sort()
  await assert.rejects(workspace.exportPack(project.id,{version:'1.4.3',summary:'Second bundled release'}))
  assert.deepEqual((await fs.readdir(workspace.artifactsRoot)).sort(),beforeFailure)
  assert.equal((await workspace.packExports(project.id)).version,'1.4.3')
  await fs.rmdir(pendingReceipt)
  const second = await workspace.exportPack(project.id,{version:'1.4.3',summary:'Second bundled release'})
  assert.notEqual(second.id,bundled.id)
  assert.notEqual(second.sha256,bundled.sha256)
  await assert.rejects(workspace.exportPack(project.id,{version:'1.4.2'}),/已生成/)
  const restarted = await open(moduleFile,root)
  const persisted = await restarted.workspace.packExports(project.id)
  assert.equal(persisted.version,'1.4.4')
  assert.deepEqual(persisted.artifacts.map(artifact=>artifact.id),[second.id,bundled.id])
  assert.deepEqual(await fs.readFile(exported.file),exportedBytes)
  console.log('PASS release metadata is bound to archive bytes, failed publication leaves version unchanged, and retry retains old and new artifacts')

  const probe = http.createServer()
  await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve))
  const {port} = probe.address()
  await new Promise(resolve=>probe.close(resolve))
  await fs.writeFile(path.join(root,'desktop-ai.json'),'{}')
  const {startMobileServer} = await import(pathToFileURL(moduleFile).href)
  const token = 'd'.repeat(64)
  const {server} = await startMobileServer({root,runtime:root,gradleHome:path.join(root,'gradle'),token,port})
  try {
    const call = async (endpoint, body, credential, status=200) => {
      const response = await fetch(`http://127.0.0.1:${port}/${endpoint}`,{
        method:'POST',headers:{'x-modmind-token':credential,'content-type':'application/json'},body:JSON.stringify(body)
      })
      const data = await response.json()
      assert.equal(response.status,status,JSON.stringify(data))
      return data
    }
    const session = async (readOnly,projectId=project.id) => {
      const config = await call('rpc',{action:'session',input:{projectId,readOnly}},token)
      return JSON.parse(await fs.readFile(config.configFile,'utf8')).token
    }
    const writable = await session(false), readonly = await session(true)
    const available = await call('tool',{action:'feature_plugin_availability'},writable)
    assert.ok(available.tools.find(tool=>tool.name==='modmind_mobile_query').inputSchema.properties.operation.enum.includes('pack_exports'))
    const tool = (name,input,credential,status) => call('tool',{action:'feature_tool_call',input:{tool:'modmind_mobile_'+name,input}},credential,status)
    assert.equal((await tool('query',{operation:'pack_exports'},readonly)).version,'1.4.4')
    await tool('query',{operation:'pack_exports',projectId:offlineResult.project.id},writable,403)
    await tool('write',{operation:'export'},readonly,403)
    await tool('write',{operation:'export',version:'../../escape'},writable,400)
    const fromTool = await tool('write',{operation:'export',version:'1.4.4',summary:'MCP release'},writable)
    assert.equal(fromTool.projectId,project.id)
    assert.equal(fromTool.release.summary,'MCP release')
    assert.equal((await tool('query',{operation:'pack_exports'},readonly)).version,'1.4.5')
    console.log('PASS actual mobile tool transport discovers versioned export, validates input, and enforces project and read-only scopes')
    await tool('write',{operation:'export',mode:'untrusted'},writable,400)
    const linked = await tool('write',{operation:'export',version:'1.4.5',mode:'download'},writable)
    assert.equal(linked.release.report.linked,3)
    assert.equal(linked.release.report.embedded,1)
    const entries = await zipContents(await fs.readFile((await workspace.artifactFile(linked.id,project.id)).file))
    const linkedIndex = JSON.parse(entries.get('modrinth.index.json'))
    assert.equal(entries.has('overrides/config/shared.txt'),false)
    assert.equal(entries.has('client-overrides/config/client.txt'),false)
    assert.equal(entries.has('server-overrides/config/server.txt'),false)
    assert.deepEqual(linkedIndex.files.map(file=>[file.path,file.env]),[
      ['config/shared.txt',{client:'required',server:'required'}],['config/client.txt',{client:'required',server:'unsupported'}],['config/server.txt',{client:'unsupported',server:'optional'}]
    ])
    const linkedTicket=await files.receive(Readable.from(await fs.readFile((await workspace.artifactFile(linked.id,project.id)).file)),linked.name)
    const linkedProject=await files.commit(linkedTicket.id,undefined,signal,progress,true)
    assert.equal(linkedProject.unresolvedDependencies,0)
    const linkedRoot=(await workspace.project(linkedProject.project.id)).path
    assert.deepEqual(await fs.readFile(path.join(linkedRoot,'server-overrides/config/server.txt')),payloads.server)
    await fs.writeFile(path.join(project.path,'client-overrides/config/client.txt'),'authored edit')
    await fs.unlink(path.join(project.path,'server-overrides/config/server.txt'))
    const fallback=await tool('write',{operation:'export',mode:'download'},writable)
    assert.equal(fallback.release.report.linked,1)
    assert.deepEqual(fallback.release.report.missingFiles,['server-overrides/config/server.txt'])
    assert.ok(fallback.release.report.embeddedFiles.includes('client-overrides/config/client.txt'))
    console.log('PASS bundled and link packs round-trip and link mode keeps edited bytes and reports missing source paths')
    const local = await files.receive(Readable.from(await archive([],await localJars())),'local-sides.mrpack')
    const installedLocal = await files.commit(local.id,undefined,signal,progress)
    assert.equal(installedLocal.unresolvedDependencies,0)
    const localProject = await workspace.project(installedLocal.project.id)
    assert.equal(localProject.loaderVersion,'0.19.3')
    const localSession=await session(true,localProject.id)
    const compatibility=await tool('project',{operation:'check'},localSession)
    let result
    for(let attempt=0;attempt<50;attempt++){
      result=await tool('job',{operation:'status',jobId:compatibility.id},localSession)
      if(result.status!=='running')break
      await wait(25)
    }
    assert.equal(result.status,'completed',result.error)
    const checks=result.result.checks
    assert.ok(checks.some(check=>check.id==='duplicate:client:fixture_common'&&check.status==='failed'))
    assert.ok(!checks.some(check=>check.id==='duplicate:server:fixture_common'))
    assert.ok(checks.some(check=>check.id==='depends:client:client-overrides/mods/modmind-client-fixture.jar:minecraft'&&check.status==='failed'))
    assert.ok(!checks.some(check=>check.id.endsWith(':fabricloader')))
    assert.ok(checks.some(check=>check.id==='breaks:server:server-overrides/mods/modmind-server-fixture.jar:fixture_common'&&check.status==='failed'))
    assert.ok(checks.some(check=>check.id==='side:server-overrides/mods/modmind-wrong-side-fixture.jar'&&check.status==='failed'))
    assert.equal(result.result.gameVerified,false)
    console.log('PASS local pack import and actual MCP static checks validate loader version, side-specific duplicate IDs, Fabric ranges and dependency conflicts')

    const config = await call('rpc',{action:'session',input:{projectId:project.id,readOnly:true}},token)
    const client = spawn(process.execPath,[path.join(repo,'modmind-mcp-open-source/src/mcp-server.mjs')],{
      env:{...process.env,MODMIND_BRIDGE_CONFIG:config.configFile},stdio:['pipe','pipe','ignore']
    })
    const reader = createInterface({input:client.stdout})
    const lines = reader[Symbol.asyncIterator]()
    let requestId = 0
    const mcpRequest = async (method,params) => {
      const id = ++requestId
      client.stdin.write(JSON.stringify({jsonrpc:'2.0',id,method,params})+'\n')
      const line = await Promise.race([lines.next(),wait(5000,undefined,{ref:false}).then(()=>{throw Error(`MCP timeout: ${method}`)})])
      assert.equal(line.done,false)
      const response = JSON.parse(line.value)
      assert.equal(response.id,id)
      assert.ok(!response.error,JSON.stringify(response.error))
      return response.result
    }
    try {
      await mcpRequest('initialize',{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'modmind-mrpack-acceptance',version:'1'}})
      const listing = await mcpRequest('tools/list',{})
      assert.ok(listing.tools.some(tool=>tool.name==='modmind_mobile_query' && tool.inputSchema.properties.operation.enum.includes('pack_exports')))
      const response = await mcpRequest('tools/call',{name:'modmind_mobile_query',arguments:{operation:'pack_exports'}})
      assert.ok(!response.isError,JSON.stringify(response))
      const history = JSON.parse(response.content.find(content=>content.type==='text').text)
      assert.equal(history.mode,'download')
      assert.equal(history.artifacts[0].sha256,fallback.sha256)
      console.log('PASS the shipped stdio MCP server discovers pack export and reads actual archive history')
    } finally {
      reader.close()
      client.stdin.end()
      client.kill()
    }
  } finally {
    server.closeAllConnections()
    await new Promise(resolve=>server.close(resolve))
  }

  const noRange = await files.receive(await readIndex(index.files),'no-range.mrpack')
  const interrupted=spawnSync(process.execPath,[script,'crash-worker',moduleFile,root,noRange.id],{timeout:15_000,encoding:'utf8'})
  assert.equal(interrupted.status,39,interrupted.stderr || String(interrupted.error ?? ''))
  const noRangeCache=path.join(root,'transfers',noRange.id,'downloads')
  for (const entry of await fs.readdir(noRangeCache)) if (entry.endsWith('.lock')) await fs.utimes(path.join(noRangeCache,entry),new Date(0),new Date(0))
  const requestsBeforeResume=requested.length
  failing='ignore-range'
  const resumed=await files.commit(noRange.id,undefined,signal,progress,true)
  failing=undefined
  assert.deepEqual(requested.slice(requestsBeforeResume),['client','range-ignored','server'])
  assert.equal(resumed.unresolvedDependencies,0)
  assert.deepEqual(await fs.readFile(path.join(workspace.projectsRoot,resumed.project.id,'client-overrides/config/client.txt')),payloads.client)
  assert.equal(await fs.stat(noRangeCache).catch(()=>null),null)
  console.log('PASS a source returning HTTP 200 to a Range retry is rewritten from byte zero and the partial cache is reclaimed')

  const curseManifest={manifestType:'minecraftModpack',manifestVersion:1,name:'Local CurseForge',
    minecraft:{version:'1.21.1',modLoaders:[{id:'forge-52.0.0',primary:false},{id:'fabric-0.19.3',primary:true}]},
    overrides:'pack-files',files:[{projectID:100,fileID:200,required:true},{projectID:101,fileID:201,required:false}]}
  const cfLayer={'pack-files/config/mod.txt':'local override','pack-files/mods/200.jar':await fixtureJar('curse_local')}
  const curse = await files.receive(Readable.from(await curseForgeArchive(curseManifest,cfLayer)),'curseforge.zip')
  assert.deepEqual([curse.kind,curse.name,curse.loader,curse.loaderVersion,curse.minecraftVersion],['modpack','Local CurseForge','fabric','0.19.3','1.21.1'])
  assert.ok(curse.warnings.some(warning=>warning.includes('1 个必需')))
  await assert.rejects(files.commit(curse.id,undefined,signal,progress,true),/CurseForge 精确文件服务未就绪/)
  const requestsBeforeCurseForge=requested.length
  const curseResult=await files.commit(curse.id,undefined,signal,progress)
  assert.equal(curseResult.unresolvedDependencies,1)
  assert.equal(requested.length,requestsBeforeCurseForge)
  const curseProject=await workspace.project(curseResult.project.id)
  assert.equal(await fs.readFile(path.join(curseProject.path,'overrides/config/mod.txt'),'utf8'),'local override')
  assert.deepEqual(await fs.readFile(path.join(curseProject.path,'mods/200.jar')),cfLayer['pack-files/mods/200.jar'])
  assert.equal((await workspace.pack(curseProject.id)).source.format,'curseforge')
  const curseState=JSON.parse(await fs.readFile(path.join(curseProject.path,'.modmind/import/curseforge.json'),'utf8'))
  assert.deepEqual(curseState.files,curseManifest.files.map(reference=>({...reference,status:'pending'})))
  await assert.rejects(workspace.exportPack(curseProject.id),/1 个必需文件未完成/)
  await assert.rejects(files.receive(Readable.from(await curseForgeArchive({...curseManifest,overrides:'../mods'})),'unsafe-cf.zip'),/覆盖目录无效/)
  await assert.rejects(files.receive(Readable.from(await curseForgeArchive({...curseManifest,files:[{projectID:100,fileID:0}]})),'bad-cf.zip'),/文件 ID 无效/)
  const collision=await files.receive(Readable.from(await curseForgeArchive(curseManifest,{...cfLayer,'overrides/config/conflict.txt':'collision'})),'duplicate-cf.zip')
  await assert.rejects(files.commit(collision.id,undefined,signal,progress),/覆盖目录与归档内容冲突/)
  assert.equal(await fs.stat(path.join(workspace.projectsRoot,collision.id)).catch(()=>null),null)
  await files.discard(collision.id)
  console.log('PASS CurseForge local overrides and loader metadata import atomically, while exact platform references remain pending')

  if (process.argv.includes('--live')) {
    httpTransport.request = realRequest
    const live = await files.receive(await readIndex([fabricApi]),'fabric-api.mrpack')
    const result = await files.commit(live.id,undefined,signal,progress,true)
    assert.equal(result.unresolvedDependencies,0)
    const installed = await fs.readFile(path.join(workspace.projectsRoot,result.project.id,fabricApi.path))
    assert.deepEqual(hashes(installed),fabricApi.hashes)
    assert.equal((await workspace.pack(result.project.id)).mods.length,1)
    console.log('PASS downloaded and registered a real Fabric API JAR from Modrinth CDN')
  }
} finally {
  const temp = path.resolve(os.tmpdir()) + path.sep
  if (!path.resolve(root).startsWith(temp+'modmind-mrpack-')) throw Error('Unsafe test cleanup path')
  await fs.rm(root,{recursive:true,force:true})
}
