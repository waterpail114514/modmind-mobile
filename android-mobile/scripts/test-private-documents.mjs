import assert from 'node:assert/strict'
import {randomBytes} from 'node:crypto'
import fs from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import {startMobileServer} from '../dist/runtime/server.mjs'

const root=await fs.mkdtemp(path.join(os.tmpdir(),'modmind-private-documents-'))
const socket=net.createServer()
await new Promise(r=>socket.listen(0,'127.0.0.1',r));const {port}=socket.address()
await new Promise(r=>socket.close(r))
const key=randomBytes(32),marker='qa-'+randomBytes(20).toString('hex')
const config={root,runtime:path.resolve(import.meta.dirname,'../dist/runtime'),gradleHome:path.join(root,'gradle'),token:randomBytes(32).toString('hex'),port}
const gitName='git-credentials-test-only.private.json',imageName='image-studio.private.json',account='account.json'
const file=name=>path.join(root,name),sealed=name=>file(name+'.sealed')
const accountFixture={custom:{baseUrl:'https://example.invalid/v1',apiKey:marker},preferences:{model:'fixture',reasoningLevel:'medium',fastMode:false}}
let backend
const boot=async(secret)=>{backend=await startMobileServer(config,undefined,secret)}
const stop=async()=>{if(backend){await backend.closeRuntime();await new Promise(r=>backend.server.close(r));backend=undefined}}
const call=(operation,args={})=>backend.dispatch('account',{operation,...args},{ui:true,readOnly:false})
try{
  await fs.writeFile(file(account),JSON.stringify(accountFixture))
  await fs.writeFile(file(gitName)+'.pending',JSON.stringify({origin:{username:'fixture',password:marker}}))
  await fs.writeFile(file(imageName),JSON.stringify({custom:{apiKey:marker},presets:[]}))
  await boot(key)
  for(const name of [account,gitName,imageName]){
    assert.ok(!(await fs.readFile(sealed(name))).includes(Buffer.from(marker)))
    for(const suffix of ['','.pending'])await assert.rejects(fs.stat(file(name)+suffix),{code:'ENOENT'})
  }
  assert.equal((await call('status')).preferences.model,'fixture')
  await call('configure',{baseUrl:'https://example.invalid/v1',apiKey:marker+'2',model:'next'})
  await stop();await boot(key)
  assert.equal((await call('status')).preferences.model,'next')
  const good=await fs.readFile(sealed(account))
  await stop();await fs.copyFile(sealed(gitName),sealed(account));await boot(key)
  assert.match((await call('status')).storageIssue,/完整性/)
  await assert.rejects(call('configure',{baseUrl:'https://example.invalid/v1',model:'bad',apiKey:'synthetic'}),/完整性/)
  await stop();await fs.writeFile(sealed(account),good);await boot(randomBytes(32))
  assert.match((await call('status')).storageIssue,/完整性/)
  assert.deepEqual(await fs.readFile(sealed(account)),good)
  await stop();await boot(key);assert.equal((await call('status')).preferences.model,'next')
  await call('logout');await assert.rejects(fs.stat(sealed(account)),{code:'ENOENT'})
  await stop();await boot(key);assert.equal((await call('status')).connected,false)
  assert.ok((await fs.stat(sealed(gitName))).size>28)
  console.log('PASS 旧账号、图片配置和 Git 凭据迁移，待提交旧文件恢复，不同来源与错误密钥拒绝，更换模型、冷启和退出清除')
}finally{await stop();await fs.rm(root,{recursive:true,force:true})}
