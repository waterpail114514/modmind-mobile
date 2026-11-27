// Unlocked dev.modmind, open debug WebView and active port 19087 forward.
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import {adb,command} from './b00-device.mjs'
import {png,sourcePath,verifyItemAssetsUi} from './item-assets-fixture.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now()
const output=path.resolve(import.meta.dirname,'../test-results/item-assets-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const apk=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(apk)
const apkSha256=(await command(['shell','sha256sum',apk],20000)).trim().split(/\s+/)[0]
assert.match(apkSha256,/^[a-f0-9]{64}$/)
const pageErrors=[],initialProjects=(await rpc('query',{operation:'projects'})).projects.map(project=>project.id)
let fixtureId,attached,previous,evidence,reference,viewport,failure,cleanupError
const digest=bytes=>createHash('sha256').update(bytes).digest('hex')
try{
  const fixture=await rpc('create',{name:'物品资源验收 '+stamp.toString(36),namespace:'item_ui_'+stamp,kind:'mod'})
  fixtureId=fixture.id
  const project=(operation,input={})=>rpc('project',{operation,projectId:fixtureId,...input})
  const read=file=>execFileSync(adb,['-d','exec-out','run-as','dev.modmind','cat','files/home/.modmind-mobile/projects/'+fixtureId+'/'+file],{timeout:10000,maxBuffer:1024*1024})
  const send=async(parameters,body)=>{
    const response=await fetch('http://127.0.0.1:19087/project-asset?'+new URLSearchParams(parameters),{method:'POST',headers:{'x-modmind-token':phoneToken()},body,signal:AbortSignal.timeout(10000)})
    assert.equal(response.status,200,await response.clone().text())
    return response.json()
  }
  const directory=path.posix.dirname(sourcePath)
  await project('mkdir',{path:directory})
  const {ticket}=await send({projectId:fixtureId,directory,name:path.posix.basename(sourcePath)},png)
  await send({ticket,bytes:String(png.length)})
  assert.deepEqual(read(sourcePath),png)

  attached=await phonePage()
  const {page}=attached
  await page.emulateMedia({reducedMotion:'reduce'})
  page.on('pageerror',error=>pageErrors.push(error.message))
  previous=await page.evaluate(()=>Object.fromEntries(['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects'].map(key=>[key,localStorage.getItem(key)])))
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},fixtureId)
  await page.reload()
  await page.getByRole('textbox',{name:'AI 消息',exact:true}).waitFor({timeout:30000})
  viewport=await page.evaluate(()=>({width:innerWidth,height:innerHeight}))
  evidence=await verifyItemAssetsUi(page,{read:itemId=>project('item_assets',{itemId}),output})
  const key='item.'+evidence.id.replace(':','.')
  for(const [locale,value] of [['zh_cn','手机铜币'],['en_us','Phone Copper Coin']]){
    assert.equal(JSON.parse(read(evidence.names[locale].path))[key],value)
  }
  assert.equal(JSON.parse(read(evidence.model.path)).textures.layer0,evidence.model.texture)
  assert.equal(digest(read(evidence.texture.path)),evidence.texture.sha256)
  const current=await project('item_assets')
  await assert.rejects(()=>project('item_asset_save',{
    itemId:'browser_coin',itemRevision:current.revision,mode:'create',chineseName:'重复',englishName:'Duplicate',sourcePath
  }),/browser_coin.*已存在/)
  const reread=(await project('item_assets',{itemId:'browser_coin'})).evidence
  assert.deepEqual(reread,evidence)
  assert.equal((await project('item_assets')).revision,current.revision)
  console.log('PASS MIG-019.04 真机物品界面可保存与重开，缺图和重名可定位，实际中英文 JSON、模型引用、PNG SHA 回读')

  const local=await rpc('query',{operation:'item_reference',projectId:fixtureId,itemId:evidence.id})
  assert.equal(local.displayName,'手机铜币')
  assert.equal(local.nameSource,'project')
  assert.equal(local.icon.sha256,evidence.texture.sha256)
  assert.ok(local.dataUrl?.startsWith('data:image/png;base64,'))
  const vanilla=await rpc('query',{operation:'item_reference',projectId:fixtureId,itemId:'minecraft:book'})
  assert.equal(vanilla.item.id,'book')
  assert.equal(vanilla.nameSource,'bundled')
  assert.ok(vanilla.icon||vanilla.diagnostics.length)
  if(process.argv.includes('--compare')){
    const assetsRoot='src/main/resources/assets/minecraft'
    const itemModel=assetsRoot+'/models/item/stone.json'
    const blockModel=assetsRoot+'/models/block/stone.json'
    const blockTexture=assetsRoot+'/textures/block/stone.png'
    const save=(path,content)=>rpc('write',{operation:'save',projectId:fixtureId,path,content:JSON.stringify(content),revision:null})
    await save(itemModel,{parent:'minecraft:block/stone'})
    await save(blockModel,{parent:'minecraft:block/cube_all',textures:{all:'minecraft:block/stone'}})
    await project('mkdir',{path:assetsRoot+'/textures'})
    await project('mkdir',{path:path.posix.dirname(blockTexture)})
    const {ticket}=await send({projectId:fixtureId,directory:path.posix.dirname(blockTexture),name:'stone.png'},png)
    await send({ticket,bytes:String(png.length)})
    const block=await rpc('query',{operation:'item_reference',projectId:fixtureId,itemId:'minecraft:stone'})
    assert.equal(block.icon.blockTexture,true)
    assert.equal(block.icon.sha256,digest(png))
    assert.equal(block.item.kind,'block')
    assert.equal(block.item.stackSize,64)
    await page.reload()
    await page.getByRole('button',{name:'添加项目内容',exact:true}).click()
    await page.getByRole('button',{name:'原版物品',exact:true}).click()
    await page.getByLabel('搜索原版物品').fill('minecraft:stone')
    await page.getByRole('button',{name:/^石头\s*minecraft:stone\s/}).click()
    await page.getByText(/方块表面贴图.*stone\.png/).waitFor()
    await page.getByRole('button',{name:'对照项目物品',exact:true}).click()
    await page.getByRole('combobox',{name:/^对照项目物品/}).selectOption(evidence.id.split(':')[1])
    await page.getByRole('img',{name:'手机铜币',exact:true}).waitFor()
    assert.equal(await page.getByText(/Java .*堆叠 64/).count(),2)
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth))
    await page.screenshot({path:path.join(output,'item-comparison.png')})
    evidence.comparison={originalItem:block.id,projectItem:evidence.id,blockTexture:block.icon.sha256}
    console.log('PASS MIG-019.06 / MIG-035.03 真机原版与项目物品对照，真实方块表面贴图和物品属性回读')
  }
  const {dataUrl,...referenceReceipt}=local
  reference={local:referenceReceipt,vanilla:{id:vanilla.id,displayName:vanilla.displayName,nameSource:vanilla.nameSource,icon:vanilla.icon,diagnostics:vanilla.diagnostics}}
  assert.deepEqual(pageErrors,[])
  console.log('PASS 共享物品参照真机读取项目本地语言与原始 PNG SHA，原版内置物品名与资源状态可回读')
}catch(error){
  failure=String(error.message)
  throw error
}finally{
  try{
    if(previous&&attached){
      await attached.page.evaluate(values=>{for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)},previous)
      await attached.page.reload()
    }
    if(fixtureId&&!failure){
      await rpc('project',{operation:'delete',projectId:fixtureId,confirmed:true})
      const removed=(await rpc('recycle',{operation:'list'})).entries.find(entry=>entry.projectId===fixtureId)
      if(removed)await rpc('recycle',{operation:'purge',entryId:removed.id,confirmed:true})
      assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(project=>project.id),initialProjects)
    }
  }catch(error){cleanupError=String(error.message)}
  await attached?.close()
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,viewport,evidence,reference,failure,cleanupError,pageErrors,...(failure||cleanupError?{fixtureId}:{})},null,2))
  if(cleanupError&&!failure)throw Error(cleanupError)
}
