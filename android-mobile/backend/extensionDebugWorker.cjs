const {workerData,parentPort}=require('node:worker_threads')
const {newQuickJSWASMModuleFromVariant}=require('quickjs-emscripten-core')
const variant=require('@jitl/quickjs-singlefile-cjs-release-sync').default

// This function is evaluated inside QuickJS. No Node functions or host objects cross into the guest.
async function invoke(code,request){
  const {project,input,operation,handler,permission}=request
  const files=Object.assign(Object.create(null),request.files)
  const events=[],logs=[]
  function nameOf(path){
    if(typeof path!=='string')throw Error('测试文件路径无效')
    const name=path.startsWith('/test-project/')?path.slice(14):path
    if(name.length>240||!name||name.split('/').some(p=>!p||p==='.'||p==='..'||/[\\:\u0000-\u001f]/.test(p)))throw Error('测试文件路径无效')
    return name
  }
  const fs={
    async readFile(path,encoding){if(!['utf8','utf-8'].includes(encoding))throw Error('测试项目只读写 UTF-8 文本');const name=nameOf(path);if(!Object.hasOwn(files,name))throw Error('测试文件不存在');return files[name]},
    async writeFile(path,text){const name=nameOf(path);if(permission!=='write'||name==='modmind.project.json')throw Error('测试文件只读');if(typeof text!=='string'||text.length>65536)throw Error('测试文件容量超限');files[name]=text},
  }
  function resolve(name){
    if(name==='node:fs/promises'||name==='fs/promises'){
      if(request.standalone){const denied=async()=>{throw Error('独立工具没有文件权限')};return {readFile:denied,writeFile:denied}}
      return fs
    }
    if(name==='node:path'||name==='path')return {join:(...parts)=>parts.join('/').replace(/\/{2,}/g,'/')}
    throw Error('此模块不在离线测试范围内 · '+name)
  }
  const output=(...values)=>{if(logs.length<20)logs.push(values.map(v=>typeof v==='string'?v:JSON.stringify(v)).join(' ').slice(0,400))}
  const module={exports:{}}
  new Function('module','exports','require','console',code)(module,module.exports,resolve,{log:output,info:output,warn:output,error:output})
  const projectPath=request.standalone?null:'/test-project'
  const runtime=module.exports.activate({pluginId:request.plugin,projectRoot:()=>projectPath,pluginDirectory:'/plugin',userDataDir:projectPath,assetBaseUrl:'',emitEvent:(name,data)=>{if(events.length<20&&request.events.includes(name))events.push({name,data})}})
  if(!runtime||typeof runtime.then==='function')throw Error('activate 需要同步返回扩展运行时')
  let value
  try{
    if(operation==='create'){
      const provider=runtime.studios?.[handler]
      if(handler&&typeof provider?.templateFiles!=='function')throw Error('测试工作台缺少文件模板')
      const created=handler?await provider.templateFiles(project,true):{}
      if(!created||Array.isArray(created)||typeof created!=='object')throw Error('测试模板需要返回文件表')
      for(const [name,text] of Object.entries(created))await fs.writeFile(name,text)
      value={created:true}
    }else{
      await runtime.projectChanged?.(projectPath)
      const action=Object.hasOwn(runtime.actions??{},handler)?runtime.actions[handler]:Object.hasOwn(runtime,handler)?runtime[handler]:null
      if(typeof action!=='function')throw Error('扩展未实现这个动作')
      value=await action.call(runtime,input,{projectPath,readOnly:permission==='read',surface:request.surface})
    }
  }finally{await runtime.dispose?.()}
  return JSON.stringify({value:value??null,files,events,logs})
}
async function main(){
  const engine=await newQuickJSWASMModuleFromVariant(variant),runtime=engine.newRuntime()
  runtime.setMemoryLimit(16*1024*1024);runtime.setMaxStackSize(256*1024)
  const deadline=Date.now()+1700
  runtime.setInterruptHandler(()=>Date.now()>deadline)
  const ctx=runtime.newContext()
  const evaluate=code=>ctx.unwrapResult(ctx.evalCode(code,'extension-debug.js',{type:'global'}))
  try{
    for(const [name,data] of Object.entries({guestCode:workerData.code,guestRequest:JSON.stringify(workerData.request)})){
      const value=ctx.newString(data);ctx.setProp(ctx.global,name,value);value.dispose()
    }
    evaluate('var responseText, errorText; ('+invoke.toString()+')(guestCode,JSON.parse(guestRequest)).then(v=>responseText=v,e=>errorText=String(e.message||e))').dispose()
    while(runtime.hasPendingJob()&&Date.now()<deadline)runtime.executePendingJobs(16).unwrap()
    if(Date.now()>=deadline)throw Error('扩展调试超时')
    const data=evaluate('JSON.stringify({responseText,errorText})')
    let packet
    try{packet=JSON.parse(ctx.getString(data))}finally{data.dispose()}
    if(packet.errorText)throw Error(String(packet.errorText).slice(0,1200))
    if(typeof packet.responseText!=='string'||Buffer.byteLength(packet.responseText)>256*1024)throw Error('调试结果未完成或超出容量')
    parentPort.postMessage({ok:true,result:JSON.parse(packet.responseText)})
  }finally{ctx.dispose();runtime.dispose()}
}
main().catch(error=>parentPort.postMessage({ok:false,error:String(error?.message??error).slice(0,1200)}))
