// Real mobile UI and backend, with only Android transport replaced. No online AI calls.
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {createRequire} from 'node:module'
import yazl from 'yazl'
const mobile=path.resolve(import.meta.dirname,'..'),require=createRequire(path.resolve(mobile,'../package.json')),{chromium}=require('playwright'),{startMobileServer}=await import('../dist/runtime/server.mjs')
const output=path.join(mobile,'test-results/recovery-browser');await fs.mkdir(output,{recursive:true});const data=await fs.mkdtemp(path.join(output,'data-')),token='b'.repeat(64)
const backend=await startMobileServer({root:data,runtime:path.join(mobile,'dist/runtime'),gradleHome:data+'/gradle',token,port:20218})
const call=async(action,input)=>{const response=await fetch('http://127.0.0.1:20218/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':token},body:JSON.stringify({action,input})});const value=await response.json();if(!response.ok)throw Error(value.error?.message||'RPC failed');return value}
const project=await call('create',{name:'恢复交互验证',namespace:'recovery_ui',kind:'modpack'})
await call('ai',{operation:'create',projectId:project.id,surface:'workspace'})
const web=http.createServer(async(req,res)=>{try{const relative=decodeURIComponent(new URL(req.url,'http://localhost').pathname).slice(1)||'index.html',file=path.resolve(mobile,'dist/web',relative);if(!file.startsWith(path.resolve(mobile,'dist/web')+path.sep))throw Error('path');res.setHeader('Content-Type',/\.js$/.test(file)?'text/javascript':/\.css$/.test(file)?'text/css':/\.png$/.test(file)?'image/png':'text/html');res.end(await fs.readFile(file))}catch{res.writeHead(404);res.end()}});await new Promise(resolve=>web.listen(20219,'127.0.0.1',resolve))
const browser=await chromium.launch({headless:true}),context=await browser.newContext({viewport:{width:360,height:764},isMobile:true,hasTouch:true,deviceScaleFactor:1}),page=await context.newPage(),errors=[],checks=[]
page.setDefaultTimeout(10000);page.on('pageerror',e=>errors.push(e.message))
const button=name=>page.getByRole('button',{name,exact:true}),pass=name=>{checks.push(name);console.log('PASS '+name)},shot=async name=>{await page.waitForFunction(()=>!document.querySelector('dialog[data-exiting="true"]')&&[...document.querySelectorAll('dialog[open] .sheet-surface')].every(e=>{const m=getComputedStyle(e).transform;return m==='none'||Math.abs(new DOMMatrix(m).m42)<.2&&Math.abs(new DOMMatrix(m).m41)<.2}));await page.screenshot({path:path.join(output,name+'.png')})}
const dialogButton=name=>page.getByRole('alertdialog').getByRole('button',{name,exact:true})
const editorState=editor=>editor.evaluate(element=>{
  const state=element.cmTile.root.view.state
  return {text:state.doc.toString(),anchor:state.selection.main.anchor,head:state.selection.main.head}
})
const replaceEditor=async(editor,value)=>{
  await editor.press('Control+a')
  await page.keyboard.insertText(value)
  assert.equal((await editorState(editor)).text,value)
}
const imageData = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aC1sAAAAASUVORK5CYII='
let cancelPick = true, cancelDataPack = true
let savedArtifact
const postAsset=async(params,body)=>{
  const response=await fetch('http://127.0.0.1:20218/project-asset?'+new URLSearchParams(params),{method:'POST',headers:{'x-modmind-token':token},body})
  const value=await response.json();if(!response.ok)throw Error(value.error.message);return value
}
await page.exposeFunction('__androidFixture',async(method,input)=>{
  if(method==='rpc')return call(input.action,input.input)
  if(['connect','environment'].includes(method))return {connected:true,bundled:true,version:'fixture'}
  if(method==='previewAsset')return {dataUrl:'data:image/png;base64,'+imageData,width:1,height:1}
  if(method==='pickProject'){
    const zip=new yazl.ZipFile(),files=[{
      path:'config/empty.txt',fileSize:0,downloads:['https://cdn.modrinth.com/modmind-ui-fixture'],
      hashes:{sha1:'0'.repeat(40),sha512:createHash('sha512').digest('hex')}
    }]
    zip.addBuffer(Buffer.from(JSON.stringify({formatVersion:1,game:'minecraft',versionId:'ui',name:'导入界面验收',dependencies:{minecraft:'1.21.1'},files})),'modrinth.index.json')
    zip.end()
    const chunks=[];for await(const chunk of zip.outputStream)chunks.push(chunk)
    const response=await fetch('http://127.0.0.1:20218/import-project?name=browser-fixture.mrpack',{method:'POST',headers:{'x-modmind-token':token},body:Buffer.concat(chunks)})
    const result=await response.json();if(!response.ok)throw Error(result.error.message);return result
  }
  if(method==='export'){
    const response=await fetch(`http://127.0.0.1:20218/artifact/${input.artifactId}`,{headers:{'x-modmind-token':token}})
    if(!response.ok)throw Error('Artifact download failed')
    savedArtifact={id:input.artifactId,sha256:createHash('sha256').update(Buffer.from(await response.arrayBuffer())).digest('hex')}
    return {location:'下载/ModMind'}
  }
  if(method==='pickAsset'){
    if(cancelPick){cancelPick=false;return {}}
    const bytes=Buffer.from(imageData,'base64')
    const staged=await postAsset({projectId:input.projectId,directory:input.directory,name:'test-texture.png'},bytes)
    return postAsset({ticket:staged.ticket,bytes:String(bytes.length)})
  }
  if(method==='pickDataPack'){
    if(cancelDataPack){cancelDataPack=false;return {}}
    const zip=new yazl.ZipFile()
    zip.addBuffer(Buffer.from('{"pack":{"pack_format":48,"description":"Browser fixture"}}'),'pack.mcmeta')
    zip.addBuffer(Buffer.from('say imported'),'data/recovery_ui/function/imported.mcfunction')
    zip.end()
    const chunks=[]
    for await (const chunk of zip.outputStream) chunks.push(chunk)
    const bytes=Buffer.concat(chunks)
    const staged=await postAsset({projectId:input.projectId,dataPack:'1',name:'browser-import.zip'},bytes)
    return postAsset({ticket:staged.ticket,bytes:String(bytes.length)})
  }
  return {}
})
await page.addInitScript(()=>{window.ModMindNative={invoke(id,method,input){void window.__androidFixture(method,JSON.parse(input)).then(value=>window.__modmindReply(id,{ok:true,value}),error=>window.__modmindReply(id,{ok:false,error:{message:error.message}}))}}})
try{
 if(process.argv.includes('--tabs')){
  await page.setViewportSize({width:320,height:716})
  const first='first.js',second='second.js'
  const source=Array.from({length:140},(_,index)=>'const row'+index+' = '+index+';').join('\n')
  const openTools=async()=>{
    await button('添加项目内容').click()
    await button('项目文件').click()
  }
  for(const file of [first,second])await call('write',{operation:'save',projectId:project.id,path:file,content:source,revision:null})
  await page.goto('http://127.0.0.1:20219')
  await openTools()
  await page.locator('button.file-row').filter({has:page.getByText(first,{exact:true})}).click()
  const editor=page.locator('.cm-content')
  await editor.waitFor()
  await button('返回文件列表').click()
  await page.locator('button.file-row').filter({has:page.getByText(second,{exact:true})}).click()
  await button('打开标签 '+first).click()
  await page.getByText('已保存',{exact:true}).waitFor()
  const dirty=source+'\n// 本地草稿'
  await replaceEditor(editor,dirty)
  await editor.evaluate(element=>{
    const view=element.cmTile.root.view
    view.dispatch({selection:{anchor:0,head:view.state.doc.line(1).to}})
  })
  const selected=await editorState(editor)
  assert.deepEqual([selected.anchor,selected.head],[0,'const row0 = 0;'.length])
  await page.locator('.cm-scroller').evaluate(element=>{element.scrollTop=360})
  const scroll=await page.locator('.cm-scroller').evaluate(element=>element.scrollTop)
  assert.ok(scroll>200)
  await button('打开标签 '+second).click()
  await page.getByText('已保存',{exact:true}).waitFor()
  assert.equal((await call('query',{operation:'read',projectId:project.id,path:second})).content,source)
  await button('打开标签 '+first).click()
  await page.getByText('有未保存修改',{exact:true}).waitFor()
  await page.waitForFunction(top=>Math.abs((document.querySelector('.cm-scroller')?.scrollTop??0)-top)<5,scroll)
  const restored=await editorState(editor)
  assert.equal(restored.text,dirty)
  assert.deepEqual([restored.anchor,restored.head],[selected.anchor,selected.head])
  await shot('editor-tabs-320')
  await editor.press('Backspace')
  assert.equal((await editorState(editor)).text,dirty.replace('const row0 = 0;',''))
  await button('关闭标签 '+first).click()
  assert.equal(await button('打开标签 '+first).count(),0)
  await page.reload()
  await openTools()
  await button('打开标签 '+second).waitFor()
  await page.locator('button.file-row').filter({has:page.getByText(first,{exact:true})}).click()
  await page.getByText('已恢复本机草稿',{exact:true}).waitFor()
  await editor.press('Control+End')
  assert.match(await editor.textContent(),/本地草稿/)
  await button('保存').click()
  await page.getByText('已保存',{exact:true}).waitFor()
  assert.equal((await call('query',{operation:'read',projectId:project.id,path:first})).content,dirty.replace('const row0 = 0;',''))
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
  assert.deepEqual(errors,[])
  pass('Files switch with selection, scroll and draft; closing and reopening restores unsaved contents and saves to the correct file')
  await fs.writeFile(path.join(output,'tabs.json'),JSON.stringify({checks,errors},null,2))
 }else if(process.argv.includes('--languages')){
  await page.setViewportSize({width:320,height:716})
  const sources=[
    ['editor.gradle','def version = "1.21.1"','def'],
    ['editor.gradle.kts','val target = "1.21.1"','val'],
    ['editor.toml','version = "1.21.1"','"1.21.1"'],
    ['editor.properties','version=1.21.1','version'],
    ['editor.js','const value = "示例"','const'],
    ['editor.yaml','target: "1.21.1"','"1.21.1"'],
    ['editor.mcmeta','{"pack":{"pack_format":34}}','34']
  ]
  for(const [file,content] of sources)await call('write',{operation:'save',projectId:project.id,path:file,content,revision:null})
  await page.goto('http://127.0.0.1:20219')
  await button('添加项目内容').click()
  await button('项目文件').click()
  for(const [file,,token] of sources){
    await page.locator('button.file-row').filter({has:page.getByText(file,{exact:true})}).click()
    await page.locator('.cm-content .cm-line span').filter({hasText:token}).first().waitFor()
    if(file==='editor.js'){
      const editor=page.locator('.cm-content')
      await replaceEditor(editor,'const = ;')
      await page.locator('.cm-lintRange-error').first().waitFor()
      await shot('language-syntax-320')
      await replaceEditor(editor,'const value = "离线";')
      await page.locator('.cm-lintRange-error').first().waitFor({state:'detached'})
      await button('保存').click()
      await page.getByText('已保存',{exact:true}).waitFor()
      assert.equal((await call('query',{operation:'read',projectId:project.id,path:file})).content,'const value = "离线";')
    }
    await page.evaluate(()=>window.__modmindBack())
    await page.getByLabel('文件列表操作').waitFor()
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),320)
  assert.deepEqual(errors,[])
  pass('320px editor highlights Gradle/Groovy, Kotlin, TOML, properties, JavaScript, YAML and pack metadata; syntax errors clear after repair and Unicode survives save')
  await fs.writeFile(path.join(output,'languages.json'),JSON.stringify({checks,errors},null,2))
 }else{
 await page.goto('http://127.0.0.1:20219');await button('添加项目内容').click();await button('项目文件').click();await page.getByLabel('文件列表操作').click();await button('新建文件夹').click();await page.getByLabel('文件夹名称').fill('notes');await page.locator('.prompt-dialog').getByRole('button',{name:'创建文件夹',exact:true}).click();await page.getByLabel('目录操作 notes').waitFor()
 await page.getByLabel('目录操作 notes').click();await button('移动或重命名目录').click();await page.getByLabel('新项目相对路径').fill('notes-renamed');await page.locator('.prompt-dialog').getByRole('button',{name:'移动目录',exact:true}).click();await page.getByLabel('目录操作 notes-renamed').waitFor()
 await page.getByLabel('目录操作 notes-renamed').click();await button('回收目录').click();await dialogButton('回收目录').click();await page.getByLabel('目录操作 notes-renamed').waitFor({state:'detached'})
 await page.getByLabel('文件列表操作').click();await button('文件回收站').click();await button('恢复 notes-renamed').click();await page.getByText('没有回收的文件或目录',{exact:true}).waitFor();await button('返回文件').click();await page.getByLabel('目录操作 notes-renamed').waitFor();pass('touch-sized directory menus create, rename, recycle and restore through real services')
 await page.setViewportSize({width:320,height:716})
 await page.getByRole('button',{name:/^notes-renamed$/}).click()
 const chooseAsset=async()=>{await page.getByLabel('文件列表操作').click();await button('导入文件').click();await page.locator('[aria-label="文件列表操作"][aria-busy="false"]').waitFor()}
 await chooseAsset();assert.equal(await page.getByText(/已导入 test-texture/).count(),0)
 await chooseAsset();await page.getByText('已导入 test-texture.png',{exact:true}).waitFor()
 await chooseAsset();await page.getByRole('alert').filter({hasText:'已有同名文件'}).waitFor();await button('关闭错误').click()
 await page.getByRole('button',{name:/^test-texture.png/}).click()
 const preview=page.getByRole('img',{name:'test-texture.png',exact:true})
 await preview.waitFor();assert.ok(await preview.evaluate(img=>img.complete&&img.naturalWidth===1))
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 await shot('asset-preview-320')
 await page.evaluate(()=>window.__modmindBack());await page.getByLabel('文件列表操作').waitFor()
 await page.evaluate(()=>window.__modmindBack());await button('项目文件').waitFor()
 await page.setViewportSize({width:360,height:764})
 pass('asset picker cancellation, import into current directory, conflict, preview, and Back at 320px')
 await button('新建文件').click();await page.getByLabel('文件名或相对路径').fill('notes.zs');await page.locator('.prompt-dialog').getByRole('button',{name:'打开编辑',exact:true}).click();await page.locator('.cm-content').fill('val mobile = 1;');await button('保存').click();await page.getByText('已保存',{exact:true}).waitFor()
 await page.setViewportSize({width:320,height:716})
 await page.locator('.cm-content').press('Home');await page.locator('.cm-content').press('Shift+End')
 await page.getByLabel('文件操作',{exact:true}).click();await button('引用选区').click()
 const reference=page.locator('.composer-reference');await reference.locator('summary').waitFor()
 await reference.locator('summary').click();await reference.getByText(/val mobile = 1;/).waitFor()
 await shot('composer-reference-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 await page.reload();await button('移除引用 notes.zs').click();await reference.waitFor({state:'detached'})
 await button('添加项目内容').click();await button('项目文件').click();await page.getByRole('button',{name:/^notes\.zs/}).click()
 pass('saved selection preview is visible at 320px, persisted in the correct draft and removable')
 await page.getByLabel('文件操作',{exact:true}).click();await button('移除文件').click();await dialogButton('移除文件').click();await page.getByLabel('文件列表操作').waitFor();await page.getByLabel('文件列表操作').click();await button('文件回收站').click();await shot('file-recycle-light')
 await button('恢复 notes.zs').click();await page.getByText('没有回收的文件或目录',{exact:true}).waitFor();await button('返回文件').click();assert.equal((await call('query',{operation:'read',projectId:project.id,path:'notes.zs'})).content,'val mobile = 1;');pass('editing and deleting a .zs file reaches a visible recovery path and restores original bytes')
 await button('关闭项目文件').click();await button('添加项目内容').click();await button('导出整合包').click()
 const exportVersion=page.getByLabel('导出版本',{exact:true}),exportSummary=page.getByLabel('整合包简介',{exact:true})
 await exportVersion.fill('invalid');await button('生成整合包').click();await page.getByRole('alert').filter({hasText:'版本号须使用'}).waitFor();assert.equal(await exportVersion.inputValue(),'invalid')
 await exportVersion.fill('1.4.2');await exportSummary.fill('窄屏导出简介');await button('生成整合包').click()
 await page.getByText('recovery_ui-1.4.2.mrpack',{exact:true}).waitFor();assert.equal(await exportVersion.inputValue(),'1.4.3')
 await button('生成整合包').click();await page.getByText('recovery_ui-1.4.3.mrpack',{exact:true}).waitFor()
 const releases=await call('query',{operation:'pack_exports',projectId:project.id});assert.deepEqual(releases.artifacts.map(value=>value.release.version),['1.4.3','1.4.2'])
 assert.equal(releases.artifacts[1].release.summary,'窄屏导出简介');assert.equal(await exportVersion.inputValue(),'1.4.4')
 await shot('pack-release-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth));pass('versioned pack generation distinguishes failed versions, current output and older downloads at 320px')
 const oldArtifact=page.locator('.artifact-result').filter({hasText:'recovery_ui-1.4.2.mrpack'})
 await oldArtifact.getByRole('button',{name:'导出',exact:true}).click();await oldArtifact.getByRole('status').filter({hasText:'已导出到'}).waitFor()
 assert.deepEqual(savedArtifact,{id:releases.artifacts[1].id,sha256:releases.artifacts[1].sha256})
 await button('新建模块').click();await page.getByLabel('模组名称').fill('窄屏模块');await page.getByLabel('模组标识').fill('narrow_module');await button('创建模块').click()
 await page.getByLabel('窄屏模块的运行侧别').selectOption('client')
 await page.waitForFunction(()=>document.querySelector('select[aria-label="窄屏模块的运行侧别"]')?.value==='client')
 await shot('pack-modules-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 await button('源码').click();await page.getByRole('button',{name:/modules\/narrow_module/}).waitFor()
 await button('关闭导出整合包').click();pass('module creation, side selection and source navigation fit 320px')
 await button('添加项目内容').click();await button('数据包').click()
 await page.getByText('新建数据包',{exact:true}).click();await page.getByLabel('数据包名称').fill('browser_pack');await button('创建数据包').click()
 await page.getByText('添加条目',{exact:true}).click();await page.getByLabel('条目标识').fill('new_recipe');await button('创建条目').click()
 await page.getByLabel('产物数量').waitFor();await button('返回条目').click()
 const packRoot='overrides/datapacks/browser_pack',recipePath='data/recovery_ui/recipe/new_recipe.json'
 const readPack=path=>call('project',{operation:'data_pack_read',projectId:project.id,root:packRoot,path})
 const savePack=(doc,content)=>call('project',{operation:'data_pack_save',projectId:project.id,root:packRoot,path:doc.path,baseline:doc.baseline,content:JSON.stringify(content)})
 const recipe=await readPack(recipePath),recipeSource=JSON.parse(recipe.content)
 await savePack(recipe,{...recipeSource,group:'retained',result:{...recipeSource.result,components:{'minecraft:custom_name':'Example'}}})
 await button('recovery_ui:recipe/new_recipe').click()
 await page.getByLabel('材料（每行一项）').fill('#minecraft:logs');await page.getByLabel('产物数量').fill('2');await button('保存').click()
 await page.getByText('已保存',{exact:true}).waitFor();await shot('data-pack-form-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 const updated=await readPack(recipePath),updatedSource=JSON.parse(updated.content)
 assert.deepEqual(updatedSource.ingredients,[{tag:'minecraft:logs'}]);assert.equal(updatedSource.result.count,2)
 assert.equal(updatedSource.group,'retained');assert.deepEqual(updatedSource.result.components,{'minecraft:custom_name':'Example'})
 await savePack(updated,{...updatedSource,group:'external'})
 await page.getByLabel('产物数量').fill('3');await button('保存').click();await page.getByRole('alert').getByText(/文件已被其他操作修改/).waitFor()
 assert.equal(await page.getByLabel('产物数量').inputValue(),'3')
 await button('返回条目').click();await dialogButton('继续编辑').click();assert.equal(await page.getByLabel('产物数量').inputValue(),'3')
 await button('返回条目').click();await dialogButton('放弃修改').click()
 pass('the data pack form preserves unedited JSON, rejects stale writes and protects unsaved input at 320px')
 await button('校验').click()
 await page.getByText('有待游戏验证的内容 · 1 个条目',{exact:true}).waitFor();await button('生成 ZIP').click();await button('分享').waitFor()
 await shot('data-pack-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 await button('导入数据包 ZIP').click()
 await page.getByText('有待游戏验证的内容 · 1 个条目',{exact:true}).waitFor()
 await button('导入数据包 ZIP').click()
 await page.getByRole('button',{name:'recovery_ui:function/imported',exact:true}).waitFor()
 await shot('data-pack-import-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 pass('data pack creation, validation, ZIP export and picker import work at 320px')
 const makeEntry=(kind,entry)=>call('project',{operation:'data_pack_entry',projectId:project.id,root:packRoot,kind,namespace:'recovery_ui',entry})
 const shaped=await makeEntry('recipe-shaped','grid'),tag=await makeEntry('item-tag','items'),loot=await makeEntry('loot-block','drop')
 await page.getByLabel('切换数据包').selectOption(packRoot)
 await button(shaped.id).click();await page.getByLabel('材料 1',{exact:true}).fill('minecraft:oak_planks');await button('保存').click()
 await page.getByText('已保存',{exact:true}).waitFor();assert.deepEqual(JSON.parse((await readPack(shaped.path)).content).key.A,{item:'minecraft:oak_planks'})
 await button('返回条目').click();await button(tag.id).click()
 const tagValues=page.getByLabel('标签条目（每行一条）')
 await tagValues.fill('Bad Namespace');await button('保存').click();await page.getByRole('alert').waitFor()
 assert.equal(await tagValues.inputValue(),'Bad Namespace')
 await tagValues.fill('minecraft:dirt\n#minecraft:logs')
 await page.getByLabel('覆盖同名标签').check();await button('保存').click();await page.getByText('已保存',{exact:true}).waitFor()
 assert.deepEqual(JSON.parse((await readPack(tag.path)).content),{replace:true,values:['minecraft:dirt','#minecraft:logs']})
 await button('返回条目').click();await button(loot.id).click();await page.getByLabel('掉落物 ID').fill('minecraft:diamond');await button('保存').click()
 await page.getByText('已保存',{exact:true}).waitFor();const drop=await readPack(loot.path),dropSource=JSON.parse(drop.content)
 assert.equal(dropSource.pools[0].entries[0].name,'minecraft:diamond');assert.equal(dropSource.pools[0].conditions[0].condition,'minecraft:survives_explosion')
 await savePack(drop,{...dropSource,pools:[...dropSource.pools,...dropSource.pools]})
 await button('返回条目').click();await button(loot.id).click();await page.getByText('drop.json',{exact:true}).waitFor();await button('关闭项目文件').click()
 pass('shaped recipes, tags and simple loot round trip; complex loot opens intact in the source editor')
 const searchPath='jump.txt', searchText=Array.from({length:160},(_,i)=>i===119?'needle-location':'line '+i).join('\n')
 const searched=await call('write',{operation:'save',projectId:project.id,path:searchPath,content:searchText,revision:null})
 await button('添加项目内容').click();await button('项目文件').click()
 await page.getByLabel('筛选已载入文件').fill('needle-location');await button('搜索项目内容').click()
 const searchResult=page.getByRole('button',{name:/jump\.txt:120/})
 await searchResult.waitFor()
 await call('write',{operation:'save',projectId:project.id,path:searchPath,content:'new first line\n'+searchText,revision:searched.revision})
 await searchResult.click()
 await page.locator('.cm-activeLine').getByText('needle-location',{exact:true}).waitFor()
 assert.equal(await page.locator('.cm-activeLineGutter').textContent(),'121')
 await button('关闭项目文件').click();pass('search opens the current matching line after the file changes')
 await button('添加项目内容').click();await button('原版物品').click()
 await page.getByLabel('搜索原版物品').fill('minecraft:iron_sword')
 await page.getByLabel('物品类型').selectOption('sword')
 await page.getByText('minecraft:iron_sword',{exact:true}).waitFor()
 await page.getByText('剑 · 堆叠 1 · 耐久 250',{exact:true}).waitFor()
 await shot('item-catalog-320')
 await page.getByLabel('物品类型').selectOption('')
 await page.getByLabel('搜索原版物品').fill('mace')
 await page.getByText('minecraft:mace',{exact:true}).waitFor()
 await page.getByLabel('原版目录版本').selectOption('1.20.1')
 await page.getByText('没有匹配的物品',{exact:true}).waitFor()
 await page.getByLabel('搜索原版物品').fill('')
 await button('下一页').click()
 await button('上一页').waitFor()
 await button('关闭原版物品').click()
 pass('bundled vanilla catalog uses the project version, filters at 320px and updates the results on version changes')
 await button('对话历史').click()
 await button('对话操作 新的对话').click();await button('重命名').click()
 await page.getByLabel('对话名称').fill('本地制作记录');await button('保存名称').click()
 const conversationMenu=()=>button('对话操作 本地制作记录').click()
 await conversationMenu();await button('置顶').click();await page.getByLabel('已置顶',{exact:true}).waitFor()
 await conversationMenu();await button('归档').click();await page.getByText('还没有对话',{exact:true}).waitFor()
 assert.equal((await call('ai',{operation:'list',projectId:project.id,surface:'workspace'})).total,1)
 await button('已归档').click();await conversationMenu();await shot('conversation-archived-320')
 assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 await button('恢复对话').click();await page.getByText('还没有归档对话',{exact:true}).waitFor()
 await button('最近').click();await conversationMenu();await button('删除对话 本地制作记录').click()
 await dialogButton('删除对话').click();await page.getByText('还没有对话',{exact:true}).waitFor()
 assert.equal((await call('ai',{operation:'list',projectId:project.id,surface:'workspace'})).total,0)
 await shot('conversation-capacity');await button('关闭对话').click();pass('rename, pin, archive, restore and delete conversations work at 320px and preserve capacity accounting')
 await page.setViewportSize({width:360,height:764})
 await button('切换项目').click();await button('管理项目 '+project.name).click();await button('创建恢复点').click();await page.getByText('手动恢复点',{exact:true}).waitFor();await shot('recovery-manager-light')
 await button('删除项目').click();await dialogButton('移入回收站').click();await button('新建项目').waitFor();await button('切换项目').click();await button('设置').click();await button('项目回收站').click();await button('恢复 '+project.name).waitFor();await shot('project-recycle-light');await button('恢复 '+project.name).click();await page.getByText('没有回收的项目',{exact:true}).waitFor();await button('关闭项目回收站').click();await button('切换项目').click();await button(project.name).click();pass('project deletion remains recoverable even when the active list becomes empty')
 const settings=await call('settings',{operation:'read'});await call('settings',{operation:'save',patch:{theme:'dark'},revision:settings.revision});await page.emulateMedia({reducedMotion:'reduce'});await page.reload();await button('添加项目内容').click();await button('项目文件').click();await page.getByLabel('文件列表操作').click();await button('文件回收站').click();await shot('recycle-dark-reduced')
 await page.evaluate(()=>window.__modmindBack());await page.getByLabel('文件列表操作').waitFor();assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth));pass('dark theme and reduced motion retain narrow layout and system-back navigation')
 await button('关闭项目文件').click();await page.setViewportSize({width:320,height:716});await button('切换项目').click();await button('导入完整项目').click()
 const online=page.getByRole('checkbox',{name:/联网获取/}),importName=page.getByLabel('导入项目名称',{exact:true})
 assert.equal(await online.isChecked(),false);await online.check();await importName.fill('保留重试草稿');await button('导入并打开').click()
 await page.getByRole('alert').filter({hasText:'空文件的校验值与清单不符'}).waitFor()
 assert.equal((await call('query',{operation:'projects'})).projects.length,1)
 await page.reload();await online.waitFor();assert.equal(await online.isChecked(),true);assert.equal(await importName.inputValue(),'保留重试草稿')
 await shot('mrpack-import-320');assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth===innerWidth))
 await online.uncheck();await button('导入并打开').click();await page.getByLabel('当前项目').getByText('保留重试草稿',{exact:true}).waitFor()
 const restored=(await call('query',{operation:'projects'})).projects.find(value=>value.name==='保留重试草稿')
 assert.equal((await call('query',{operation:'pack',projectId:restored.id})).source.unresolvedDependencies,1)
 pass('mrpack import defaults to offline, retains a failed online draft across reload and permits a local retry at 320px')
 assert.deepEqual(errors,[]);await fs.writeFile(path.join(output,'ui.json'),JSON.stringify({checks,errors,viewports:['360x764','320x716'],scope:'Chromium and real local services; Android bridge substituted',at:new Date().toISOString()},null,2))
 }
}finally{await browser.close();backend.server.closeAllConnections();await new Promise(resolve=>backend.server.close(resolve));web.closeAllConnections();await new Promise(resolve=>web.close(resolve))}
