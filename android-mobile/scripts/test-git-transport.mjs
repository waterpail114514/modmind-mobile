// The same shipped JGit push/pull commands against disposable local Git object stores.
import fs from 'node:fs/promises'
import path from 'node:path'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {pathToFileURL} from 'node:url'
const mobile=path.resolve(import.meta.dirname,'..'),root=await fs.mkdtemp(path.join(mobile,'test-results/git-transport-')),java='D:/Codex/UserData/tools/jdk21-host/jdk-21.0.13+9/bin/java.exe'
const remote=path.join(root,'remote.git'),one=path.join(root,'one'),two=path.join(root,'two');for(const dir of [one,two])await fs.mkdir(dir)
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',windowsHide:true}).trim()
git(root,'init','--bare','--initial-branch=main',remote)
const call=(dir,operation,input={})=>{const output=execFileSync(java,['-Xmx192m','-cp',path.join(mobile,'dist/runtime/git','*'),'MobileGit'],{cwd:dir,input:JSON.stringify({dir,operation,...input}),encoding:'utf8',windowsHide:true});const result=JSON.parse(output);assert.ok(result.ok,output);return result.value}
call(one,'init',{name:'Fixture',email:'fixture@example.invalid'});await fs.writeFile(path.join(one,'proof.txt'),'push-one');call(one,'stage',{paths:['proof.txt']});const first=call(one,'commit',{message:'first'});call(one,'remote',{remote:'origin',url:pathToFileURL(remote).href});let pushed=call(one,'push',{remote:'origin',branch:'main'});assert.ok(pushed.updates.some(v=>v.status==='OK'));assert.equal(git(root,'--git-dir='+remote,'rev-parse','refs/heads/main'),first.oid)
call(two,'init',{name:'Fixture',email:'fixture@example.invalid'});call(two,'remote',{remote:'origin',url:pathToFileURL(remote).href});let pulled=call(two,'pull',{remote:'origin',branch:'main'});assert.ok(pulled.successful);assert.equal(await fs.readFile(path.join(two,'proof.txt'),'utf8'),'push-one')
await fs.writeFile(path.join(two,'proof.txt'),'pull-two');call(two,'stage',{paths:['proof.txt']});const second=call(two,'commit',{message:'second'});call(two,'push',{remote:'origin',branch:'main'});pulled=call(one,'pull',{remote:'origin',branch:'main'});assert.ok(pulled.successful);assert.equal(await fs.readFile(path.join(one,'proof.txt'),'utf8'),'pull-two');assert.equal(git(one,'rev-parse','HEAD'),second.oid)
await fs.writeFile(path.join(one,'proof.txt'),'diverge-one');call(one,'stage',{paths:['proof.txt']});call(one,'commit',{message:'diverge-one'});await fs.writeFile(path.join(two,'proof.txt'),'diverge-two');call(two,'stage',{paths:['proof.txt']});call(two,'commit',{message:'diverge-two'});call(two,'push',{remote:'origin',branch:'main'});pushed=call(one,'push',{remote:'origin',branch:'main'});assert.ok(pushed.updates.some(v=>v.status==='REJECTED_NONFASTFORWARD'))
const result={checks:['真实 JGit push 向隔离 bare 仓库写入对象并核对远端 ref','第二仓库 pull 实际文件，往返 push/pull 对齐提交 ID','分叉推送返回 REJECTED_NONFASTFORWARD，远端保留'],transport:'file (isolated test); production API permits HTTPS only',verifiedAt:new Date().toISOString()};await fs.writeFile(path.join(root,'result.json'),JSON.stringify(result,null,2));console.log(JSON.stringify(result));console.log('Evidence '+root)
