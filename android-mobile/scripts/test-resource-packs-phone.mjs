// Requires an unlocked USB debug device with the matching APK and a live 19087 forward.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {buffer} from 'node:stream/consumers'
import {setTimeout as wait} from 'node:timers/promises'
import {PNG} from 'pngjs'
import {fromBuffer} from 'yauzl'
import {ZipFile} from 'yazl'
import {adb,command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc,phoneToken} from './phone-rpc.mjs'
import {modelPreviewDocuments,modelPreviewPaths,modelPreviewTexture,pixelFixtureColors,resourceImageFixture,solidFixturePixels} from './resource-image-fixture.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now()
const base='http://127.0.0.1:19087'
const name='mm-resource-'+stamp.toString(36)+'.zip'
const phoneZip='/sdcard/Download/'+name
const xmlFile='/data/local/tmp/mm-resource-'+stamp+'.xml'
const output=path.resolve(import.meta.dirname,'../test-results/resource-packs-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const checks=[],pageErrors=[]
const pass=value=>{checks.push(value);console.log('PASS '+value)}
const headers={'x-modmind-token':phoneToken()}
const original=(await phoneRpc('query',{operation:'projects'})).projects.map(project=>project.id)
const fixture=await phoneRpc('create',{name:'资源包真机验收',namespace:'resource_fixture_'+stamp,kind:'modpack'})
const projectId=fixture.id
const project=(operation,input={})=>phoneRpc('project',{operation,projectId,...input})
const readDeviceFile=file=>execFileSync(adb,['-d','exec-out','run-as','dev.modmind','cat','files/home/.modmind-mobile/projects/'+projectId+'/'+file],{timeout:10000,maxBuffer:1024*1024})
const model='assets/fixture/models/item/item.json'
const texture='assets/fixture/textures/item/missing.png'
const zip=new ZipFile()
zip.addBuffer(Buffer.from(JSON.stringify({pack:{description:'Mobile verification',pack_format:32}})),'wrapper/pack.mcmeta')
zip.addBuffer(Buffer.from(JSON.stringify({textures:{layer0:'fixture:item/missing'}})),'wrapper/'+model)
zip.end()
await fs.writeFile(path.join(output,name),await buffer(zip.outputStream))

let attached,prior,exported,viewport,version,versionCode,apiLevel,webview,apkSha256,failure
const pushed=new Set()
const readNodes=async()=>{
  try {await command(['shell','uiautomator','dump',xmlFile],15000)}
  catch(error){if(error.code!==137||!error.stdout?.includes('dumped to: '+xmlFile))throw error}
  return (await command(['shell','cat',xmlFile])).match(/<node\b[^>]*>/g)??[]
}
const bounds=node=>node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
const tapNode=async node=>{
  const box=bounds(node)
  assert.ok(box,'Native picker element not found')
  await command(['shell','input','tap',String(Math.round((box[0]+box[2])/2)),String(Math.round((box[1]+box[3])/2))])
}
const pickerNode=async labels=>(await readNodes()).find(node=>!node.includes('class="android.widget.EditText"')&&labels.some(label=>node.includes(`text="${label}"`)||node.includes(`content-desc="${label}"`)))
const archiveContents=bytes=>new Promise((resolve,reject)=>{
  fromBuffer(bytes,{lazyEntries:true},(error,zip)=>{
    if(error)return reject(error)
    const entries=new Map()
    zip.on('error',reject)
    zip.on('end',()=>resolve(entries))
    zip.on('entry',entry=>zip.openReadStream(entry,(failure,input)=>{
      if(failure){zip.close();reject(failure);return}
      void buffer(input).then(data=>{entries.set(entry.fileName,data);zip.readEntry()},reject)
    }))
    zip.readEntry()
  })
})
const focus=async pattern=>{
  for(let attempt=0;attempt<20;attempt++){
    const state=(await command(['shell','dumpsys','window'])).split(/\r?\n/).find(line=>line.includes('mCurrentFocus='))??''
    if(pattern.test(state))return
    await wait(250)
  }
  throw Error('Expected native activity did not open')
}

try {
  const health=await fetch(base+'/health',{headers,signal:AbortSignal.timeout(3000)})
  assert.equal(health.status,200)
  version=(await health.json()).version
  const packageInfo=await command(['shell','dumpsys','package','dev.modmind'])
  assert.match(packageInfo,/pkgFlags=\[[^\]]*DEBUGGABLE/)
  versionCode=Number(packageInfo.match(/versionCode=(\d+)/)?.[1])
  apiLevel=Number((await command(['shell','getprop','ro.build.version.sdk'])).trim())
  webview=(await command(['shell','dumpsys','webviewupdate'])).match(/Current WebView package \(name, version\): \(([^)]+)\)/)?.[1]
  const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
  assert.ok(installed)
  apkSha256=(await command(['shell','sha256sum',installed],20000)).trim().split(/\s+/)[0]
  await focus(/dev\.modmind\.mobile\.MainActivity/)
  attached=await phonePage()
  const {page}=attached
  page.on('pageerror',error=>pageErrors.push(error.message))
  prior=await page.evaluate(()=>Object.fromEntries(['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects'].map(key=>[key,localStorage.getItem(key)])))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  const button=name=>page.getByRole('button',{name,exact:true})
  await button('当前项目').waitFor({timeout:30000})
  viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight,dpr:devicePixelRatio}))
  await button('添加项目内容').evaluate(element=>element.click())
  await button('资源包').click()
  const screen=page.getByRole('dialog',{name:'资源包',exact:true})
  const picker=screen.getByRole('button',{name:'导入资源包 ZIP'})
  await picker.waitFor()
  if(!process.argv.includes('--skip-import')){
  const enterPicker=async trigger=>{
    await trigger.click()
    await focus(/PickerActivity|documentsui/i)
  }
  const pushDownload=async(fileName,target)=>{
    await command(['push',path.join(output,fileName),target])
    pushed.add(target)
    await command(['shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+target])
  }
  const chooseNativeFile=async fileName=>{
    let chosen=await pickerNode([fileName])
    if(!chosen){
      const navigation=await pickerNode(['Show roots','显示根目录','打开导航抽屉','显示存储位置','文件'])
      if(navigation){
        await tapNode(navigation)
        await tapNode(await pickerNode(['Downloads','Download','下载']))
        chosen=await pickerNode([fileName])
      }
    }
    if(!chosen){
      const nodes=await readNodes()
      const search=nodes.find(node=>/actionbar_search|action_menu_search|搜索|Search/.test(node))
      if(search){
        await tapNode(search)
        const input=(await readNodes()).find(node=>node.includes('class="android.widget.EditText"'))
        if(input&&!input.includes('focused="true"'))await tapNode(input)
        if(input)await command(['shell','input','keycombination','113','29'])
        await command(['shell','input','text',fileName])
        for(let attempt=0;attempt<3&&!chosen;attempt++)chosen=await pickerNode([fileName])
      }
    }
    await tapNode(chosen)
    await focus(/dev\.modmind\.mobile\.MainActivity/)
  }
  await enterPicker(picker)
  await command(['shell','input','keyevent','4'])
  await focus(/dev\.modmind\.mobile\.MainActivity/)
  assert.deepEqual((await project('resource_packs')).packs,[])
  await pushDownload(name,phoneZip)
  await enterPicker(picker)
  await chooseNativeFile(name)
  await screen.getByText('格式 32 · 2 个文件',{exact:true}).waitFor()
  const imported=(await project('resource_packs')).packs[0]
  const meta=await project('resource_pack_read',{packId:imported.id,path:'pack.mcmeta'})
  assert.deepEqual(JSON.parse(meta.text),{pack:{description:'Mobile verification',pack_format:32}})
  assert.ok((await project('resource_pack_entries',{packId:imported.id})).entries.some(entry=>entry.path===model))
  pass('系统选择器取消无项目变更，重新选择后识别包版本并回读包装目录内的真实模型')

  await screen.getByRole('button',{name:'校验',exact:true}).click()
  await screen.getByText('发现资源错误 · 2 个文件',{exact:true}).waitFor()
  await screen.getByText(`引用资源未包含于本包：fixture:item/missing（${texture}）；外部模组或基础资源需运行时确认`,{exact:true}).waitFor()
  await screen.getByText(/目标 1\.21\.1 推荐资源格式 34/).waitFor()
  await page.screenshot({path:path.join(output,'missing-texture.png'),timeout:10000})
  const png=PNG.sync.write(new PNG({width:1,height:1}))
  const directory=imported.path+'/'+path.posix.dirname(texture)
  await project('mkdir',{path:path.posix.dirname(directory)})
  await project('mkdir',{path:directory})
  const receive=await fetch(base+'/project-asset?'+new URLSearchParams({projectId,directory,name:'missing.png'}),{method:'POST',headers,body:png,signal:AbortSignal.timeout(10000)})
  assert.equal(receive.status,200)
  const {ticket}=await receive.json()
  const finish=await fetch(base+'/project-asset?'+new URLSearchParams({ticket,bytes:String(png.length)}),{method:'POST',headers,signal:AbortSignal.timeout(10000)})
  assert.equal(finish.status,200)
  await screen.getByRole('button',{name:'校验',exact:true}).click()
  await screen.getByText('静态校验完成 · 3 个文件',{exact:true}).waitFor()
  await screen.getByRole('button',{name:'生成 ZIP',exact:true}).click()
  const artifact=screen.locator('[data-artifact-id]').filter({hasText:'资源包 ZIP'})
  await artifact.waitFor()
  const id=await artifact.getAttribute('data-artifact-id')
  const runtime=await fetch(base+'/artifact/'+id,{headers,signal:AbortSignal.timeout(10000)})
  assert.equal(runtime.status,200)
  const archive=Buffer.from(await runtime.arrayBuffer())
  const artifactName=await artifact.locator('strong').innerText()
  assert.match(artifactName,/^mm-resource-[a-z0-9]+\.zip$/)
  const target='/sdcard/Download/ModMind/'+artifactName
  assert.equal((await command(['shell','test -e '+target+' && echo present || echo absent'])).trim(),'absent')
  await artifact.getByRole('button',{name:'导出',exact:true}).click()
  await artifact.getByRole('status').filter({hasText:'已导出到'}).waitFor()
  exported=target
  await command(['pull',target,path.join(output,'native-export.zip')])
  assert.deepEqual(await fs.readFile(path.join(output,'native-export.zip')),archive)
  await fs.writeFile(path.join(output,'sha256.txt'),createHash('sha256').update(archive).digest('hex')+'\n')
  pass('缺失纹理与版本不符定位到原文件，补入 PNG 后通过静态校验，原生 ZIP 与运行时产物逐字节一致')

  if(process.argv.includes('--deploy')){
    const earlierJobs=new Set((await phoneRpc('job',{operation:'list',projectId})).jobs.map(job=>job.id))
    await screen.getByRole('button',{name:'部署到整合包',exact:true}).click()
    const deployedPath='overrides/resourcepacks/'+artifactName
    await screen.getByText('已部署 '+deployedPath,{exact:true}).waitFor()
    const deployedJob=(await phoneRpc('job',{operation:'list',projectId})).jobs.find(job=>!earlierJobs.has(job.id)&&job.title==='部署资源包')
    assert.equal(deployedJob?.status,'completed')
    assert.equal(deployedJob.result.path,deployedPath)
    const deployedBytes=readDeviceFile(deployedPath)
    assert.equal(deployedBytes.length,deployedJob.result.size)
    assert.equal(createHash('sha256').update(deployedBytes).digest('hex'),deployedJob.result.sha256)
    assert.deepEqual(await archiveContents(deployedBytes),await archiveContents(archive))
    await fs.writeFile(path.join(output,'deployed.zip'),deployedBytes)
    const detected=(await project('resource_packs')).packs.find(pack=>pack.id==='installed:'+artifactName)
    assert.ok(detected?.readOnly)
    pass('独立 ZIP 部署到当前整合包后按实际路径回读 SHA-256，资源列表识别已部署包')
  }

  if(process.argv.includes('--images')){
    const fixtureName='mm-image-'+stamp.toString(36)+'.png'
    const assetFile='/sdcard/Download/'+fixtureName
    await fs.writeFile(path.join(output,fixtureName),resourceImageFixture)
    await pushDownload(fixtureName,assetFile)
    await screen.getByRole('button',{name:'导入素材',exact:true}).click()
    const prompt=page.getByRole('dialog',{name:'导入素材',exact:true})
    const folder='assets/fixture/textures/item'
    await prompt.getByLabel('包内目录').fill(folder)
    await enterPicker(prompt.getByRole('button',{name:'选择文件'}))
    await chooseNativeFile(fixtureName)
    const source=folder+'/'+fixtureName
    await screen.getByText('已导入 '+source,{exact:true}).waitFor()
    const preview=screen.getByRole('img',{name:'处理后预览'})
    for(const method of ['perfect_pixel','solid_background']){
      await screen.getByRole('button',{name:source,exact:true}).click()
      await screen.getByRole('button',{name:'图片处理',exact:true}).click()
      await screen.getByLabel('处理方式').selectOption(method)
      if(method==='perfect_pixel'){
        await screen.locator('summary').getByText('像素参数',{exact:true}).click()
        await screen.getByLabel('网格宽').fill('2')
        await screen.getByLabel('网格高').fill('2')
      }
      await screen.getByRole('button',{name:'生成预览',exact:true}).click()
      await preview.waitFor()
      const previewBytes=Buffer.from((await preview.getAttribute('src')).split(',')[1],'base64')
      const decoded=PNG.sync.read(previewBytes)
      const expectedSize=method==='perfect_pixel'?2:8
      assert.deepEqual([decoded.width,decoded.height],[expectedSize,expectedSize])
      assert.deepEqual(decoded.data,method==='perfect_pixel'?Buffer.from(pixelFixtureColors.flat()):solidFixturePixels)
      await preview.scrollIntoViewIfNeeded()
      await page.screenshot({path:path.join(output,method+'.png')})
      const destination=await screen.getByLabel('另存到资源包').inputValue()
      await screen.getByRole('button',{name:'另存 PNG',exact:true}).click()
      await screen.getByText('已另存 '+destination,{exact:true}).waitFor()
      const saved=readDeviceFile(imported.path+'/'+destination)
      assert.deepEqual(saved,previewBytes)
      assert.deepEqual(readDeviceFile(imported.path+'/'+source),resourceImageFixture)
      await fs.writeFile(path.join(output,method+'-output.png'),saved)
      if(method==='solid_background'&&process.argv.includes('--roundtrip')){
        await screen.getByRole('button',{name:source,exact:true}).click()
        await screen.getByRole('button',{name:'图片处理',exact:true}).click()
        await screen.getByLabel('处理方式').selectOption(method)
        await screen.getByRole('button',{name:'生成预览',exact:true}).click()
        await preview.waitFor()
        await screen.getByRole('button',{name:'保存到原图',exact:true}).click()
        const confirmation=page.getByRole('alertdialog')
        await confirmation.getByRole('button',{name:'取消',exact:true}).click()
        assert.deepEqual(readDeviceFile(imported.path+'/'+source),resourceImageFixture)
        await screen.getByRole('button',{name:'保存到原图',exact:true}).click()
        await confirmation.getByRole('button',{name:'替换原图',exact:true}).click()
        await screen.getByText('已保存到原图',{exact:true}).waitFor()
        assert.deepEqual(readDeviceFile(imported.path+'/'+source),previewBytes)
        pass('在同一资源路径替换 PNG，取消保留原字节，确认结果与预览逐字节一致')
        await screen.getByRole('button',{name:'返回资源包',exact:true}).click()
      }
    }
    pass('资源包内离线执行 PerfectPixel 和纯色去背，真机 PNG 回读尺寸、RGBA、已透明像素与预览一致，原图字节不变')
  }
  }

  if(process.argv.includes('--edits')){
    const assetName='mm-asset-'+stamp.toString(36)+'.png'
    const assetFile='/sdcard/Download/'+assetName
    await fs.writeFile(path.join(output,assetName),png)
    await pushDownload(assetName,assetFile)
    const selectAsset=async()=>{
      await screen.getByRole('button',{name:'导入素材',exact:true}).click()
      const prompt=page.getByRole('dialog',{name:'导入素材',exact:true})
      await prompt.getByLabel('包内目录').fill('assets/fixture/textures/item')
      await enterPicker(prompt.getByRole('button',{name:'选择文件'}))
    }
    await selectAsset()
    await command(['shell','input','keyevent','4'])
    await focus(/dev\.modmind\.mobile\.MainActivity/)
    const assetPath='assets/fixture/textures/item/'+assetName
    const entries=async()=>(await project('resource_pack_entries',{packId:imported.id})).entries.map(entry=>entry.path)
    assert.ok(!(await entries()).includes(assetPath))
    await selectAsset()
    await chooseNativeFile(assetName)
    await screen.getByText('已导入 '+assetPath,{exact:true}).waitFor()
    assert.ok((await entries()).includes(assetPath))

    const renamed='assets/fixture/textures/item/renamed.png'
    await screen.getByRole('button',{name:texture,exact:true}).click()
    const rename=async()=>{
      await screen.getByRole('button',{name:'重命名',exact:true}).click()
      const prompt=page.getByRole('dialog',{name:'重命名资源',exact:true})
      await prompt.getByLabel('新路径').fill(renamed)
      return prompt
    }
    await (await rename()).getByRole('button',{name:'取消',exact:true}).click()
    assert.ok((await entries()).includes(texture))
    await (await rename()).getByRole('button',{name:'重命名',exact:true}).click()
    await screen.getByText('已重命名 · 更新 1 处引用',{exact:true}).waitFor()
    const readModel=async()=>JSON.parse((await project('resource_pack_read',{packId:imported.id,path:model})).text)
    assert.equal((await readModel()).textures.layer0,'fixture:item/renamed')
    const undo=async()=>{
      await screen.getByRole('button',{name:'资源历史',exact:true}).click()
      await screen.getByRole('button',{name:'撤销修改',exact:true}).click()
      await page.getByRole('alertdialog').getByRole('button',{name:'撤销修改',exact:true}).click()
      await screen.getByText('已恢复资源文件及其引用',{exact:true}).waitFor()
    }
    await undo()
    assert.equal((await readModel()).textures.layer0,'fixture:item/missing')
    assert.ok((await entries()).includes(texture))
    await screen.getByRole('button',{name:texture,exact:true}).click()
    await screen.getByRole('button',{name:'删除',exact:true}).click()
    await page.getByRole('alertdialog').getByRole('button',{name:'删除资源',exact:true}).click()
    await screen.getByText('已删除资源',{exact:true}).waitFor()
    assert.ok(!(await entries()).includes(texture))
    await undo()
    assert.ok((await entries()).includes(texture))
    pass('素材系统选择器取消与导入、重命名自动更新引用、恢复文件与引用、删除后撤销均回读实际内容')
  }

  await screen.locator('summary').getByText('新建资源包',{exact:true}).click()
  await screen.getByLabel('名称',{exact:true}).fill('New Resource Fixture')
  await screen.getByRole('button',{name:'创建资源包',exact:true}).click()
  await screen.getByText('格式 34 · 1 个文件',{exact:true}).waitFor()
  const created=(await project('resource_packs')).packs.find(pack=>pack.id==='new-resource-fixture')
  assert.equal(created.packFormat,34)
  if(process.argv.includes('--previews')){
    const packId=created.id
    const staged=await fetch(base+'/project-asset?'+new URLSearchParams({resourceAsset:packId,projectId,directory:path.posix.dirname(modelPreviewPaths.texture),name:path.posix.basename(modelPreviewPaths.texture)}),{method:'POST',headers,body:modelPreviewTexture,signal:AbortSignal.timeout(10000)})
    assert.equal(staged.status,200)
    const {ticket}=await staged.json()
    const committed=await fetch(base+'/project-asset?'+new URLSearchParams({ticket,bytes:String(modelPreviewTexture.length)}),{method:'POST',headers,signal:AbortSignal.timeout(10000)})
    assert.equal(committed.status,200)
    for(const [file,value] of Object.entries(modelPreviewDocuments))await project('resource_pack_save',{packId,path:file,content:JSON.stringify(value),baseline:null})
    await button('关闭资源包').click()
    await button('添加项目内容').click()
    await button('资源包').click()
    await screen.getByRole('combobox',{name:'资源包',exact:true}).selectOption(packId)
    const texture=screen.getByRole('button',{name:modelPreviewPaths.texture,exact:true})
    await texture.scrollIntoViewIfNeeded()
    const thumb=texture.locator('img')
    await thumb.waitFor()
    const decoded=PNG.sync.read(Buffer.from((await thumb.getAttribute('src')).split(',')[1],'base64'))
    assert.deepEqual([decoded.width,decoded.height],[32,16])
    assert.deepEqual([...decoded.data.subarray(0,4),...decoded.data.subarray(31*4,32*4)],[241,63,28,255,24,113,230,255])
    await screen.getByRole('button',{name:modelPreviewPaths.child,exact:true}).click()
    await screen.getByRole('button',{name:'模型预览',exact:true}).click()
    const stage=screen.locator('.resource-model-stage')
    const canvas=stage.locator('canvas')
    await canvas.waitFor()
    const height=(await stage.boundingBox()).height
    await screen.locator('summary').getByText('关联资源 · 2',{exact:true}).click()
    await screen.getByRole('button',{name:modelPreviewPaths.texture,exact:true}).waitFor()
    await stage.scrollIntoViewIfNeeded()
    await page.screenshot({path:path.join(output,'texture-model-preview.png')})
    await canvas.evaluate(element=>{window.__resourceContext=element.getContext('webgl2')})
    await screen.getByRole('button',{name:'关闭模型预览',exact:true}).click()
    await canvas.waitFor({state:'detached'})
    await page.waitForFunction(()=>window.__resourceContext?.isContextLost())
    await screen.getByRole('button',{name:'返回资源包',exact:true}).click()
    await screen.getByRole('button',{name:modelPreviewPaths.cycle,exact:true}).click()
    await screen.getByRole('button',{name:'模型预览',exact:true}).click()
    await stage.scrollIntoViewIfNeeded()
    await stage.getByRole('alert').filter({hasText:'模型父级循环'}).waitFor()
    assert.equal((await stage.boundingBox()).height,height)
    const preview=await project('resource_pack_model_preview',{packId,path:modelPreviewPaths.child})
    assert.deepEqual(preview.references,[modelPreviewPaths.parent,modelPreviewPaths.texture])
    assert.equal(preview.textures[0].sha256,createHash('sha256').update(modelPreviewTexture).digest('hex'))
    pass('真机真实纹理缩略像素、父模型和贴图引用、固定错误高度及 WebGL 资源释放通过')
    if(process.argv.includes('--roundtrip')){
      await screen.getByRole('button',{name:'返回资源包',exact:true}).click()
      await screen.getByRole('button',{name:modelPreviewPaths.parent,exact:true}).click()
      const initial=await project('resource_pack_read',{packId,path:modelPreviewPaths.parent})
      await screen.getByRole('button',{name:'模型预览',exact:true}).click()
      await screen.getByLabel('模型宽',{exact:true}).fill('9')
      await screen.getByRole('button',{name:'保存尺寸',exact:true}).click()
      await screen.getByText('已保存模型尺寸',{exact:true}).waitFor()
      const modelPath=created.path+'/'+modelPreviewPaths.parent
      const savedBytes=readDeviceFile(modelPath)
      const saved=JSON.parse(savedBytes.toString())
      const before=modelPreviewDocuments[modelPreviewPaths.parent]
      assert.deepEqual(saved,{...before,elements:[{...before.elements[0],to:[9,16,16]}]})
      const updated=await project('resource_pack_model_preview',{packId,path:modelPreviewPaths.child})
      assert.deepEqual(updated.references,preview.references)
      assert.equal(updated.textures[0].sha256,preview.textures[0].sha256)
      await assert.rejects(project('resource_pack_model_resize',{packId,path:modelPreviewPaths.parent,baseline:initial.baseline,dimensions:[4,4,4]}),/修订|变化|修改|刷新|更新/)
      assert.deepEqual(readDeviceFile(modelPath),savedBytes)
      await page.screenshot({path:path.join(output,'model-same-path.png')})
      pass('同一 Java 模型路径写回立方体尺寸，旧版本写入失败保留字节，子模型的父级和原贴图引用不变')
    }
  }
  assert.deepEqual(pageErrors,[])
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),viewport.width)
  pass('真机创建资源包按目标游戏写入格式 34，界面无横向溢出')
} catch(error){
  failure=String(error.message)
  throw error
} finally {
  for(const target of pushed)await command(['shell','rm','-f',target]).catch(()=>{})
  if(exported)await command(['shell','rm','-f',exported]).catch(()=>{})
  await command(['shell','rm','-f',xmlFile]).catch(()=>{})
  if(attached&&prior)await attached.page.evaluate(values=>{
    for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)
  },prior).catch(()=>{})
  if(!failure){
    await project('delete',{confirmed:true})
    const removed=(await phoneRpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===projectId)
    if(removed)await phoneRpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
    assert.deepEqual((await phoneRpc('query',{operation:'projects'})).projects.map(project=>project.id),original)
  }
  await attached?.close().catch(()=>{})
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({version,versionCode,apiLevel,webview,apkSha256,viewport,checks,pageErrors,failure,...(failure?{retainedFixture:projectId}:{})},null,2))
}
