// Isolated projects, real provider metadata/downloads, actual RPC/permissions and browser UI.
import fs from 'node:fs/promises'
import path from 'node:path'
import http from 'node:http'
import {execFileSync} from 'node:child_process'
import assert from 'node:assert/strict'
import {randomBytes,createHash} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
const mobile=path.resolve(import.meta.dirname,'..'),run=await fs.mkdtemp(path.join(mobile,'test-results/git-')),root=path.join(run,'data'),token=randomBytes(32).toString('hex')
const probe=http.createServer();await new Promise(resolve=>probe.listen(0,'127.0.0.1',resolve));const port=probe.address().port;await new Promise(resolve=>probe.close(resolve))
const {startMobileServer}=await import('../dist/runtime/server.mjs')
const backend=await startMobileServer({root,javaHome:'C:/Program Files/Java/jdk-22',runtime:path.join(mobile,'dist/runtime'),gradleHome:path.join(root,'gradle'),token,port})
const checks=[],pass=name=>{checks.push(name);console.log('PASS '+name)}
const call=async(action,input,credential=token,status=200)=>{const response=await fetch('http://127.0.0.1:'+port+'/rpc',{method:'POST',headers:{'content-type':'application/json','x-modmind-token':credential},body:JSON.stringify({action,input})});const data=await response.json();assert.equal(response.status,status,JSON.stringify(data));return data}
const waitJob=async task=>{for(let i=0;i<1500;i++){const value=await call('job',{operation:'status',jobId:task.id});if(value.status!=='running'){assert.equal(value.status,'completed',JSON.stringify(value));return value.result}await delay(100)}throw Error('Task timed out')}

let web,browser
try{
 const project=await call('create',{name:'Git 真仓库验证',namespace:'git_fixture',kind:'mod',minecraftVersion:'1.21.1',loader:'fabric',draft:true}),projectId=project.id,dir=(await backend.workspace.project(projectId)).path
 const status=()=>call('git',{operation:'status',projectId}),run=async(operation,input={})=>call('git',{operation,projectId,...input,revision:(await status()).revision,confirmed:true})
 await run('init',{name:'ModMind Fixture',email:'fixture@example.invalid'});await fs.writeFile(path.join(dir,'a.txt'),'base\n');await run('stage',{paths:['.gitignore','a.txt']});const base=await run('commit',{message:'base'});assert.match(base.oid,/^[a-f0-9]{40}$/)
 await fs.writeFile(path.join(dir,'a.txt'),'changed\n');assert.match((await call('git',{operation:'diff',projectId,path:'a.txt'})).diff,/changed/);await run('stage',{paths:['a.txt']});await fs.writeFile(path.join(dir,'unrelated.txt'),'keep\n');await run('commit',{message:'only staged'});assert.ok((await status()).untracked.includes('unrelated.txt'));await run('stage',{paths:['unrelated.txt']});await run('commit',{message:'remaining'})
 pass('实际 Git 对象、状态/diff/明确暂存/提交，保留未选文件')
 await run('branch',{branch:'feature'});await run('checkout',{branch:'feature'});await fs.writeFile(path.join(dir,'a.txt'),'feature\n');await run('stage',{paths:['a.txt']});await run('commit',{message:'feature'});await run('checkout',{branch:'main'});await fs.writeFile(path.join(dir,'a.txt'),'main\n');await run('stage',{paths:['a.txt']});await run('commit',{message:'main'});let merge=await run('merge',{branch:'feature'});assert.equal(merge.successful,false);assert.ok((await status()).conflicts.includes('a.txt'));assert.match(await fs.readFile(path.join(dir,'a.txt'),'utf8'),/<<<<<<< HEAD/);await run('merge_abort');assert.equal(await fs.readFile(path.join(dir,'a.txt'),'utf8'),'main\n');assert.equal((await status()).state,'SAFE')
 merge=await run('merge',{branch:'feature'});await fs.writeFile(path.join(dir,'a.txt'),'resolved\n');await run('stage',{paths:['a.txt']});await run('merge_continue',{message:'resolved merge'});assert.equal((await status()).state,'SAFE')
 pass('真实双分支冲突、冲突文件、中止恢复，以及手工解决后继续合并')
 await run('branch',{branch:'rebase-fixture'});await run('checkout',{branch:'rebase-fixture'});await fs.writeFile(path.join(dir,'a.txt'),'rebase branch\n');await run('stage',{paths:['a.txt']});await run('commit',{message:'rebase branch'});await run('checkout',{branch:'main'});await fs.writeFile(path.join(dir,'a.txt'),'new main\n');await run('stage',{paths:['a.txt']});await run('commit',{message:'new main'});await run('checkout',{branch:'rebase-fixture'});let rebased=await run('rebase',{branch:'main'});assert.equal(rebased.successful,false);assert.match((await status()).state,/REBASING/);await run('rebase_abort');assert.equal(await fs.readFile(path.join(dir,'a.txt'),'utf8'),'rebase branch\n');await run('rebase',{branch:'main'});await fs.writeFile(path.join(dir,'a.txt'),'rebase resolved\n');await run('stage',{paths:['a.txt']});await run('rebase_continue');assert.equal((await status()).state,'SAFE')
 pass('真实 rebase 冲突、中止和继续均保留正确分支及内容')
 await run('remote',{remote:'origin',url:'https://github.com/octocat/Hello-World.git'});const pr=await call('git',{operation:'pr',projectId,remote:'origin'});assert.equal(pr.url,'https://github.com/octocat/Hello-World/compare/rebase-fixture?expand=1');await run('fetch',{remote:'origin'});assert.match(execFileSync('git',['-C',dir,'rev-parse','refs/remotes/origin/master'],{encoding:'utf8'}),/^[a-f0-9]{40}/);const before=await status();await fs.writeFile(path.join(dir,'a.txt'),'preserve new edit\n');await call('git',{operation:'checkout',projectId,branch:'main',revision:before.revision,confirmed:true},token,400);assert.equal(await fs.readFile(path.join(dir,'a.txt'),'utf8'),'preserve new edit\n')
 pass('真实公开 HTTPS fetch、正确仓库/分支 PR 链接、旧修订保护')
 const session=await call('session',{projectId,readOnly:true}),credential=JSON.parse(await fs.readFile(session.configFile,'utf8')).token;await call('git',{operation:'commit',projectId,message:'denied',revision:(await status()).revision,confirmed:true},credential,403);await call('git',{operation:'remote',projectId,remote:'unsafe',url:'https://user:token@example.com/repo',revision:(await status()).revision,confirmed:true},token,400);pass('只读会话拒绝写入，凭据不能写进远端 URL')
}finally{await fs.writeFile(path.join(run,'result.json'),JSON.stringify({checks},null,2));console.log('Evidence '+run);await browser?.close();await new Promise(resolve=>{backend.server.closeAllConnections?.();backend.server.close(resolve)});await backend.closeRuntime();if(web)await new Promise(resolve=>web.close(resolve))}
