import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {PNG} from 'pngjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/skin-history-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const {page,close}=await phonePage()
const button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const projects=await ids(),checks=[]
const session=await page.context().newCDPSession(page)
let fixture
try {
  fixture=await rpc('create',{kind:'modpack',name:'皮肤真机验收',namespace:'skin_'+Date.now()})
  const projectId=fixture.id
  const skin=(operation,fields={})=>rpc('project',{projectId,operation,...fields})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  async function open(){
    await button('添加项目内容').click()
    if(!await button('皮肤工坊').isVisible())await page.getByText('更多工具',{exact:true}).click()
    await button('皮肤工坊').click()
  }
  await open()
  const canvas=page.getByLabel('皮肤像素画布'),rgba=()=>canvas.evaluate(c=>Array.from(c.getContext('2d').getImageData(8,8,1,1).data))
  async function paint(){
    await canvas.scrollIntoViewIfNeeded()
    const box=await canvas.boundingBox()
    await session.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:box.x+8.5*box.width/64,y:box.y+8.5*box.height/64}]})
    await session.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  }
  await button('检查皮肤').click()
  await page.getByText('UV 与透明度检查通过').waitFor()
  const initial=await rgba()
  await paint()
  assert.notDeepEqual(await rgba(),initial)
  await button('撤销笔画').click()
  assert.deepEqual(await rgba(),initial)
  await button('橡皮擦').click()
  await paint()
  await button('检查皮肤').click()
  await page.getByRole('alert').filter({hasText:'基础层必须完全不透明'}).waitFor()
  await button('撤销笔画').click()
  await button('切换画笔').click()
  await page.getByLabel('皮肤名称').fill('验收皮肤')
  await button('保存皮肤').click()
  await page.getByText('皮肤已保存').waitFor()
  const original=await skin('skin_read',{name:'验收皮肤'})
  assert.equal(original.model,'classic')
  await paint()
  await button('保存皮肤').click()
  await page.getByText('皮肤已保存').waitFor()
  const changed=await skin('skin_read',{name:'验收皮肤'})
  assert.notEqual(changed.revision,original.revision)
  assert.deepEqual(Array.from(PNG.sync.read(Buffer.from(changed.image.slice(22),'base64')).data.subarray((8*64+8)*4,(8*64+8)*4+4)),await rgba())
  const projection=await page.getByLabel('皮肤模型预览').evaluate(c=>Array.from(c.getContext('2d').getImageData(4,0,1,1).data))
  assert.deepEqual(projection,await rgba())
  await page.getByLabel('预览方向').selectOption('back')
  await button('生成 PNG').click()
  const card=page.locator('[data-artifact-id]')
  await card.waitFor()
  const exported=await skin('skin_export',{name:'验收皮肤',revision:changed.revision})
  assert.equal(exported.sha256,createHash('sha256').update(Buffer.from(changed.image.slice(22),'base64')).digest('hex'))
  await button('恢复上次保存').click()
  await button('恢复皮肤').click()
  await page.getByText('已恢复皮肤').waitFor()
  assert.equal((await skin('skin_read',{name:'验收皮肤'})).image,original.image)
  await button('新建 Slim').click()
  await page.getByLabel('皮肤名称').fill('验收皮肤')
  await button('保存皮肤').click()
  await page.getByRole('alert').waitFor()
  assert.equal((await skin('skin_read',{name:'验收皮肤'})).model,'classic')
  await page.getByLabel('皮肤名称').fill('slim')
  await button('保存皮肤').click()
  await page.getByText('皮肤已保存').waitFor()
  const slim=await skin('skin_read',{name:'slim'})
  assert.equal(slim.model,'slim')
  assert.ok(slim.validation.passed && slim.validation.basePixels<original.validation.basePixels)
  await page.screenshot({path:path.join(output,'skin.png')})
  checks.push('Classic/Slim 编辑、触笔、撤销、UV 像素投影、透明度、PNG 摘要、重名和保存恢复')
  await button('关闭皮肤工坊').click()
  await button('切换项目').click()
  await button('设置').click()
  await button('关于与诊断').click()
  await page.getByText('版本记录',{exact:true}).click()
  await page.getByText(/已安装 1.0.0-preview.3 · 构建 30/).waitFor()
  await page.getByText('1.0.0-preview.3',{exact:true}).waitFor()
  const state=await rpc('appUpdate',{operation:'status'})
  assert.equal(state.history.find(row=>row.code===state.currentCode).version,state.currentVersion)
  await page.screenshot({path:path.join(output,'versions.png')})
  checks.push('设置列出当前安装版本、构建号与旧版更新记录')
  console.log(checks)
} finally {
  try {
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior)
    await page.reload()
    if(fixture){
      removePhoneFixtureArtifacts(fixture.id)
      await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id)
      if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
    }
    assert.deepEqual(await ids(),projects)
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,projectsRetained:projects.length},null,2))
  } finally {await close()}
}
