// Isolated OPPO fixture. --extended also exercises KubeJS, world ZIPs and player settings.
import assert from 'node:assert/strict'
import {createHash,randomBytes} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {gzipSync} from 'node:zlib'
import yauzl from 'yauzl'
import yazl from 'yazl'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
const device=(...args)=>execFileSync(adb,['-d',...args],{timeout:15_000,encoding:'utf8'})
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
const extended=process.argv.includes('--extended')
const output=path.resolve(import.meta.dirname,'../test-results/pack-maintenance-phone',String(Date.now()))
const apk=device('shell','pm','path','dev.modmind').trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(apk)
const apkSha256=device('shell','sha256sum',apk).trim().split(/\s+/)[0]
await fs.mkdir(output,{recursive:true})

async function archive(files){
  const zip=new yazl.ZipFile()
  const chunks=[]
  const finished=new Promise((resolve,reject)=>{
    zip.outputStream.on('data',chunk=>chunks.push(chunk))
    zip.outputStream.once('end',resolve)
    zip.outputStream.once('error',reject)
  })
  for(const [name,bytes] of Object.entries(files))zip.addBuffer(bytes,name)
  zip.end()
  await finished
  return Buffer.concat(chunks)
}
const jar=version=>archive({'fabric.mod.json':Buffer.from(JSON.stringify({schemaVersion:1,id:'refresh_fixture',version})),
  'padding.bin':randomBytes(2048)})

function archiveEntries(bytes){
  return new Promise((resolve,reject)=>yauzl.fromBuffer(bytes,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(error)
    const entries={}
    zip.on('error',reject)
    zip.on('end',()=>resolve(entries))
    zip.on('entry',entry=>zip.openReadStream(entry,(error,stream)=>{
      if(error){zip.close();reject(error);return}
      const chunks=[]
      stream.on('data',chunk=>chunks.push(chunk))
      stream.on('error',error=>{zip.close();reject(error)})
      stream.on('end',()=>{entries[entry.fileName]=Buffer.concat(chunks);zip.readEntry()})
    }))
    zip.readEntry()
  }))
}

const checks=[]
const projects=async()=>(await rpc('query',{operation:'projects'})).projects.map(project=>project.id).sort()
const priorProjects=await projects()
const errors=[]
let fixture,attached,prior,failure,cleanupError,worldDownload,worldArtifact
const evidence={}
try {
  fixture=await rpc('create',{name:'真机整合包维护验证',namespace:'pack_maintenance_'+Date.now(),kind:'modpack'})
  const projectId=fixture.id
  const project=await rpc('query',{operation:'project',projectId})
  const root=project.path
  assert.match(projectId,/^[a-f0-9-]{36}$/)
  assert.match(root,/^\/data\/(?:user\/\d+|data)\/dev\.modmind\/files\/[A-Za-z0-9_./-]+$/)
  assert.ok(root.endsWith('/projects/'+projectId)&&!root.split('/').includes('..'))
  const shell=command=>device('shell',`run-as dev.modmind sh -c '${command}'`)
  const put=(relative,bytes)=>{
    assert.match(relative,/^[A-Za-z0-9_./-]+$/)
    assert.ok(!relative.split('/').includes('..')&&!relative.startsWith('/'))
    shell(`printf %s ${bytes.toString('base64')} | base64 -d > ${root}/${relative}`)
  }
  const oldJar=await jar('1.0')
  const nextJar=await jar('2.0')
  put('mods/old.jar',oldJar)
  put('mods/update.jar',oldJar)
  const started=await rpc('project',{operation:'modpack_mods_refresh',projectId,confirmed:true})
  let done
  for(let attempt=0;attempt<60;attempt++){
    const job=await rpc('job',{operation:'status',jobId:started.id})
    if(job.status!=='running'){done=job;break}
    await new Promise(resolve=>setTimeout(resolve,200))
  }
  assert.equal(done?.status,'completed',done?.error)
  shell(`rm ${root}/mods/old.jar`)
  put('mods/update.jar',nextJar)
  put('mods/duplicate.jar',nextJar)
  const lockRecord=(provider,bytes)=>({provider,projectId:provider+'-fixture',versionId:'fixed',versionName:'Fixed',fileName:'update.jar',
    sha256:hash(bytes),size:bytes.length,side:'both',sources:[],installedAt:'2026-11-09T00:00:00Z'})
  const lockFile='modmind.modpack.lock.json'
  const lock=Buffer.from(JSON.stringify({version:1,minecraftVersion:project.minecraftVersion,loader:project.loader,
    mods:[lockRecord('modrinth',nextJar),lockRecord('curseforge',oldJar)]},null,2)+'\n')
  put(lockFile,lock)
  const configuration='overrides/config/refresh_fixture-server.toml'
  const original='enabled = true\nunknown_flag = "retain"\n'
  await rpc('write',{operation:'save',projectId,path:configuration,content:original,revision:null})

  attached=await phonePage()
  const {page}=attached
  await page.emulateMedia({reducedMotion:'reduce'})
  page.on('pageerror',error=>errors.push(error.message))
  prior=await page.evaluate(()=>Object.fromEntries(['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects'].map(key=>[key,localStorage.getItem(key)])))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  await page.getByRole('textbox',{name:'AI 消息',exact:true}).waitFor({timeout:30_000})
  const button=name=>page.getByRole('button',{name,exact:true})
  await button('添加项目内容').click()
  await button('项目文件').click()
  await page.getByLabel('文件列表操作',{exact:true}).click()
  await button('对账模组').click()
  await button('扫描并更新清单').click()
  await page.getByText('新增 1',{exact:true}).waitFor()
  await page.getByText('缺失 1',{exact:true}).waitFor()
  await page.getByText('已替换 1',{exact:true}).waitFor()
  await page.getByText('重复 1 组',{exact:true}).click()
  await page.getByText(/内容相同.*duplicate.jar/).waitFor()
  assert.equal(shell(`sha256sum ${root}/mods/update.jar`).trim().split(/\s+/)[0],hash(nextJar))
  assert.equal(shell(`sha256sum ${root}/mods/duplicate.jar`).trim().split(/\s+/)[0],hash(nextJar))
  assert.equal(shell(`sha256sum ${root}/${lockFile}`).trim().split(/\s+/)[0],hash(lock))
  await page.screenshot({path:path.join(output,'reconciliation.png')})
  checks.push('MIG-013.10')

  await page.getByText('来源锁',{exact:true}).click()
  await button('核验来源锁').click()
  await page.getByText('预览 · 备份后将 2 条记录合并为 1 条。',{exact:true}).waitFor()
  await button('修复重复记录').click()
  await button('备份并修复').click()
  await page.getByText('来源锁已修复，原记录已备份。',{exact:true}).waitFor()
  assert.deepEqual(JSON.parse(shell(`cat ${root}/${lockFile}`)).mods.map(mod=>mod.provider),['modrinth'])
  await button('撤销上次修复').click()
  await button('撤销修复').click()
  await page.getByText('已恢复修复前的来源锁。',{exact:true}).waitFor()
  assert.equal(shell(`sha256sum ${root}/${lockFile}`).trim().split(/\s+/)[0],hash(lock))
  await page.screenshot({path:path.join(output,'lock-recovered.png')})
  checks.push('MIG-015.02')

  await button('返回文件').click()
  await page.getByLabel('文件列表操作',{exact:true}).click()
  await button('分类浏览').click()
  await page.getByLabel('内容分类',{exact:true}).selectOption('config')
  await page.getByLabel('按文件路径筛选',{exact:true}).fill('refresh_fixture-server.toml')
  await page.getByRole('button').filter({hasText:'可能关联 refresh_fixture'}).click()
  const editor=page.locator('.cm-content')
  await editor.filter({hasText:'unknown_flag'}).waitFor()
  const changed='enabled = false\nunknown_flag = "retain"\n'
  await editor.fill(changed)
  await button('保存').click()
  await page.getByText('已保存',{exact:true}).first().waitFor()
  const read=()=>rpc('query',{operation:'read',projectId,path:configuration})
  assert.equal((await read()).content,changed)
  await page.getByLabel('文件操作',{exact:true}).click()
  await button('恢复上次保存').click()
  await button('恢复文件').click()
  await page.getByText('已恢复文件',{exact:true}).waitFor()
  assert.equal((await read()).content,original)
  await page.screenshot({path:path.join(output,'config-restored.png')})
  checks.push('MIG-018.01','MIG-018.02')

  if(extended){
    const action=(operation,fields={})=>rpc('project',{projectId,operation,...fields})
    const readFile=path=>rpc('query',{operation:'read',projectId,path})
    const seed=(path,content)=>rpc('write',{operation:'save',projectId,path,content,revision:null})
    const deviceHash=relative=>shell(`sha256sum ${root}/${relative}`).trim().split(/\s+/)[0]
    const category=async kind=>{
      await page.getByLabel('文件列表操作',{exact:true}).click()
      await button('分类浏览').click()
      await page.getByLabel('内容分类',{exact:true}).selectOption(kind)
    }
    const row=relative=>page.getByRole('button').filter({hasText:relative})

    const script='overrides/kubejs/server_scripts/syntax-fixture.js'
    const badScript='// fixture\nconst value = ;\n'
    const goodScript='// syntax only\nthrow new Error("not executed")\n'
    const badSource=await seed(script,badScript)
    const checkSyntax=revision=>action('modpack_script_check',{path:script,revision})
    const bad=await checkSyntax(badSource.revision)
    assert.equal(bad.diagnostic.line,2)
    assert.equal(bad.runtime,'not_run')
    await button('返回文件列表').click()
    await category('scripts')
    await row(script).click()
    await button('检查 JavaScript 语法').click()
    await button('定位到第 2 行').click()
    await page.screenshot({path:path.join(output,'kubejs-diagnostic.png')})
    await editor.fill(goodScript)
    assert.equal(await button('检查 JavaScript 语法').isDisabled(),true)
    await button('保存').click()
    await button('检查 JavaScript 语法').click()
    await page.getByText('语法检查通过 · 游戏运行待验证',{exact:true}).waitFor()
    const good=await readFile(script)
    assert.equal(good.content,goodScript)
    const syntax=await checkSyntax(good.revision)
    assert.equal(syntax.syntax,'valid')
    assert.equal(syntax.role,'server_scripts')
    assert.equal(syntax.runtime,'not_run')
    await assert.rejects(checkSyntax(badSource.revision),/CONFLICT|脚本已变化/)
    await page.getByLabel('文件操作',{exact:true}).click()
    await button('恢复上次保存').click()
    await button('恢复文件').click()
    await page.getByText('已恢复文件',{exact:true}).waitFor()
    assert.equal(deviceHash(script),hash(badScript))
    evidence.kubejs={path:script,errorLine:bad.diagnostic.line,savedRevision:good.revision,restoredRevision:badSource.revision,runtime:syntax.runtime}
    checks.push('MIG-018.03/KubeJS')

    const worldName='Fixture world'
    const source='maintenance-world-'+Date.now()+'.zip'
    const folder=source.slice(0,-4),copy='overrides/saves/'+folder
    const level=gzipSync(Buffer.concat([
      Buffer.from([10,0,0,10,0,4]),Buffer.from('Data'),
      Buffer.from([8,0,9]),Buffer.from('LevelName'),Buffer.from([0,13]),Buffer.from(worldName),
      Buffer.from([3,0,11]),Buffer.from('DataVersion'),Buffer.from([0,0,15,115,0,0])
    ]))
    const region=Buffer.alloc(8192)
    const sourceBytes=await archive({'Backup/level.dat':level,'Backup/region/r.0.0.mca':region})
    put(source,sourceBytes)
    const plan=await action('pack_world_preview',{path:source})
    assert.equal(plan.path,copy)
    assert.equal(plan.dataVersion,3955)
    assert.equal(plan.files,2)
    assert.equal(plan.requiredBytes,plan.bytes+128*1024*1024)
    await button('返回文件列表').click()
    await category('worlds')
    await page.getByText('使用项目内的 ZIP',{exact:true}).click()
    await page.getByLabel('世界 ZIP 项目相对路径',{exact:true}).fill(source)
    await button('预览导入').click()
    const preview=page.getByLabel('世界导入预览',{exact:true})
    await preview.getByText(worldName,{exact:true}).waitFor()
    await preview.getByText(/2 个文件.*需要.*可用空间/).waitFor()
    await button('确认导入').click()
    const confirmWorld=page.getByRole('alertdialog',{name:'导入世界副本？'})
    await confirmWorld.getByText(/原 ZIP 会保留/).waitFor()
    await confirmWorld.getByRole('button',{name:'取消',exact:true}).click()
    assert.equal(shell(`test -e ${root}/${copy} && echo present || echo absent`).trim(),'absent')
    assert.equal(deviceHash(source),hash(sourceBytes))
    await button('确认导入').click()
    await confirmWorld.getByRole('button',{name:'导入副本',exact:true}).click()
    const details=page.getByLabel('世界目录检查',{exact:true})
    await details.getByText(worldName,{exact:true}).waitFor()
    assert.equal(deviceHash(copy+'/level.dat'),hash(level))
    assert.equal(deviceHash(copy+'/region/r.0.0.mca'),hash(region))
    assert.equal(deviceHash(source),hash(sourceBytes))
    const inspected=await action('pack_world_inspect',{path:copy})
    assert.equal(inspected.dataVersion,3955)
    await button('准备世界 ZIP').click()
    const artifact=page.locator('[data-artifact-id]').filter({hasText:'世界 ZIP'})
    await artifact.waitFor()
    const id=await artifact.getAttribute('data-artifact-id')
    assert.match(id,/^[a-f0-9-]{36}$/)
    const base='http://127.0.0.1:'+process.env.MODMIND_PHONE_PORT
    const request=async suffix=>{
      const response=await fetch(base+'/artifact/'+id+suffix,{headers:{'x-modmind-token':phoneToken()},signal:AbortSignal.timeout(12_000)})
      assert.equal(response.status,200)
      return response
    }
    const receipt=await (await request('?metadata=1')).json()
    assert.equal(receipt.id,id)
    assert.equal(receipt.projectId,projectId)
    assert.match(receipt.name,/^world-[a-f0-9]{12}\.zip$/)
    worldArtifact={directory:path.posix.join(root,'../../artifacts',id),name:receipt.name}
    const zip=Buffer.from(await (await request('')).arrayBuffer())
    assert.equal(receipt.sha256,hash(zip))
    assert.equal(receipt.size,zip.length)
    assert.deepEqual(await archiveEntries(zip),{[folder+'/level.dat']:level,[folder+'/region/r.0.0.mca']:region})
    const target='/sdcard/Download/ModMind/'+receipt.name
    assert.equal(device('shell',`test -e ${target} && echo present || echo absent`).trim(),'absent')
    worldDownload=target
    await artifact.getByRole('button',{name:'导出',exact:true}).click()
    await artifact.getByRole('status').filter({hasText:'已导出到'}).waitFor()
    const exported=path.join(output,'world-export.zip')
    device('pull',worldDownload,exported)
    assert.deepEqual(await fs.readFile(exported),zip)
    await page.screenshot({path:path.join(output,'world-export.png')})
    await button('打开目录').click()
    await page.getByRole('button',{name:/^level\.dat\b/}).waitFor()
    await page.getByRole('button',{name:/^region\b/}).waitFor()
    evidence.world={source,sourceSha256:hash(sourceBytes),projectPath:copy,requiredBytes:plan.requiredBytes,revision:inspected.revision,artifactSha256:receipt.sha256,files:inspected.files}
    checks.push('MIG-018.06')

    const options='overrides/options.txt'
    const oldOptions='\uFEFFrenderDistance: 12 \r\nsimulationDistance:8\nguiScale:0\r\nfullscreen:false\r\nenableVsync:true\r\nmaxFps:120\r\nkey_key.jump:key.keyboard.space\r\nmod.example:保持:值'
    const newOptions=oldOptions.replace('renderDistance: 12','renderDistance: 15').replace('fullscreen:false','fullscreen:true')
    await seed(options,oldOptions)
    await seed('overrides/optionsshaders.txt','shaderPack=OFF\n')
    await category('client')
    await row(options).click()
    const before=await action('player_preset_inspect')
    assert.equal(before.revision,hash(oldOptions))
    await page.getByLabel('渲染距离',{exact:true}).fill('15')
    await page.getByLabel('全屏',{exact:true}).selectOption('true')
    await button('保存玩家设置').click()
    await page.getByText('已保存玩家设置',{exact:true}).waitFor()
    assert.equal(deviceHash(options),hash(newOptions))
    const restorePreset=async accept=>{
      await button('恢复上次保存').click()
      const dialog=page.getByRole('alertdialog',{name:'恢复上次玩家设置？'})
      await dialog.getByRole('button',{name:accept?'恢复设置':'取消',exact:true}).click()
    }
    await restorePreset(false)
    assert.equal(deviceHash(options),hash(newOptions))
    await restorePreset(true)
    await page.getByText('已恢复玩家设置',{exact:true}).waitFor()
    assert.equal(deviceHash(options),hash(oldOptions))
    await button('打开原始文件').click()
    await editor.filter({hasText:'key_key.jump:key.keyboard.space'}).waitFor()
    await button('返回文件列表').click()
    await category('client')
    await row('overrides/optionsshaders.txt').click()
    await editor.filter({hasText:'shaderPack=OFF'}).waitFor()
    await button('返回文件列表').click()
    put(options,Buffer.from(oldOptions+'\nrenderDistance:16'))
    await category('client')
    await row(options).click()
    await page.getByText('渲染距离 · 第 1、9 行 · 重复设置',{exact:true}).waitFor()
    assert.equal(await button('保存玩家设置').isDisabled(),true)
    await page.screenshot({path:path.join(output,'player-preset-conflict.png')})
    evidence.playerPreset={path:options,beforeSha256:hash(oldOptions),savedSha256:hash(newOptions),duplicateLines:[1,9]}
    checks.push('MIG-018.07')
  }
  assert.deepEqual(errors,[])
}catch(reason){
  failure=String(reason.message)
  throw reason
}finally{
  const cleanupFailures=[]
  const clean=async operation=>{try{await operation()}catch(reason){cleanupFailures.push(String(reason.message))}}
  await clean(()=>{
    if(worldDownload)device('shell','rm','-f',worldDownload)
  })
  await clean(()=>{
    if(worldArtifact){
      const {directory,name}=worldArtifact
      device('shell',`run-as dev.modmind sh -c 'if [ -d ${directory} ]; then rm -f ${directory}/${name} ${directory}/artifact.json && rmdir ${directory}; fi'`)
    }
  })
  await clean(async()=>{
    if(prior&&attached){
      await attached.page.evaluate(values=>{for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)},prior)
      await attached.page.reload()
    }
  })
  await clean(async()=>{
    if(fixture){
      await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const removed=(await rpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===fixture.id)
      if(removed)await rpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
    }
    assert.deepEqual(await projects(),priorProjects)
  })
  await clean(()=>attached?.close())
  if(cleanupFailures.length)cleanupError=cleanupFailures.join('\n')
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,checks,evidence,failure,cleanupError,errors,...(cleanupError?{fixtureId:fixture?.id}:{})},null,2))
  if(cleanupError&&!failure)throw Error(cleanupError)
}
console.log(JSON.stringify({apkSha256,checks,output}))
