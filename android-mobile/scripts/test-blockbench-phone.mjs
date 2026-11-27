import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {PNG} from 'pngjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'
import {sample as resources} from './b00-device.mjs'

process.env.MODMIND_PACKAGE = 'dev.modmind'
process.env.MODMIND_PHONE_PORT = '19087'
const output = path.resolve(import.meta.dirname, '../test-results/blockbench-phone', String(Date.now()))
await fs.mkdir(output, {recursive:true})
const {page, close} = await phonePage()
const keys = ['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.modelCheckpoints','modmind.mobile.recent-projects']
const prior = await page.evaluate(keys=>keys.map(key=>[key,localStorage.getItem(key)]),keys)
const original = (await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const checks = []
let fixture
try {
  fixture = await rpc('create',{name:'建模真机验证',namespace:'studio_'+Date.now(),kind:'mod'})
  const projectId = fixture.id, file = 'fixture.bbmodel'
  const created = await rpc('models',{operation:'create',projectId,path:file})
  const model = JSON.parse(created.content)
  model.modmind_asset = {author:'fixture',version:1}
  const png = new PNG({width:2,height:2})
  png.data.set(Array.from({length:4},()=>[18,98,166,255]).flat())
  const texture='data:image/png;base64,'+PNG.sync.write(png).toString('base64')
  model.textures=[{id:'0',name:'check.png',uuid:'cfb995e9-d1af-41ef-b530-88025411ce72',source:texture,visible:true}]
  for(const face of Object.values(model.elements[0].faces || {}))face.texture=0
  await rpc('write',{operation:'save',projectId,path:file,content:JSON.stringify(model),revision:created.revision})
  await page.evaluate(id=>{
    localStorage.setItem('modmind.mobile.project',id)
    localStorage.setItem('modmind.mobile.surface','workspace')
  },projectId)
  await page.reload()
  const button = name=>page.getByRole('button',{name,exact:true})
  async function openFile(){
  await button('添加项目内容').click()
  if (!await button('项目文件').isVisible()) await page.getByText('更多工具',{exact:true}).click()
  await button('项目文件').click()
  await page.getByText(file,{exact:true}).first().click()
  }
  await openFile()
  const idleMemory=await resources('blockbench-before')
  await button('打开 Blockbench').click()
  await page.waitForFunction(()=>document.querySelector('.blockbench-editor .primary-button')?.disabled===false, undefined, {timeout:30000})
  const editor = page.frames().find(frame=>frame.url().startsWith('https://studio.modmind.invalid/'))
  assert.ok(editor)
  assert.equal(await editor.evaluate(()=>typeof window.ModMindNative+':'+typeof window.ModMindTransport),'undefined:undefined')
  assert.equal(await editor.evaluate(()=>Cube.all.length),1)
  checks.push('打开实际 5.1.4 编辑器并读取工程模型，子页无原生桥')
  await editor.evaluate(()=>{
    Cube.all[0].select()
    Modes.options.paint.select()
    Texture.all[0].select()
    BarItems.brush_tool.select()
    BarItems.slider_brush_size.setValue(1)
    ColorPanel.set('#df3457')
  })
  const uvIndex=await editor.evaluate(()=>document.querySelector('#panel_selector_bar').__vue__.panels().filter(p=>Condition(p.condition)).findIndex(p=>p.id==='uv'))
  assert.ok(uvIndex>=0)
  await editor.locator('#panel_selector_bar .panel_selector').nth(uvIndex+1).click()
  const frame=editor.locator('#uv_frame')
  try{await frame.waitFor({state:'visible',timeout:3500})}catch(error){
    await page.screenshot({path:path.join(output,'paint-panel.png')})
    console.error('贴图面板',await editor.evaluate(()=>({panel:Object.keys(Interface.Panels.uv),methods:Object.getOwnPropertyNames(Object.getPrototypeOf(Interface.Panels.uv)),nodes:[...document.querySelectorAll('[id*="mobile"],#panel_uv')].map(n=>[n.id,n.clientWidth,n.clientHeight]),width:innerWidth})))
    throw error
  }
  const region=await frame.boundingBox()
  const point={x:region.x+region.width*.25,y:region.y+region.height*.25}
  const touch=await page.context().newCDPSession(page)
  try{
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]})
    await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]})
  }finally{await touch.detach()}
  await editor.waitForFunction(()=>{
    const pixel=Texture.all[0].canvas.getContext('2d').getImageData(0,0,1,1).data
    return pixel[0]===223&&pixel[1]===52&&pixel[2]===87
  },undefined,{timeout:4000})
  const paintingMemory=await resources('blockbench-painting')
  const painted=await editor.evaluate(()=>Array.from(Texture.all[0].canvas.getContext('2d').getImageData(0,0,2,2).data))
  assert.deepEqual(painted,[223,52,87,255,...Array.from(png.data.subarray(4))])
  await button('保存模型').click();await page.getByText('模型已保存',{exact:true}).waitFor()
  const paintSave=await rpc('models',{operation:'read',projectId,path:file})
  assert.deepEqual(Array.from(pixels(JSON.parse(paintSave.content).textures[0].source)),painted)
  await editor.evaluate(()=>{Undo.undo();Modes.options.edit.select()})
  checks.push('真实触屏在 UV 贴图上命中选中像素，三个相邻像素保留；保存后的 PNG 与画布一致')
  await editor.evaluate(()=>{
    const cube = Cube.all[0]
    Undo.initEdit({elements:[cube]})
    cube.name='phone-cube'
    Undo.finishEdit('Rename')
    Undo.undo()
    if(cube.name==='phone-cube')throw Error('撤销失败')
    Undo.redo()
    const group = new Group({name:'phone-group'}).init()
    cube.addTo(group)
    const second = cube.duplicate(); second.name='phone-copy'
    second.faces.north.uv=[1,2,5,8]
    const discarded=second.duplicate()
    discarded.remove()
    if(Cube.all.length!==2)throw Error('删除部件后数量错误')
    const mesh=new Mesh({name:'phone-mesh',vertices:{a:[0,0,0],b:[1,0,0],c:[0,1,0]},faces:{}}).addTo(group).init()
    mesh.faces.front=new MeshFace(mesh,{vertices:['a','b','c'],uv:{a:[0,0],b:[3,0],c:[0,3]}})
    mesh.vertices.b[0]=2
  })
  await button('保存检查点').click()
  await page.getByText('已保留检查点',{exact:true}).waitFor()
  await button('保存模型').click()
  await page.getByText('模型已保存',{exact:true}).waitFor()
  const saved = JSON.parse((await rpc('models',{operation:'read',projectId,path:file})).content)
  assert.ok(saved.elements.some(item=>item.name==='phone-cube'))
  assert.deepEqual(saved.elements.find(item=>item.name==='phone-copy').faces.north.uv,[1,2,5,8])
  const mesh=saved.elements.find(item=>item.name==='phone-mesh'&&item.type==='mesh')
  assert.equal(mesh.vertices.b[0],2)
  assert.equal(mesh.faces.front.vertices.length,3)
  const group=saved.outliner.find(item=>Array.isArray(item.children))
  for(const element of saved.elements)assert.ok(group.children.includes(element.uuid))
  assert.equal(saved.elements.length,3)
  function pixels(data){return PNG.sync.read(Buffer.from(data.split(',')[1],'base64')).data}
  assert.deepEqual(pixels(saved.textures[0].source),png.data)
  assert.ok(JSON.stringify(saved).includes('phone-group'))
  assert.deepEqual(saved.modmind_asset,model.modmind_asset)
  checks.push('编辑器真实撤销/重做、复制、分组、逐面 UV 与网格已保存，原元数据回读一致')
  await page.screenshot({path:path.join(output,'editor.png'),timeout:9000})
  await editor.evaluate(()=>{Mesh.all[0].faces.front.vertices.push('missing-fixture-vertex')})
  await button('保存模型').click()
  await page.getByText(/网格面 front 的顶点引用无效/).waitFor()
  const unchanged=JSON.parse((await rpc('models',{operation:'read',projectId,path:file})).content)
  assert.deepEqual(unchanged,saved)
  await editor.evaluate(()=>{Mesh.all[0].faces.front.vertices.pop()})
  checks.push('非法网格面显示具体引用错误，上一版工程完整保留')
  await page.reload()
  await openFile()
  await button('从检查点继续').click()
  await button('另存副本').waitFor()
  await page.waitForFunction(()=>document.querySelector('.blockbench-editor .primary-button')?.disabled===false)
  await button('另存副本').click()
  await page.getByText('副本已保存到',{exact:false}).waitFor()
  const copyPath=(await page.getByText('副本已保存到',{exact:false}).textContent()).replace(/^副本已保存到\s*/,'')
  const copy=JSON.parse((await rpc('models',{operation:'read',projectId,path:copyPath})).content)
  assert.deepEqual(pixels(copy.textures[0].source),png.data)
  assert.deepEqual(copy.modmind_asset,model.modmind_asset)
  checks.push('旧修订检查点可恢复为独立副本')
  await fs.writeFile(path.join(output,'memory.json'),JSON.stringify({idle:idleMemory.totalPssKiB,painting:paintingMemory.totalPssKiB},null,2))
  console.log(JSON.stringify(checks))
} catch (error) {
  console.error('Studio status:',await page.locator('.blockbench-editor [role="alert"]').allTextContents())
  throw error
} finally {
  try {
    await page.evaluate(rows=>{for(const [key,value] of rows){if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)}},prior)
    await page.reload()
    if (fixture) {
      await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true})
      const entry = (await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id)
      if(entry) await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})
    }
    assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort(),original)
    await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,projectsRetained:original.length},null,2))
  } finally {await close()}
}
