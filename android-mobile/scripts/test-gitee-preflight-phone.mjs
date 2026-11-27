import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'
process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const {page,close}=await phonePage(),button=name=>page.getByRole('button',{name,exact:true})
const keys=['modmind.mobile.project','modmind.mobile.surface','modmind.mobile.active','modmind.mobile.recent-projects']
const prior=await page.evaluate(keys=>keys.map(k=>[k,localStorage.getItem(k)]),keys)
const ids=async()=>(await rpc('query',{operation:'projects'})).projects.map(p=>p.id).sort()
const before=await ids()
const fixture=await rpc('create',{kind:'mod',name:'Gitee 本机检查',namespace:'ci_'+Date.now()})
const projectId=fixture.id,query=()=>rpc('query',{operation:'gitee_preflight',projectId})
const git=async(operation,extra={})=>rpc('git',{projectId,operation,revision:(await rpc('git',{operation:'status',projectId})).revision,confirmed:true,...extra})
try{
  const empty=await query();assert.equal(empty.commit,null);assert.equal(empty.files.length,0)
  const filename='.workflow/modmind-check.yml'
  const yaml="version: '1.0'\nname: mobile-check\nstages:\n  - name: verify\n    steps:\n      - step: build@maven\n        commands: ['mvn verify']\n"
  await rpc('write',{operation:'save',projectId,path:filename,revision:null,content:yaml})
  await git('init',{name:'CI fixture',email:'fixture@example.invalid'})
  await git('remote',{remote:'origin',url:'https://gitee.com/local-fixture/modmind-preflight.git'})
  await git('stage',{paths:[filename]})
  await git('commit',{message:'本地流水线预检'})
  const result=await query()
  assert.match(result.commit,/^[a-f0-9]{40}$/);assert.equal(result.repository,'local-fixture/modmind-preflight')
  assert.equal(result.files[0].sha256,createHash('sha256').update(yaml).digest('hex'));assert.equal(result.files[0].stages,1)
  await page.evaluate(id=>{localStorage.setItem('modmind.mobile.project',id);localStorage.setItem('modmind.mobile.surface','workspace')},projectId)
  await page.reload();await button('添加项目内容').click()
  if(!await button('构建记录').isVisible())await page.getByText('更多工具',{exact:true}).click()
  await button('构建记录').click();await page.getByText('测试矩阵',{exact:true}).click()
  await page.getByText('Gitee Go 构建预检',{exact:true}).click()
  await button('检查本地仓库和流水线').click()
  await page.getByText(result.repository,{exact:true}).waitFor()
  await page.getByText(new RegExp(result.files[0].sha256.slice(0,12))).waitFor()
  const doc=await rpc('query',{operation:'read',path:filename,projectId})
  await rpc('write',{operation:'save',projectId,path:filename,revision:doc.revision,content:'version: ['})
  const bad=await query();assert.equal(bad.files.length,0);assert.ok(bad.notes.some(n=>n.includes('YAML')))
  console.log('PASS Gitee 预检在 OPPO 回读真实 Git 提交、远端名称和 YAML 摘要；损坏文件回报问题，未访问仓库或运行远程任务')
}finally{
  try{
    await page.evaluate(rows=>{for(const [k,v] of rows){if(v===null)localStorage.removeItem(k);else localStorage.setItem(k,v)}},prior)
    await page.reload()
    await rpc('project',{operation:'delete',projectId,confirmed:true})
    const item=(await rpc('recycle',{operation:'list'})).entries.find(e=>e.projectId===projectId)
    if(item)await rpc('recycle',{operation:'purge',entryId:item.id,confirmed:true})
    assert.deepEqual(await ids(),before)
  }finally{await close()}
}
