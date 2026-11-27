import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {sample as resources} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/iris-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const {page,close}=await phonePage()
const button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const projects=await ids(),checks=[]
let fixture
try {
  fixture=await rpc('create',{kind:'modpack',name:'光影真机验收',namespace:'iris_'+Date.now()})
  const projectId=fixture.id
  const iris=(operation,fields={})=>rpc('project',{projectId,operation,pack:'test',...fields})
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload()
  await button('添加项目内容').click()
  if(!await button('Iris 光影').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('Iris 光影').click()
  await page.getByLabel('工程 ID').fill('test')
  await button('从 Iris 模板创建').click()
  const sourceSelect=page.getByLabel('着色源码')
  await sourceSelect.waitFor()
  const optionPath='shaders/lib/options.glsl',configPath='shaders/shaders.properties'
  const optionSource=await iris('iris_read',{path:optionPath}),configSource=await iris('iris_read',{path:configPath})
  const unknown='const int customUntouched = 7; // [7 9]'
  await iris('iris_save',{path:optionPath,revision:optionSource.revision,content:optionSource.content+'\n#define PHONE_FOG\n#ifdef PHONE_FOG\n#endif\nconst int shadowMapResolution = 512; // [512 1024]\n'+unknown+'\n'})
  await iris('iris_save',{path:configPath,revision:configSource.revision,content:configSource.content.replace(/^screen=(.*)$/m,'screen=$1 [Quality]')+'\nscreen.Quality=PHONE_FOG shadowMapResolution\n'})
  await button('关闭Iris 光影').click();await button('添加项目内容').click()
  if(!await button('Iris 光影').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('Iris 光影').click();await page.getByLabel('项目内光影').selectOption('test')
  await sourceSelect.selectOption('shaders/final.fsh')
  const document=await iris('iris_read',{path:'shaders/final.fsh'})
  const editor=page.getByLabel('文件内容',{exact:true})
  await editor.fill(document.content+'\n// phone edited')
  await button('保存源码').click()
  await page.getByText('源码已保存',{exact:true}).waitFor()
  const saved=await iris('iris_read',{path:document.path})
  assert.ok(saved.content.endsWith('// phone edited'))
  await assert.rejects(iris('iris_save',{path:document.path,content:'stale',revision:document.revision}),/修订|变化|修改/)
  await button('校验光影').click()
  await page.getByText(/GLSL 语法已检查/).waitFor()
  const read=()=>iris('iris_inventory')
  await page.getByText('选项与预设',{exact:true}).click()
  await page.getByLabel('搜索文件或选项').fill('Quality')
  await page.getByLabel('PHONE_FOG',{exact:true}).selectOption('false')
  await page.waitForFunction(()=>document.querySelector('select[aria-label="PHONE_FOG"]')?.value==='false')
  await page.getByLabel('shadowMapResolution',{exact:true}).selectOption('1024')
  await page.waitForFunction(()=>document.querySelector('select[aria-label="shadowMapResolution"]')?.value==='1024')
  const optionFile=(await iris('iris_read',{path:optionPath})).content
  assert.match(optionFile,/\/\/\s*#define PHONE_FOG/);assert.match(optionFile,/shadowMapResolution = 1024/);assert.ok(optionFile.includes(unknown))
  assert.equal(await page.getByLabel('EXPOSURE',{exact:true}).count(),0)
  await page.getByLabel('搜索文件或选项').fill('')
  checks.push('按 Quality 组查找、修改布尔 define 与 Iris const 并回读对应源码，未知常量原样保留')
  await page.getByLabel('EXPOSURE',{exact:true}).selectOption('1.25')
  await page.getByText('光影选项已保存',{exact:true}).waitFor()
  assert.equal((await read()).options.find(o=>o.name==='EXPOSURE').value,'1.25')
  await page.getByText('VIVID',{exact:true}).click()
  await button('应用 VIVID').click()
  await page.waitForFunction(()=>document.querySelector('select[aria-label="SATURATION"]')?.value==='1.2')
  assert.equal((await read()).options.find(o=>o.name==='CONTRAST').value,'1.2')
  await page.getByLabel('final',{exact:true}).selectOption('false')
  await page.waitForFunction(()=>document.querySelector('select[aria-label="final"]')?.value==='false')
  const changed=await read()
  assert.equal(changed.programConditions.final,'false')
  await iris('iris_undo',{revision:changed.revision,confirmed:true})
  assert.notEqual((await read()).programConditions.final,'false')
  // Reload the selected project inventory after an independent MCP-style write.
  await sourceSelect.selectOption('shaders/shaders.properties')
  const settings=await iris('iris_read',{path:'shaders/shaders.properties'})
  await iris('iris_save',{path:settings.path,content:settings.content+'\nprofile.TEST=profile.VIVID !program.final\n',revision:settings.revision})
  const inherited=await read()
  assert.equal(inherited.profiles.TEST.SATURATION,'1.2')
  assert.equal(inherited.profilePrograms.TEST.final,false)
  await iris('iris_options',{revision:inherited.revision,profile:'TEST'})
  const bad=await iris('iris_save',{path:document.path,content:'#version 120\n#include "/missing.glsl"\n',revision:saved.revision})
  const failed=await iris('iris_check')
  assert.equal(failed.status,'failed')
  assert.ok(failed.issues.some(i=>i.path==='shaders/final.fsh'))
  await assert.rejects(iris('iris_export',{revision:failed.revision}),/检查未通过/)
  await iris('iris_save',{path:document.path,content:saved.content,revision:bad.revision})
  const cloned=await iris('iris_create',{pack:'cloned',source:'iris/test'})
  assert.equal(cloned.revision,(await read()).revision)
  await assert.rejects(iris('iris_create',{pack:'cloned'}),/同名/)
  await assert.rejects(iris('iris_create',{pack:'missing',source:'skins/missing'}))
  const ready=await read()
  const result=await iris('iris_export',{revision:ready.revision})
  assert.equal(result.revision,ready.revision)
  assert.equal(result.validation.gameVerified,false)
  assert.match(result.artifact.sha256,/^[a-f0-9]{64}$/)
  await page.getByLabel('搜索文件或选项').fill('phone edited')
  await button('查找源码内容').click()
  await page.getByRole('button',{name:/shaders\/final\.fsh · 第/}).click()
  assert.ok((await iris('iris_search',{query:'phone edited'})).matches.some(m=>m.path==='shaders/final.fsh'&&m.line>1))
  await page.getByLabel('搜索文件或选项').fill('')
  const before=await resources('iris-before-final')
  await button('预览 final').click()
  const gpu=page.locator('canvas[data-shader-rendered="true"]')
  await gpu.waitFor({timeout:25000})
  const sample=await iris('iris_final')
  const hash=createHash('sha256').update(sample.source).digest('hex')
  assert.equal(await gpu.getAttribute('data-shader-source-hash'),hash)
  assert.equal(await gpu.locator('xpath=ancestor::*[@data-source-revision]').getAttribute('data-source-revision'),sample.revision)
  await gpu.scrollIntoViewIfNeeded()
  await page.waitForFunction(()=>{
    const source=document.querySelector('canvas[data-shader-rendered="true"]')
    if(!source)return false
    const canvas=document.createElement('canvas');canvas.width=canvas.height=32
    const ctx=canvas.getContext('2d');ctx.drawImage(source,0,0,32,32)
    return new Set(new Uint32Array(ctx.getImageData(0,0,32,32).data.buffer)).size>12
  },undefined,{timeout:10000})
  const during=await resources('iris-active-final')
  const frame=await gpu.evaluate(c=>c.toDataURL('image/png'))
  await fs.writeFile(path.join(output,'frame.png'),Buffer.from(frame.split(',')[1],'base64'))
  await page.screenshot({path:path.join(output,'final.png')})
  await button('保存示例截图').click()
  await page.getByText('已保存当前 final 示例截图').waitFor()
  assert.ok(await page.getByText('final-'+hash.slice(0,12)+'.png',{exact:true}).isVisible())
  await assert.rejects(iris('iris_capture',{revision:sample.revision,sourceHash:'0'.repeat(64),image:frame}),/其他源码|容量|长度|large/i)
  await button('关闭示例').click()
  await gpu.waitFor({state:'detached'})
  const after=await resources('iris-closed-final')
  const context=await iris('iris_context',{surface:'workspace'})
  assert.equal(context.kind,'shader');assert.equal(context.root,'iris/test')
  assert.equal(context.revision,(await iris('iris_inventory')).revision)
  await button('带入工作台草稿').click()
  await page.locator('.mobile-iris').waitFor({state:'detached'})
  const composer=page.locator('textarea[maxlength="20000"]')
  await composer.waitFor()
  const draft=await composer.inputValue()
  for(const field of ['IRIS SHADER STUDIO','iris/test',context.revision,context.target])assert.ok(draft.includes(field),'草稿缺少 '+field)
  checks.push('光影专用工作台草稿包含目标版本、工程内路径和当前源码修订')
  await fs.writeFile(path.join(output,'resources.json'),JSON.stringify({sha256:hash,revision:sample.revision,pssKiB:[before.totalPssKiB,during.totalPssKiB,after.totalPssKiB]},null,2))
  checks.push('真机模板、源码接管、保存冲突、选项、继承预设、程序开关、撤销、缺失 include、ZIP 修订摘要和当前源实绘 WebGL final')
  console.log(checks)
} finally {
  try {
    await page.evaluate(({rows,id})=>{
      for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}
      const key='modmind.mobile.messages',drafts=localStorage.getItem(key)
      if(id&&drafts)localStorage.setItem(key,JSON.stringify(JSON.parse(drafts).filter(d=>!d.key.startsWith(id+':'))))
    },{rows:prior,id:fixture?.id})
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
