// An exclusive USB debug window. Uses a temporary project only for the handoff check.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {setTimeout as delay} from 'node:timers/promises'
import {command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc,phoneToken} from './phone-rpc.mjs'
import {checkJavaRoles} from './java-roles-ui.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const extended=process.argv.includes('--extended')
const licenses=process.argv.includes('--licenses')
const starter=process.argv.includes('--starter')
const modes=process.argv.includes('--workspace-mode')
const maintenance=process.argv.includes('--maintenance')
const javaRoles=process.argv.includes('--java-roles')
const proxyBoundary=process.argv.includes('--proxy-boundary')
const stamp=Date.now()
const output=path.resolve(import.meta.dirname,'../test-results/local-settings-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const checks=[],errors=[]
const pass=value=>{checks.push(value);console.log('PASS '+value)}
const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).trim().split(/\s+/)[0]
const attached=await phonePage()
const {page}=attached
page.on('pageerror',error=>errors.push(error.message))
const button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.recent-projects','modmind.mobile.tool-layout','modmind.mobile.workspace-mode','modmind.mobile.messages','modmind.mobile.active']
const prior=await page.evaluate(keys=>Object.fromEntries(keys.map(key=>[key,localStorage.getItem(key)])),keys)
const settings=async()=>{
  await button('切换项目').click()
  await button('设置').click()
}
const focus=async pattern=>{
  for(let attempt=0;attempt<20;attempt++){
    const window=(await command(['shell','dumpsys','window'])).split(/\r?\n/).find(line=>line.includes('mCurrentFocus='))??''
    if(pattern.test(window))return
    await delay(250)
  }
  throw Error('Expected native activity did not open')
}
let fixture,starterProject,failure
try {
  if(extended||starter||modes||javaRoles){
    fixture=await rpc('create',{name:'系统交接验收',namespace:'handoff_fixture_'+stamp,kind:'mod'})
    await page.evaluate(id=>{
      localStorage.setItem('modmind.mobile.project',id)
      localStorage.setItem('modmind.mobile.surface','workspace')
      localStorage.removeItem('modmind.mobile.tool-layout')
    },fixture.id)
  }
  await page.reload()
  if(javaRoles)await checkJavaRoles({page,rpc,project:fixture,output,source:'bundled',pass})
  await settings()
  await button('系统提示词').click()
  await page.getByText('查看桌面原始规则',{exact:true}).click()
  const defaults=await rpc('settings',{operation:'defaults'})
  assert.match(defaults.sourceHash,/^[0-9a-f]{64}$/)
  assert.equal(await page.locator('code.settings-source').innerText(),'SHA-256 '+defaults.sourceHash)
  await page.getByText('ModMind 共享工作台规则 · 格式 '+defaults.sourceFormat,{exact:true}).waitFor()
  await page.screenshot({path:path.join(output,'rules.png')})
  pass('真机设置显示实际共享规则来源、格式和完整 SHA-256')
  if(proxyBoundary){
    await button('返回设置').click()
    await button('开发与构建').click()
    const before=await rpc('settings',{operation:'read'})
    const field=page.getByLabel('网络代理',{exact:true}),marker='qa-proxy-password-fixture'
    await field.fill('http://qa:'+marker+'@127.0.0.1:9')
    await button('保存代理').click()
    const alert=page.getByRole('alert').filter({hasText:'使用不含账号密码的 HTTP 或 HTTPS 代理地址'})
    await alert.waitFor()
    assert.ok(!(await alert.innerText()).includes(marker))
    assert.equal((await rpc('settings',{operation:'read'})).revision,before.revision)
    await field.fill(before.networkProxyUrl)
    const health='http://127.0.0.1:19087/health'
    for(const [headers,status,code] of [[{},401,'AUTH'],[{'x-modmind-token':phoneToken(),origin:'https://fixture.invalid'},403,'ORIGIN']]){
      const response=await fetch(health,{headers,signal:AbortSignal.timeout(5000)})
      assert.equal(response.status,status)
      assert.equal((await response.json()).error.code,code)
    }
    await page.screenshot({path:path.join(output,'proxy-boundary.png')})
    pass('真机拒绝带凭据的代理且未写入设置，运行时拒绝未鉴权和网页跨域请求')
  }
  if(maintenance){
    const projects=(await rpc('query',{operation:'projects'})).projects.map(project=>project.id)
    const before=await rpc('settings',{operation:'read'})
    const toolPath='files/home/.modmind-mobile/jar-research-v1.11.1/vineflower.jar'
    const toolHash=(await command(['shell','run-as','dev.modmind','sha256sum',toolPath])).split(/\s+/)[0]
    assert.equal(toolHash,'a615d07ddbbcd489369674f40e42df639c32be95410890b38f173d5c1e2ea39c','Only clean the tool prepared by this QA round')
    await button('返回设置').click()
    await button('存储与缓存').click()
    await page.getByRole('status').filter({hasText:/可用空间/}).waitFor()
    const storage=await rpc('settings',{operation:'storage'})
    assert.ok(storage.availableBytes>=4*1024**3)
    const initial=storage.entries.find(entry=>entry.id==='jarSources')
    assert.ok(initial.bytes>=1847869)
    await page.getByText('覆盖安装与数据保留',{exact:true}).click()
    await page.getByText(/项目、恢复点、设置和账号保存在应用数据内/).waitFor()
    const component=page.locator('.setting-row').filter({hasText:'JAR 反编译组件与源码缓存'})
    const clean=component.getByRole('button',{name:'清理',exact:true})
    await clean.click()
    const alert=page.getByRole('alertdialog')
    await alert.getByRole('button',{name:'取消',exact:true}).click()
    assert.equal((await rpc('settings',{operation:'storage'})).entries.find(entry=>entry.id==='jarSources').bytes,initial.bytes)
    await clean.click()
    await alert.getByRole('button',{name:'清理缓存',exact:true}).click()
    await page.getByRole('status').filter({hasText:'缓存已清理'}).waitFor()
    assert.equal((await rpc('settings',{operation:'storage'})).entries.find(entry=>entry.id==='jarSources').bytes,0)
    assert.equal(await clean.isDisabled(),true)
    assert.deepEqual((await rpc('query',{operation:'projects'})).projects.map(project=>project.id),projects)
    assert.equal((await rpc('settings',{operation:'read'})).revision,before.revision)
    await page.screenshot({path:path.join(output,'component-storage.png')})
    pass('设备预检空间，清理组件前可取消，确认后回读零字节且项目和设置保留')
  }
  if(modes){
    await button('关闭设置').click()
    const draft='真机切换后保留的草稿'
    const input=page.getByLabel('AI 消息')
    await input.click()
    await page.keyboard.insertText(draft)
    await page.waitForFunction(value=>JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]').some(item=>item.text===value),draft)
    const setMode=async mode=>{
      await settings()
      await button('项目工具布局').click()
      await page.getByLabel('工作区模式').selectOption(mode)
      await button('关闭设置').click()
      await page.locator('.settings-page').waitFor({state:'detached'})
    }
    await setMode('beginner')
    await button('添加项目内容').click()
    const actions=page.locator('.action-options')
    assert.deepEqual(await actions.locator(':scope > button').allTextContents(),['项目文件','构建记录'])
    await actions.getByText('更多工具',{exact:true}).click()
    await actions.getByRole('button',{name:'资源包',exact:true}).waitFor()
    await page.screenshot({path:path.join(output,'workspace-mode.png')})
    await button('关闭制作当前项目').click()
    await page.reload()
    await page.waitForFunction(value=>document.querySelector('[aria-label="AI 消息"]')?.value===value,draft)
    await button('添加项目内容').click()
    assert.deepEqual(await actions.locator(':scope > button').allTextContents(),['项目文件','构建记录'])
    await button('关闭制作当前项目').click()
    await setMode('advanced')
    await button('添加项目内容').click()
    assert.ok((await actions.locator(':scope > button').allTextContents()).includes('资源包'))
    await button('关闭制作当前项目').click()
    assert.equal(await input.inputValue(),draft)
    pass('切换简洁和专业模式以及重载后，草稿、项目与两组工具保持可用')
  }
  if(licenses){
    await button('返回设置').click()
    await button('关于与诊断').click()
    await button('开源许可').click()
    const body=page.getByLabel('许可正文',{exact:true})
    await body.waitFor()
    assert.match(await body.textContent(),/GNU AFFERO GENERAL PUBLIC LICENSE/)
    assert.equal(await button('上一页').isDisabled(),true)
    const firstPage=await body.textContent()
    await button('下一页').click()
    assert.notEqual(await body.textContent(),firstPage)
    await button('上一页').click()
    assert.equal(await body.textContent(),firstPage)
    const installedPath='share/doc/nodejs-lts/copyright'
    await page.getByLabel('查找运行环境许可').fill('nodejs-lts')
    await page.getByLabel('文档').selectOption(installedPath)
    await page.getByText('查看运行环境来源',{exact:true}).click()
    const asset=await fs.readFile(path.resolve(import.meta.dirname,'../android/app/src/main/assets/local-runtime-version.json'),'utf8')
    await page.getByText('SHA-256 '+JSON.parse(asset).sourceSha256,{exact:false}).waitFor()
    const expected=await command(['exec-out','run-as','dev.modmind','cat','files/u/'+installedPath])
    await page.waitForFunction(text=>document.querySelector('.license-page')?.textContent?.startsWith(text),expected.slice(0,256))
    await page.screenshot({path:path.join(output,'license.png')})
    const parts=[await body.textContent()]
    while(await button('下一页').isEnabled()){
      assert.ok(parts.length<60)
      await button('下一页').click()
      parts.push(await body.textContent())
    }
    assert.equal(parts.join(''),expected)
    await command(['shell','input','keyevent','4'])
    await button('开源许可').waitFor()
    pass('离线许可证阅读器完整分页回读 Node.js 随包声明，显示来源哈希，系统返回回到关于页')
    await button('返回设置').click()
    await button('系统提示词').click()
  }
  if(extended){
    await button('返回设置').click()
    await page.getByLabel('搜索设置').fill('贡献者')
    await button('关于与诊断').click()
    const credits=page.getByText('作者与贡献者',{exact:true})
    assert.equal(await page.getByText('XiaoBowen',{exact:true}).isVisible(),false)
    await credits.click()
    await page.getByText('XiaoBowen',{exact:true}).waitFor()
    await page.getByText('名单来自 ModMind 桌面版作者页',{exact:true}).waitFor()
    await page.screenshot({path:path.join(output,'authors.png')})
    pass('关于页可以按需展开共享作者名单和来源')
    await button('返回设置').click()
    await page.getByLabel('搜索设置').fill('')
    await button('项目工具布局').click()
    await button('上移 项目知识').click()
    await page.getByLabel('资源包 分组').selectOption('more')
    await page.getByLabel('显示 数据包').uncheck()
    await page.screenshot({path:path.join(output,'tool-layout.png')})
    await button('关闭设置').click()
    await page.reload()
    await button('添加项目内容').click()
    const actions=page.locator('.action-options')
    assert.deepEqual((await actions.locator(':scope > button').allTextContents()).slice(0,4),['项目文件','构建记录','项目知识','本地服务端'])
    assert.equal(await button('资源包').isVisible(),false)
    await actions.getByText('更多工具',{exact:true}).click()
    await button('资源包').waitFor()
    await actions.getByText('已隐藏的工具',{exact:true}).click()
    await button('数据包').waitFor()
    await button('关闭制作当前项目').click()
    await settings()
    await button('项目工具布局').click()
    await button('恢复默认布局').click()
    assert.equal(await page.getByLabel('资源包 分组').inputValue(),'main')
    assert.equal(await page.getByLabel('显示 数据包').isChecked(),true)
    await button('关闭设置').click()
    pass('工具重排、分组和隐藏跨重新加载保留，主工具可见，支持恢复默认')

    await button('当前项目').click()
    await button('管理项目 '+fixture.name).click()
    const share=button('分享源码')
    await share.click()
    const confirmation=page.getByRole('alertdialog')
    await confirmation.getByRole('button',{name:'取消',exact:true}).click()
    assert.equal((await rpc('job',{operation:'list',projectId:fixture.id})).jobs.length,0)
    await share.click()
    await confirmation.getByRole('button',{name:'分享源码 ZIP',exact:true}).click()
    await focus(/ChooserActivity|ResolverActivity|oplus.*share/i)
    await command(['shell','input','keyevent','4'])
    await focus(/dev\.modmind\.mobile\.MainActivity/)
    await page.getByText('已打开系统分享',{exact:true}).waitFor()
    const job=(await rpc('job',{operation:'list',projectId:fixture.id})).jobs.find(value=>value.title==='导出项目源码')
    assert.equal(job.status,'completed')
    assert.match(job.result.sha256,/^[0-9a-f]{64}$/)
    assert.equal((await rpc('query',{operation:'project',projectId:fixture.id})).namespace,fixture.namespace)
    await button('重命名项目').click()
    await page.getByLabel('项目显示名').fill('交接后继续编辑')
    await button('保存名称').click()
    await page.getByText('显示名已保存',{exact:true}).waitFor()
    pass('安卓系统分享取消后返回同一工程并继续保存改动')
  }else if(!modes)await button('关闭设置').click()
  if(starter){
    if(extended)await button('关闭项目管理').click()
    const draft='这段草稿在关闭指南后应保留'
    const input=page.getByLabel('AI 消息',{exact:true})
    await input.click()
    await page.keyboard.insertText(draft)
    await page.waitForFunction(value=>JSON.parse(localStorage.getItem('modmind.mobile.messages')||'[]').some(item=>item.text===value),draft)
    await button('切换项目').click()
    await button('设置').click()
    await button('制作指南').click()
    const guide=page.getByRole('dialog',{name:'制作指南',exact:true})
    await guide.getByText(/首次构建需要准备 Gradle/).waitFor()
    await page.screenshot({path:path.join(output,'starter.png')})
    await button('关闭制作指南').click()
    await guide.waitFor({state:'detached'})
    assert.equal(await input.inputValue(),draft)
    await button('切换项目').click()
    await button('设置').click()
    await button('制作指南').click()
    await guide.getByRole('button',{name:/制作数据包/}).click()
    const create=page.getByRole('dialog',{name:'新建项目',exact:true})
    const namespace='starter_fixture_'+stamp
    assert.equal(await create.getByRole('button',{name:'整合包制作'}).getAttribute('aria-pressed'),'true')
    await create.getByLabel('项目名称').fill('数据包制作起点验收')
    await create.getByLabel('项目标识').fill(namespace)
    await create.getByRole('button',{name:'创建项目'}).click()
    await page.getByRole('dialog',{name:'数据包',exact:true}).waitFor()
    starterProject=(await rpc('query',{operation:'projects'})).projects.find(project=>project.namespace===namespace)
    assert.equal(starterProject.kind,'modpack')
    await button('关闭数据包').click()
    pass('制作指南可关闭并保留原项目草稿，数据包起点实际创建整合包并直接打开对应工具')
  }
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth),await page.evaluate(()=>innerWidth))
  assert.deepEqual(errors,[])
}catch(error){
  failure=error.message
  throw error
}finally{
  await page.evaluate(values=>{
    for(const [key,value] of Object.entries(values))if(value===null)localStorage.removeItem(key);else localStorage.setItem(key,value)
  },prior).catch(()=>{})
  for(const project of [starterProject,fixture].filter(Boolean)){
    await rpc('project',{operation:'delete',projectId:project.id,confirmed:true})
    const item=(await rpc('recycle',{operation:'list'})).entries.find(value=>value.projectId===project.id)
    if(item)await rpc('recycle',{operation:'purge',entryId:item.id,confirmed:true})
  }
  if(fixture)await page.reload().catch(()=>{})
  await attached.close().catch(()=>{})
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,extended,licenses,starter,modes,maintenance,javaRoles,proxyBoundary,checks,errors,failure},null,2))
  if(javaRoles||proxyBoundary)console.log(path.join(output,'result.json'))
}
