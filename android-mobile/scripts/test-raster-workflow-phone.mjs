import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {PNG} from 'pngjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/raster-workflow-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const {page,close}=await phonePage()
const button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const projects=await ids();let fixture
try{
  fixture=await rpc('create',{kind:'modpack',name:'图片流程真机测试',namespace:'pixel_'+Date.now()})
  const projectId=fixture.id,source='textures/fixture.png',target='textures/derived.png'
  const raster=(operation,fields={})=>rpc('raster',{projectId,operation,...fields})
  const png=new PNG({width:32,height:32})
  for(let y=0;y<32;y++)for(let x=0;x<32;x++)png.data.set(x>=6&&x<=25&&y>=6&&y<=25?[22,98,184,255]:[243,243,243,255],(y*32+x)*4)
  await raster('save',{path:source,dataUrl:'data:image/png;base64,'+PNG.sync.write(png).toString('base64'),revision:null,confirmed:true})
  const before=await raster('read',{path:source})
  async function open(){
    await button('添加项目内容').click()
    if(!await button('图片工坊').isVisible())await page.getByText('更多工具',{exact:true}).click()
    await button('图片工坊').click();await page.getByRole('tab',{name:'处理流程'}).click()
  }
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload();await open()
  await page.getByLabel('来源 PNG').fill(source);await page.getByLabel('输出 PNG').fill(target)
  await button('添加步骤').click()
  await button('保存流程').click();await page.getByText('流程已保存',{exact:true}).waitFor()
  await page.reload();await open()
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('input')).some(i=>i.value==='textures/derived.png'))
  const doc=await rpc('query',{operation:'read',projectId,path:'images/workflow.json'})
  assert.deepEqual(JSON.parse(doc.content).steps,['solid_background','perfect_pixel'])
  await button('运行预览').click()
  await page.getByAltText('本次流程输出').waitFor({timeout:20000})
  const image=await page.getByAltText('本次流程输出').getAttribute('src'),pixels=PNG.sync.read(Buffer.from(image.split(',')[1],'base64'))
  assert.equal(pixels.data[3],0)
  assert.ok(pixels.data.some((v,i)=>i%4===3&&v===255))
  await button('保存为新图片').click();await page.getByText('已保存 '+target,{exact:true}).waitFor()
  const saved=await raster('read',{path:target})
  assert.deepEqual(PNG.sync.read(Buffer.from(saved.dataUrl.split(',')[1],'base64')).data,pixels.data)
  await button('保存为新图片').click();await page.getByRole('alert').filter({hasText:/变化|已有/}).waitFor()
  assert.equal((await raster('read',{path:source})).revision,before.revision)
  await page.screenshot({path:path.join(output,'workflow.png')})
  await button('清除预览').click();await page.getByAltText('本次流程输出').waitFor({state:'detached'})
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({source:before.revision,target:saved.revision,dimensions:[pixels.width,pixels.height],restored:true,collision:true,sourcePreserved:true},null,2))
  console.log('PASS 真机两步图像流程、保存重开、真实结果像素、同名保护和清除中间预览')
}finally{
  try{await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior);await page.reload()
    if(fixture){await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true});const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id);if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})}
    assert.deepEqual(await ids(),projects)
  }finally{await close()}
}
