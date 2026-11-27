import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import {ZipFile} from 'yazl'
import {PNG} from 'pngjs'
import {chromium} from 'playwright'
import {tapNode} from './phone-publishing-account.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import {removePhoneFixtureArtifacts} from './phone-fixture-artifacts.mjs'

process.env.MODMIND_PACKAGE='dev.modmind';process.env.MODMIND_PHONE_PORT='19087'
const output=path.resolve(import.meta.dirname,'../test-results/developer-phone',String(Date.now()))
await fs.mkdir(output,{recursive:true})
const sha=data=>createHash('sha256').update(data).digest('hex')
const manifest={format:'modmind-feature',apiVersion:2,hostVersion:'1.5.0-plugintest',id:'tiny-tool',name:'只读演示',version:'1.0.0',main:'main.cjs',renderer:'renderer.js',style:'renderer.css',files:{}}
manifest.views=[{id:'draft',label:'草稿测试页',component:'DraftPage',icon:'File'}]
manifest.actions=[{id:'count',handler:'count',permission:'read',projectRequired:false,inputSchema:{type:'object',additionalProperties:false,required:['text'],properties:{text:{type:'string'}}}}]
manifest.tools=[{name:'modmind_tiny_count',action:'count',description:'本机只读计数'}]
const zip=new ZipFile()
for(const [file,data] of Object.entries({'main.cjs':'exports.activate=()=>({actions:{count:input=>({count:Array.from(input.text).length})}})','renderer.js':"window.__modmindRegisterFeature('tiny-tool',{DraftPage:props=>window.__modmindFeatureHost.React.createElement('button',{onClick:()=>props.sendToWorkbench('请核对本机扩展草稿')},'提交扩展草稿')})" ,'renderer.css':'.page{color:inherit}','assets/icon.txt':'preserved'})){
  const bytes=Buffer.from(data);manifest.files[file]=sha(bytes);zip.addBuffer(bytes,file)
}
const image=new PNG({width:1,height:1});image.data.set([10,20,30,255])
const originalImage=PNG.sync.write(image);manifest.files['assets/icon.png']=sha(originalImage);zip.addBuffer(originalImage,'assets/icon.png')
image.data.set([35,170,90,127]);const changedImage=PNG.sync.write(image)
zip.addBuffer(Buffer.from(JSON.stringify(manifest)),'manifest.json');zip.end()
const chunks=[];for await(const chunk of zip.outputStream)chunks.push(chunk)
const archive=Buffer.concat(chunks),headers={'x-modmind-token':phoneToken()}
const {page,close}=await phonePage(),button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects','modmind.mobile.extension-drafts','modmind.mobile.messages']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort(),before=await ids(),checks=[]
let fixture,ownedInstall,sessionFile,ownsStatistics=false
try{
  const statistics=()=>rpc('settings',{operation:'contribution_preview'})
  if(!(await statistics()).enabled){
    await button('切换项目').click();await button('设置').click();await button('关于与诊断').click()
    await page.getByText('贡献统计预览',{exact:true}).click()
    await button('开启本机统计').click();await button('取消').click();assert.equal((await statistics()).enabled,false)
    await button('开启本机统计').click();await button('开启预览').click()
    await button('停止统计并清空').waitFor();ownsStatistics=true
  }
  fixture=await rpc('create',{kind:'mod',name:'扩展预检',namespace:'dev_'+Date.now()})
  if(ownsStatistics){
    await button('刷新统计').click();await page.getByText(/创建项目 · 已返回 · .* · 1 次/).waitFor()
    const stats=await statistics(),row=stats.days.flatMap(day=>day.metrics).find(metric=>metric.feature==='project.create')
    assert.equal(row.count,1);assert.deepEqual(Object.keys(row).sort(),['count','duration','feature','outcome'])
    assert.ok(!JSON.stringify(stats).includes(fixture.id)&&!JSON.stringify(stats).includes(fixture.name))
    await button('停止统计并清空').click();await button('停止并清空').click()
    await button('开启本机统计').waitFor();assert.deepEqual(await statistics(),{enabled:false,days:[]})
    ownsStatistics=false;await button('关闭设置').click()
    checks.push('贡献预览默认关闭、同意或取消、真实操作聚合和确认停止后清空，报告没有工程标识与正文')
  }
  const projectId=fixture.id,op=(operation,extra={})=>rpc('project',{projectId,operation,...extra})
  const url='http://127.0.0.1:19087/project-asset?',source='fixture.mmfeature'
  async function stage(name,data){
    const staged=await fetch(url+new URLSearchParams({projectId,name}),{method:'POST',body:data,headers})
    assert.ok(staged.ok,await staged.clone().text());const {ticket}=await staged.json()
    const placed=await fetch(url+new URLSearchParams({ticket,bytes:String(data.length)}),{method:'POST',headers});assert.ok(placed.ok)
  }
  await stage(source,archive);await stage('replacement.png',changedImage)
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId);await page.reload()
  async function open(){
    await button('添加项目内容').click();if(!await button('扩展开发').isVisible())await page.getByText('更多工具',{exact:true}).click()
    await button('扩展开发').click()
  }
  await open()
  await page.getByLabel('扩展类型').selectOption('studio');await page.getByLabel('扩展名称').fill('本地文稿');await page.getByLabel('包标识').fill('phone-notes')
  await button('创建开发工程').click();await page.getByLabel('名称',{exact:true}).waitFor()
  const target={extension:'phone-notes',path:'manifest.json'}
  const originalManifest=await op('developer_read',target)
  await page.getByText('开发会话与恢复点',{exact:true}).click()
  await button('保存文件恢复点').click();await page.getByText('已保存文件恢复点',{exact:true}).waitFor()
  await page.getByLabel('名称',{exact:true}).fill('临时开发修改')
  await button('保存开发文件').click();await page.getByText('开发文件已保存',{exact:true}).waitFor()
  await page.reload();await open();await page.getByLabel('打开扩展工程').selectOption('phone-notes')
  await page.getByText('开发会话与恢复点',{exact:true}).click()
  await button('从恢复点撤销').click();await button('取消').click()
  assert.equal(JSON.parse((await op('developer_read',target)).content).name,'临时开发修改')
  await button('从恢复点撤销').click();await button('恢复文件').click()
  await page.getByText('已恢复开发文件',{exact:true}).waitFor()
  assert.equal((await op('developer_read',target)).revision,originalManifest.revision)
  await button('加入工作台草稿').click()
  await page.waitForFunction(hash=>Array.from(document.querySelectorAll('textarea')).some(el=>el.value.includes(hash)),originalManifest.revision)
  await open();await page.getByLabel('打开扩展工程').selectOption('phone-notes')
  checks.push('扩展文件恢复点跨重开恢复，实际取消后保留修改，确认后按原 SHA 撤销；加入草稿包含扩展、文件、源码修订')
  await page.getByLabel('工作台指令',{exact:true}).fill('仅处理本工程文稿，先查看源文件。')
  await page.getByLabel('标题',{exact:true}).first().fill('本机文稿标题')
  await page.getByLabel('名称',{exact:true}).fill('文稿二版');
  await button('清单源码').click()
  assert.ok((await page.getByLabel('文件内容',{exact:true}).innerText()).includes('文稿二版'))
  await button('清单表单').click();await button('保存开发文件').click();await page.getByText('开发文件已保存',{exact:true}).waitFor()
  const saved=await op('developer_read',target),parsed=JSON.parse(saved.content)
  assert.equal(parsed.name,'文稿二版');assert.ok(parsed.studios[0].creation.fields.length);assert.equal(parsed.studios[0].ai.workbench.instructions,'仅处理本工程文稿，先查看源文件。');assert.equal(parsed.studios[0].creation.fields[0].title,'本机文稿标题')
  const broken=structuredClone(parsed);broken.studios[0].creation.fields[0].type='invalid'
  await assert.rejects(op('developer_write',{...target,revision:saved.revision,content:JSON.stringify(broken)}),/清单字段无效/)
  const main={extension:target.extension,path:'main.ts'},validSource=await op('developer_read',main)
  const wrong=await op('developer_write',{...main,revision:validSource.revision,content:validSource.content+'\nconst invalidFixture: number = "word"\n'})
  await button('检查类型并构建扩展包').click()
  await page.getByRole('alert').filter({hasText:/main\.ts:\d+/}).waitFor({timeout:80000})
  await op('developer_write',{...main,revision:wrong.revision,content:validSource.content})
  await button('检查类型并构建扩展包').click()
  const compiledCard=page.locator('.developer-studio [data-artifact-id]')
  await compiledCard.waitFor({timeout:80000})
  const compiledResponse=await fetch('http://127.0.0.1:19087/artifact/'+await compiledCard.getAttribute('data-artifact-id'),{headers})
  assert.ok(compiledResponse.ok)
  const builtStudio=Buffer.from(await compiledResponse.arrayBuffer()),compiledFile=path.join(output,'phone-notes.mmstudio')
  await fs.writeFile(compiledFile,builtStudio)
  execFileSync('python',['-c',`import sys,hashlib,json,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 m=json.loads(z.read('manifest.json'))
 assert m['id']=='phone-notes' and len(m['studios'])==1
 assert all(hashlib.sha256(z.read(p)).hexdigest()==h for p,h in m['files'].items())
 assert b'activate' in z.read('main.cjs') and len(z.read('renderer.js'))>150`,compiledFile])
  checks.push('OPPO 上的 TypeScript 类型错误定位到 main.ts 行号，修复后 esbuild 实际打包 TS/TSX 与 CSS，.mmstudio 清单和文件摘要逐一匹配')
  await page.getByText('扩展页面预览',{exact:true}).click()
  const adb=process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe'
  const device=(...args)=>execFileSync(adb,['-d',...args],{encoding:'utf8',timeout:10000}).trim()
  const samples=[]
  for(const [theme,width] of [['dark','320'],['light','fit']]){
    await page.getByLabel('预览主题').selectOption(theme);await page.getByLabel('预览宽度').selectOption(width)
    await button('打开独立预览').click()
    let port,browser
    try{
      let pid=''
      for(let attempt=0;attempt<40&&!pid;attempt++){
        await new Promise(resolve=>setTimeout(resolve,250))
        try{pid=device('shell','pidof','dev.modmind:extensionPreview')}catch{}
      }
      assert.match(pid,/^\d+$/)
      port=device('forward','tcp:0','localabstract:webview_devtools_remote_'+pid)
      for(let attempt=0;attempt<30&&!browser;attempt++){
        try{browser=await chromium.connectOverCDP('http://127.0.0.1:'+port,{timeout:1500})}catch{await new Promise(resolve=>setTimeout(resolve,350))}
      }
      assert.ok(browser,'independent WebView should start')
      let view
      for(let attempt=0;attempt<40&&!view;attempt++){
        view=browser.contexts().flatMap(context=>context.pages()).find(p=>p.url().includes('.modmind-preview.invalid/'))
        if(!view)await new Promise(resolve=>setTimeout(resolve,250))
      }
      assert.ok(view,'expected isolated extension preview page')
      await view.getByText('示例项目',{exact:true}).waitFor()
      await view.getByLabel('文稿',{exact:true}).fill('预览文字')
      await view.getByRole('button',{name:'检查文本'}).click();await view.getByRole('alert').filter({hasText:'独立调试环境'}).waitFor()
      const info=await view.evaluate(()=>({width:innerWidth,theme:document.documentElement.style.colorScheme,bridge:typeof window.ModMindNative,transport:typeof window.ModMindTransport,background:getComputedStyle(document.body).backgroundColor}))
      assert.equal(info.theme,theme);assert.equal(info.bridge,'undefined');assert.equal(info.transport,'undefined')
      if(width==='320')assert.ok(Math.abs(info.width-320)<=1,JSON.stringify(info))
      await view.screenshot({path:path.join(output,'preview-'+theme+'.png')});samples.push(info)
    }finally{
      if(browser)await browser.close()
      if(port)device('forward','--remove','tcp:'+port)
      device('shell','input','keyevent',theme==='dark'?'KEYCODE_BACK':'KEYCODE_HOME')
      if(theme==='light'){
        let released=false
        try{
          for(let attempt=0;attempt<25&&!released;attempt++){
            await new Promise(resolve=>setTimeout(resolve,300))
            released=!/Hist\s+#\d+:[^\n]*ExtensionPreviewActivity/.test(device('shell','dumpsys','activity','activities'))
          }
          assert.ok(released,'background preview activity should be released')
        }finally{device('shell','am','start','-n','dev.modmind/dev.modmind.mobile.MainActivity')}
      }
    }
    await page.getByLabel('预览主题').waitFor();await new Promise(resolve=>setTimeout(resolve,300))
  }
  assert.ok(samples[1].width>=samples[0].width);assert.notEqual(samples[0].background,samples[1].background)
  await fs.writeFile(path.join(output,'preview.json'),JSON.stringify(samples,null,2))
  checks.push('独立 WebView 回读编译包的真实 React 界面、文字交互、深浅主题与 320px 窄宽；页面无原生桥，系统返回恢复扩展编辑器')
  await page.getByText('动作与 MCP 调试',{exact:true}).click()
  await button('创建独立测试项目').click()
  await page.getByLabel('调用方式').selectOption('tool')
  await page.getByLabel('调用参数 JSON').fill('{"text":12}');await button('运行只读调试').click()
  await page.getByRole('alert').filter({hasText:/text|参数/}).waitFor()
  await page.getByLabel('调用参数 JSON').fill(JSON.stringify({text:'手机\n调试😀'}));await button('运行只读调试').click()
  await page.getByLabel('调试输出').filter({hasText:'characters'}).waitFor()
  assert.deepEqual(JSON.parse(await page.getByLabel('调试输出').textContent()),{characters:6,lines:2})
  await page.getByText(/测试项目文件 ·/).click();await page.getByText(/^draft\.md ·/).click()
  await page.getByText('# 扩展示例项目',{exact:true}).waitFor()
  checks.push('手机隔离运行实际 main.cjs 的工作台文件模板、MCP 工具及参数校验，重读测试文稿和真实 Unicode 计数')
  await page.getByLabel('名称',{exact:true}).fill('离线草稿')
  await op('developer_write',{...target,revision:saved.revision,content:JSON.stringify({...parsed,name:'另一窗口'},null,2)})
  await button('保存开发文件').click();await page.getByRole('alert').filter({hasText:'其他操作修改'}).waitFor()
  await page.reload();await open();await page.getByLabel('打开扩展工程').selectOption('phone-notes')
  assert.equal(await page.getByLabel('名称',{exact:true}).inputValue(),'离线草稿')
  await button('另存草稿副本').click();await page.getByText('已保留草稿副本',{exact:true}).waitFor()
  assert.equal(JSON.parse((await op('developer_read',target)).content).name,'另一窗口')
  checks.push('独立工作台模板、创建字段及 AI 配置校验，清单表单与 JSON 一致，旧修订拒绝，重开恢复草稿并另存')
  await page.getByText('新建或导入扩展',{exact:true}).click()
  await page.getByLabel('已有扩展包').fill(source);await button('导入为开发副本').click();await button('重新导出扩展包').waitFor()
  const assetArgs={extension:'tiny-tool',path:'assets/icon.png'}
  await page.getByText('扩展资源文件',{exact:true}).click()
  await page.getByLabel('目标资源').fill(assetArgs.path);await page.getByLabel('资源来源').fill('replacement.png')
  await button('核对目标资源').click();await button('保存扩展资源').click();await page.getByText('扩展资源已保存',{exact:true}).waitFor()
  assert.equal((await op('developer_asset_info',assetArgs)).revision,sha(changedImage))
  await assert.rejects(op('developer_asset_replace',{...assetArgs,source:'replacement.png',revision:sha(originalImage)}),/已变化/)
  await page.getByLabel('版本',{exact:true}).fill('1.0.1');await button('保存开发文件').click()
  await button('重新导出扩展包').click()
  const card=page.locator('.developer-studio [data-artifact-id]');await card.waitFor()
  const upgradedId=await card.getAttribute('data-artifact-id')
  const bytes=await fetch('http://127.0.0.1:19087/artifact/'+upgradedId,{headers})
  assert.ok(bytes.ok);const file=path.join(output,'tiny-tool.mmfeature');await fs.writeFile(file,Buffer.from(await bytes.arrayBuffer()))
  execFileSync('python',['-c',`import hashlib,json,sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 m=json.loads(z.read('manifest.json'));assert m['version']=='1.0.1'
 assert all(hashlib.sha256(z.read(n)).hexdigest()==h for n,h in m['files'].items())
 assert z.read('assets/icon.txt')==b'preserved'
 assert hashlib.sha256(z.read('assets/icon.png')).hexdigest()==sys.argv[2]`,file,sha(changedImage)])
  assert.equal((await op('developer_list')).projects.length,2)
  await page.screenshot({path:path.join(output,'editor.png')})
  checks.push('实际 .mmfeature 导入、独立副本修改后再导出，ZIP 逐文件哈希及原始附件已回读')
  await page.reload();await button('添加项目内容').click()
  if(!await button('功能管理').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('功能管理').click()
  assert.ok(!(await op('extension_catalog')).installed.some(r=>r.id==='tiny-tool'||r.id==='phone-notes'),'测试标识已占用')
  await page.getByText('使用项目内扩展包',{exact:true}).click();await page.getByLabel('包路径').fill(source)
  await button('检查扩展包').click();await button('取消安装').click()
  assert.ok(!(await op('extension_catalog')).installed.some(r=>r.id==='tiny-tool'))
  await button('检查扩展包').click();await button('确认安装').waitFor()
  ownedInstall={extension:'tiny-tool',sha256:sha(archive)}
  await button('确认安装').click();await page.getByText('只读演示 · 1.0.0 · 已启用',{exact:true}).click()
  await button('预览草稿测试页').click()
  const previewPid=device('shell','pidof','dev.modmind:extensionPreview')
  assert.match(previewPid,/^\d+$/)
  const storePort=device('forward','tcp:0','localabstract:webview_devtools_remote_'+previewPid)
  let storeBrowser
  try{
    for(let i=0;i<30&&!storeBrowser;i++){try{storeBrowser=await chromium.connectOverCDP('http://127.0.0.1:'+storePort,{timeout:1200})}catch{await new Promise(r=>setTimeout(r,250))}}
    assert.ok(storeBrowser)
    let child
    for(let i=0;i<30&&!child;i++){child=storeBrowser.contexts().flatMap(c=>c.pages()).find(p=>p.url().includes('.modmind-preview.invalid/'));if(!child)await new Promise(r=>setTimeout(r,220))}
    assert.ok(child);await child.getByRole('button',{name:'提交扩展草稿'}).waitFor()
    await tapNode('提交扩展草稿')
    await tapNode('取消');await tapNode('提交扩展草稿')
    await tapNode('保留草稿')
  }finally{if(storeBrowser)await storeBrowser.close();device('forward','--remove','tcp:'+storePort)}
  await page.getByLabel('扩展草稿').getByText('请核对本机扩展草稿',{exact:true}).waitFor()
  await page.reload();await button('添加项目内容').click();if(!await button('功能管理').isVisible())await page.getByText('更多工具',{exact:true}).click();await button('功能管理').click()
  await button('追加到工作台草稿').click()
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('textarea')).some(el=>el.value.includes('请核对本机扩展草稿')))
  await button('添加项目内容').click();if(!await button('功能管理').isVisible())await page.getByText('更多工具',{exact:true}).click();await button('功能管理').click()
  await page.getByText('只读演示 · 1.0.0 · 已启用',{exact:true}).click()
  assert.equal(await page.getByLabel('扩展草稿').count(),0)
  checks.push('包内按钮可提出限长草稿，安卓原生取消后仍留在页面；用户保留后重开恢复，追加回当前工作台输入框')
  sessionFile=(await rpc('session',{projectId,readOnly:true})).configFile
  assert.match(sessionFile,/^\/(?:data\/user\/0|data\/data)\/dev\.modmind\/files\/home\/\.modmind-mobile\/mcp-[a-f0-9]{16}\.json$/)
  const session=JSON.parse(device('exec-out','run-as','dev.modmind','cat',sessionFile))
  async function tool(action,input={}){
    const r=await fetch('http://127.0.0.1:19087/tool',{method:'POST',headers:{'x-modmind-token':session.token,'content-type':'application/json'},body:JSON.stringify({action,input})})
    const value=await r.json();if(!r.ok)throw Error(value.error.message);return value
  }
  const listTools=async()=>(await tool('feature_plugin_availability')).tools
  const discovered=(await listTools()).find(t=>t.name.startsWith('modmind_ext_')&&t.description.includes('本机只读计数'))
  assert.ok(discovered)
  const counted=await tool('feature_tool_call',{tool:discovered.name,input:{text:'读数😀'}})
  assert.deepEqual(counted.output,{count:3});assert.equal(counted.sha256,ownedInstall.sha256)
  await button('运行记录').click()
  const history=page.getByRole('region',{name:'扩展运行记录'})
  await history.getByText(discovered.name,{exact:true}).waitFor()
  await button('重启').click();await history.getByText(/重启 · 成功/).waitFor()
  assert.equal((await tool('feature_tool_call',{tool:discovered.name,input:{text:'新会话'}})).output.count,3)
  const log=await op('extension_diagnostics',ownedInstall)
  assert.equal(log.running,0);assert.ok(log.history.some(row=>row.event==='restart'))
  assert.ok(!JSON.stringify(log).includes('读数😀'))
  checks.push('真机从安装包界面查看当前工程工具记录、重启并重新执行真实扩展；日志只包含调用元数据')
  await button('停用').click();await page.getByText('只读演示 · 1.0.0 · 已停用',{exact:true}).waitFor()
  assert.ok(!(await listTools()).some(t=>t.name===discovered.name))
  await assert.rejects(tool('feature_tool_call',{tool:discovered.name,input:{text:'x'}}),/停用/)
  await button('启用').click();await page.getByText('只读演示 · 1.0.0 · 已启用',{exact:true}).waitFor()
  await button('卸载').click();await button('保留').click()
  await button('卸载').click();await button('确认卸载').click()
  await page.getByText('只读演示 · 1.0.0 · 已启用',{exact:true}).waitFor({state:'detached'})
  assert.ok(!(await op('extension_catalog')).installed.some(r=>r.id==='tiny-tool'));ownedInstall=undefined
  const originalReview=await op('extension_inspect',{source})
  await op('extension_install',{source,sha256:originalReview.record.sha256,previous:null,confirmed:true})
  ownedInstall={extension:originalReview.record.id,sha256:originalReview.record.sha256}
  const upgrade=await op('extension_inspect',{artifactId:upgradedId})
  assert.equal(upgrade.previous,ownedInstall.sha256);assert.equal(upgrade.record.version,'1.0.1')
  await op('extension_install',{artifactId:upgradedId,sha256:upgrade.record.sha256,previous:upgrade.previous,confirmed:true})
  const outdated=ownedInstall;ownedInstall={extension:upgrade.record.id,sha256:upgrade.record.sha256}
  await assert.rejects(op('extension_remove',{...outdated,confirmed:true}),/变化/);assert.ok(!(await listTools()).some(t=>t.name===discovered.name))
  await op('extension_remove',{...ownedInstall,confirmed:true});ownedInstall=undefined
  await stage('phone-notes.mmstudio',builtStudio);const studioSource={source:'phone-notes.mmstudio'}
  const review=await op('extension_inspect',studioSource)
  ownedInstall={extension:review.record.id,sha256:review.record.sha256}
  assert.ok(review.record.permissions.includes('read'))
  await op('extension_install',{...studioSource,sha256:review.record.sha256,previous:null,confirmed:true})
  const installedView=(await op('extension_open',ownedInstall)).artifact
  assert.equal(installedView.sha256,sha(builtStudio))
  await page.evaluate(({projectId,extension,artifactId,page})=>new Promise((resolve,reject)=>{
    const id='qa-store-view-'+Date.now(),previous=window.__modmindReply
    window.__modmindReply=(key,packet)=>{if(key!==id)return previous?.(key,packet);window.__modmindReply=previous;packet.ok?resolve():reject(Error('原生预览失败'))}
    window.ModMindNative.invoke(id,'extensionPreview',JSON.stringify({projectId,extension,artifactId,page,dark:false}))
  }),{projectId,extension:ownedInstall.extension,artifactId:installedView.id,page:review.record.pages[0].id})
  for(let i=0;i<30&&!device('shell','dumpsys','activity','activities').includes('ExtensionPreviewActivity');i++)await new Promise(r=>setTimeout(r,150))
  assert.ok(device('shell','dumpsys','activity','activities').includes('ExtensionPreviewActivity'))
  await op('extension_enable',{...ownedInstall,enabled:false,confirmed:true})
  let closed=false
  for(let i=0;i<30&&!closed;i++){await new Promise(r=>setTimeout(r,180));closed=!/Hist\s+#\d+:[^\n]*ExtensionPreviewActivity/.test(device('shell','dumpsys','activity','activities'))}
  assert.ok(closed,'停用后应退出正在使用的包页面')
  await op('extension_remove',{...ownedInstall,confirmed:true});ownedInstall=undefined
  checks.push('项目内 mmfeature 界面预检、取消、确认安装、启停与卸载；手机编译的 mmstudio 安装与隔离预览产物摘要匹配')
  await button('刷新官方目录').click()
  await page.getByLabel('查找扩展').waitFor({timeout:45000})
  const catalog=await op('extension_catalog')
  assert.ok(catalog.entries.length>0&&catalog.entries.some(r=>r.reason))
  const large=catalog.entries.filter(r=>!r.reason).sort((a,b)=>b.bytes-a.bytes)[0]
  const transfer=await op('extension_download',{extension:large.id})
  await rpc('job',{operation:'cancel',jobId:transfer.id})
  let stopped
  for(let i=0;i<50;i++){stopped=await rpc('job',{operation:'status',jobId:transfer.id});if(stopped.status!=='running')break;await new Promise(r=>setTimeout(r,150))}
  assert.equal(stopped.status,'cancelled');assert.ok(!stopped.result?.artifact)
  checks.push('旧包升级到 1.0.1 后旧确认失效；停用关闭正在运行的隔离页面；取消真实目录下载后任务结束且没有生成安装产物')
  const entry=catalog.entries.find(r=>r.id==='mappings'&&!r.reason)||catalog.entries.find(r=>!r.reason)
  assert.ok(entry)
  const recommended=await op('extension_recommend',{recommendations:[{id:entry.id,reason:'查看本机映射'}]})
  assert.equal(recommended.recommendations[0].id,entry.id)
  await assert.rejects(op('extension_recommend',{recommendations:[{id:'no-official-fixture',reason:'fixture'}]}),/官方目录/)
  checks.push('启用的独立只读工具可在当前手机会话发现并返回真实结果，停用后发现与调用均关闭；官方推荐回读实际安装状态')
  await page.getByLabel('查找扩展').fill(entry.id)
  await page.getByText(entry.name+' · '+entry.version,{exact:true}).click()
  await button('获取并预检').click();await page.getByText(/与官方目录摘要一致 ·/).waitFor({timeout:90000})
  await page.screenshot({path:path.join(output,'store.png')});await button('取消安装').click()
  checks.push('OPPO 读取真实公开目录 '+catalog.entries.length+' 项，过滤目标平台，下载 '+entry.id+' 后完整比对目录摘要及包清单，只预检')
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({checks,originalSha256:sha(archive),exportSha256:sha(await fs.readFile(file))},null,2))
  console.log(checks)
}catch(e){console.error('扩展界面',await page.getByRole('alert').allTextContents());throw e}
finally{
  try{
    if(ownsStatistics)await rpc('settings',{operation:'contribution_toggle',enabled:false,confirmed:true})
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior);await page.reload()
    if(sessionFile&&/^\/(?:data\/user\/0|data\/data)\/dev\.modmind\/files\/home\/\.modmind-mobile\/mcp-[a-f0-9]{16}\.json$/.test(sessionFile))execFileSync(process.env.ADB||'D:/Codex/UserData/tools/android/adb-36.0.2/platform-tools/adb.exe',['-d','shell','run-as','dev.modmind','rm',sessionFile])
    if(fixture&&ownedInstall){const existing=(await rpc('project',{projectId:fixture.id,operation:'extension_catalog'})).installed.find(r=>r.id===ownedInstall.extension);if(existing?.sha256===ownedInstall.sha256)await rpc('project',{projectId:fixture.id,operation:'extension_remove',...ownedInstall,confirmed:true})}
    if(fixture){removePhoneFixtureArtifacts(fixture.id);await rpc('project',{operation:'delete',projectId:fixture.id,confirmed:true});const entry=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===fixture.id);if(entry)await rpc('recycle',{operation:'purge',entryId:entry.id,confirmed:true})}
    assert.deepEqual(await ids(),before)
  }finally{await close()}
}
