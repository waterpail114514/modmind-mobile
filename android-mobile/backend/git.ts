import {PrivateDocuments} from './privateDocuments'
import {nativeRuntimeEnv} from './nativeRuntimeEnv'
import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {spawnManaged,stopProcessTree} from '../../src/main/processTree'
import {assertManagedPath,MANAGED_DIRECTORIES} from './filePolicy'
import type {MobileWorkspace} from './workspace'
import type {MobileTransactions} from './transactions'
import {redactDiagnosticText} from '../../src/shared/redactDiagnosticText'
const digest=(value:unknown)=>createHash('sha256').update(typeof value==='string'?value:JSON.stringify(value)).digest('hex')
const readOperations=new Set(['status','diff','pr'])
export class MobileGit {
  private tail=Promise.resolve()
  constructor(private workspace:MobileWorkspace,private transactions:MobileTransactions,private documents=new PrivateDocuments(workspace.options.root)){}
  private async guard(dir:string){
    const dot=await fs.lstat(path.join(dir,'.git')).catch(e=>{if(e.code==='ENOENT')return null;throw e});if(dot&&(!dot.isDirectory()||dot.isSymbolicLink()))throw Error('Git 需为当前项目内的独立仓库，请先复制完整仓库')
    let count=0,total=0
    const walk=async(folder:string,depth:number,metadata=false):Promise<void>=>{if(depth>24)throw Error('Git 目录过深');for(const entry of await fs.readdir(folder,{withFileTypes:true})){if(++count>10000)throw Error('Git 操作最多扫描 10000 个条目');const file=path.join(folder,entry.name),stat=await fs.lstat(file);if(stat.isSymbolicLink()||stat.isFile()&&stat.nlink!==1)throw Error('Git 目录含链接文件，请先移到普通项目副本');if(stat.isDirectory()){if(!metadata&&MANAGED_DIRECTORIES.has(entry.name)&&entry.name!=='.git')continue;await walk(file,depth+1,metadata||entry.name==='.git')}else{total+=stat.size;if(total>256*1024*1024)throw Error('Git 工程超过手机 256 MiB 操作预算')}}}
    await walk(dir,0);if(dot){const config=await fs.readFile(path.join(dir,'.git/config'),'utf8');if(/\b(?:worktree|alternates|sshCommand|gitdir)\s*=/i.test(config)||await fs.stat(path.join(dir,'.git/objects/info/alternates')).catch(()=>null))throw Error('仓库使用外部路径，请先复制为独立仓库')}
    return Boolean(dot)
  }
  private async java(dir:string,input:any,signal?:AbortSignal){
    const home=this.workspace.options.javaHome||process.env.JAVA_HOME||path.join(process.env.PREFIX||'/data/data/com.termux/files/usr','lib/jvm/java-21-openjdk'),privateHome=path.join(this.workspace.options.root,'git-home');await fs.mkdir(privateHome,{recursive:true})
    const child=spawnManaged(path.join(home,'bin',process.platform==='win32'?'java.exe':'java'),['-Xmx192m','-Duser.home='+privateHome,'-Djava.awt.headless=true','-Dfile.encoding=UTF-8','-cp',path.join(this.workspace.options.runtime,'git','*'),'MobileGit'],{cwd:dir,windowsHide:true,env:{...nativeRuntimeEnv(),JAVA_HOME:home,HOME:privateHome,TMPDIR:privateHome},stdio:['pipe','pipe','pipe']})
    let output='',error='',tooLarge=false;const stop=()=>{void stopProcessTree(child)},timer=setTimeout(stop,90000);signal?.addEventListener('abort',stop,{once:true});child.stdin.on('error',()=>{});child.stdout.on('data',chunk=>{output+=chunk.toString('utf8');if(output.length>2*1024*1024){tooLarge=true;stop()}});child.stderr.on('data',chunk=>{if(error.length<4096)error+=chunk.toString('utf8')})
    const closed=new Promise<number|null>((resolve,reject)=>{child.once('error',reject);child.once('close',resolve)});closed.catch(()=>{});child.stdin.end(JSON.stringify({...input,dir}))
    try{await closed;signal?.throwIfAborted();if(tooLarge)throw Error('Git 输出超过容量限制');let value;try{value=JSON.parse(output)}catch{throw Error('Git 运行失败，请检查 Java 运行环境：'+redactDiagnosticText(error))}if(!value.ok)throw Error(redactDiagnosticText(String(value.error)).replaceAll(input.password||'\0','[凭据]'));return value.value}finally{clearTimeout(timer);signal?.removeEventListener('abort',stop)}
  }
  private credentialsFile(id:string){return 'git-credentials-'+id+'.private.json'}
  private async status(id:string,dir:string,signal?:AbortSignal){const exists=await this.guard(dir);if(!exists)return {initialized:false,revision:'uninitialized',files:[],branches:[],remotes:[]};const status=await this.java(dir,{operation:'status'},signal),snapshot=await this.transactions.scan(id,signal),index=await fs.readFile(path.join(dir,'.git/index')).catch(()=>Buffer.alloc(0));const revision=digest({snapshot:snapshot.revision,status,index:digest(index.toString('base64'))});return {...status,remotes:status.remotes.map((remote:any)=>({...remote,urls:remote.urls.map((address:string)=>{try{const url=new URL(address);return url.username||url.password||url.search||url.hash?'[凭据地址已隐藏，请重新配置 HTTPS 远端]':address}catch{return '[请重新配置 HTTPS 远端]'}})})),initialized:true,revision}}
  operate(id:string,input:any,signal?:AbortSignal){const run=this.tail.catch(()=>{}).then(()=>this.execute(id,input,signal));this.tail=run.then(()=>{},()=>{});return run}
  private async execute(id:string,input:any,signal?:AbortSignal){
    const project=await this.workspace.project(id),dir=project.path,op=input.operation,current=await this.status(id,dir,signal)
    if(op==='status')return current
    if(!readOperations.has(op)&&input.revision!==current.revision)throw Error('Git 或工程内容已更新，请重新检查；暂存内容保留')
    if(op==='init'){
      if(current.initialized)throw Error('当前项目已经有 Git 仓库')
      const result=await this.java(dir,input,signal),ignore=path.join(dir,'.gitignore'),previous=await fs.readFile(ignore,'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e})
      await fs.writeFile(ignore,previous+'\n# ModMind private/runtime files\n.modmind/\n.mobile-history/\n.gradle/\nbuild/\nrun/\nrun-server/\nexports/\nmobile.project.json\n**/.env\n**/*.pem\n**/*.key\n');return result
    }
    if(!current.initialized)throw Error('请先初始化 Git')
    if(op==='pr'){
      const remote=current.remotes.find((v:any)=>v.name===(input.remote||'origin')),url=new URL(remote?.urls[0]??'');if(url.protocol!=='https:'||url.username||url.password)throw Error('创建 PR 需要 HTTPS 远端地址');const repository=url.pathname.replace(/\.git$/,'').replace(/\/$/,'');if(!current.head||!current.branch||current.branch==='HEAD')throw Error('请先提交并切到命名分支');return {url:url.hostname==='github.com'?url.origin+repository+'/compare/'+encodeURIComponent(current.branch)+'?expand=1':url.hostname.includes('gitlab')?url.origin+repository+'/-/merge_requests/new?merge_request[source_branch]='+encodeURIComponent(current.branch):null,branch:current.branch,head:current.head,remote:remote.name}
    }
    for(const key of ['branch','remote'])if(input[key]&&(!/^[\w./-]{1,120}$/.test(input[key])||input[key].includes('..')||input[key].startsWith('-')||input[key].endsWith('/')))throw Error('Git 分支或远端名称无效')
    if(input.paths){if(input.paths.length>256)throw Error('每次最多暂存 256 个明确文件');for(const file of input.paths){assertManagedPath(file);if(/(?:^|\/)(?:\.env[^/]*|[^/]*(?:account|credential|secret|token)[^/]*\.(?:json|dat|db))$|\.(?:pem|key)$/i.test(file))throw Error('凭据文件保留在本机，请移出提交清单')}}
    if(input.path)assertManagedPath(input.path)
    if(['checkout','merge','rebase','pull'].includes(op)&&!current.clean)throw Error('请先提交当前改动，或在项目恢复记录中保存后继续；已有暂存保留')
    if(['merge','rebase','pull'].includes(op)&&current.state!=='SAFE')throw Error('请先继续或中止当前合并/变基')
    let credentials:any={}
    if(op==='credentials'){
      if(!input.remote||/[\r\n\0]/.test(input.username+input.password))throw Error('凭据格式无效');const file=this.credentialsFile(id),all=await this.documents.read<Record<string,{username:string;password:string}>>(file,{});all[input.remote]={username:input.username,password:input.password};await this.documents.write(file,all);return {saved:true}
    }
    if(op==='remote'||['fetch','pull','push'].includes(op)){
      const address=op==='remote'?input.url:current.remotes.find((v:any)=>v.name===input.remote)?.urls[0];let url:URL;try{url=new URL(address)}catch{throw Error('请配置 HTTPS Git 远端')};if(url.protocol!=='https:'||url.username||url.password||url.hash||url.search)throw Error('远端使用不含凭据的 HTTPS 地址，凭据单独保存');credentials=(await this.documents.read<Record<string,object>>(this.credentialsFile(id),{}))[input.remote]??{}
    }
    if(op==='diff')return this.java(dir,input,signal)
    if(op==='merge_abort'||op==='rebase_abort'){
      if(!String(current.state).startsWith(op.startsWith('merge')?'MERGING':'REBASING'))throw Error('没有对应的待中止操作');const snapshot=await this.transactions.scan(id,signal);return this.transactions.apply(id,'中止 Git 操作并保留恢复副本',snapshot.revision,signal,()=>this.java(dir,input,signal))
    }
    return this.java(dir,{...input,...credentials},signal)
  }
}
