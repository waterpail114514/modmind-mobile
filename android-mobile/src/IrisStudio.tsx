import {lazy,Suspense,useEffect,useRef,useState} from 'react'
import type {ShaderDocument,ShaderInventory,ShaderValidation} from '../../src/shared/shaderStudio'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import {rpc,mobileVisible,onMobileVisibility} from './bridge'
import type {Artifact} from './types'
import ArtifactResult from './ArtifactResult'
const CodeEditor=lazy(()=>import('./CodeEditor'))
const FinalPreview=lazy(()=>import('../../feature-plugins/shader-preview/components/FinalPreview'))

export default function IrisStudio({projectId,surface,onDraft}:{projectId:string;surface:'workspace'|'inspiration';onDraft(value:string):boolean}){
  const [packs,setPacks]=useState<string[]>([]),[more,setMore]=useState<number|null>(null),[target,setTarget]=useState('')
  const [pack,setPack]=useState(''),[name,setName]=useState(''),[source,setSource]=useState(''),[inv,setInv]=useState<ShaderInventory>()
  const [doc,setDoc]=useState<ShaderDocument>(),[draft,setDraft]=useState(''),[filter,setFilter]=useState('')
  type Search={matches:{path:string;line:number;snippet:string}[];largeFiles:number;nextOffset:number|null}
  const [hits,setHits]=useState<Search>(),[line,setLine]=useState<{line:number}>()
  const [check,setCheck]=useState<ShaderValidation>(),[artifact,setArtifact]=useState<Artifact>()
  const [sample,setSample]=useState<{source:string;revision:string}>(),[visible,setVisible]=useState(mobileVisible)
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('')
  const panel=useRef<HTMLDivElement>(null),dialog=useConfirmDialog()
  const call=<T,>(operation:string,fields={})=>rpc<T>('project',{operation,projectId,pack,...fields})
  async function list(offset=0){
    const rows=await rpc<{packs:string[];nextOffset:number|null;minecraftVersion:string}>('project',{operation:'iris_list',projectId,offset})
    setPacks(prev=>offset?[...prev,...rows.packs]:rows.packs);setMore(rows.nextOffset);setTarget(rows.minecraftVersion)
  }
  useEffect(()=>{void list().catch(e=>setError(e.message))
    const visibility=()=>setVisible(mobileVisible())
    return onMobileVisibility(visibility)
  },[projectId])
  const dirty=Boolean(doc&&draft!==doc.content)
  const discard=()=>!dirty||dialog.confirm({title:'放弃未保存的光影源码修改？',message:doc!.path,confirmLabel:'放弃修改',cancelLabel:'继续编辑'})
  useEffect(()=>{window.__modmindToolGuard=async()=>!busy&&await discard();return()=>{delete window.__modmindToolGuard}})
  async function run(work:()=>Promise<void>){
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{await work()}catch(e){setError(e instanceof Error?e.message:String(e))}finally{setBusy(false)}
  }
  function show(pack:string,inventory:ShaderInventory){
    setHits(undefined);setLine(undefined);setPack(pack);setInv(inventory);setDoc(undefined);setDraft('');setCheck(undefined);setSample(undefined);setArtifact(undefined)
  }
  async function openFile(file:string,at?:number){
    if(!file||!await discard())return
    const value=await call<ShaderDocument>('iris_read',{path:file})
    setDoc(value);setDraft(value.content);setLine(at?{line:at}:undefined)
  }
  async function apply(operation:string,fields={}){
    if(!await discard())return
    const value=await call<ShaderInventory>(operation,{revision:inv!.revision,...fields})
    show(pack,value);setNotice(operation==='iris_undo'?'已撤销光影修改':'光影选项已保存')
  }
  const matches=(s:string)=>s.toLowerCase().includes(filter.trim().toLowerCase())
  return <div ref={panel} className="mobile-iris">
    {packs.length>0&&<label className="field">项目内光影<select value={pack} disabled={busy} onChange={e=>{const key=e.target.value;if(key)void run(async()=>{if(await discard())show(key,await call('iris_inventory',{pack:key}))})}}><option value="">选择光影工程</option>{packs.map(n=><option key={n}>{n}</option>)}</select></label>}
    {more!==null&&<button disabled={busy} onClick={()=>void run(()=>list(more))}>更多工程</button>}
    <details open={!packs.length||undefined}><summary>新建或接管光影</summary><label className="field">工程 ID<input value={name} onChange={e=>setName(e.target.value)} placeholder="my_shader"/></label>
      <label className="field">已有源码目录（可选）<input value={source} onChange={e=>setSource(e.target.value)} placeholder="包含 shaders 的项目目录"/></label>
      <button className="primary-button" disabled={busy||!name} onClick={()=>void run(async()=>{if(!await discard())return;const key=name.trim();show(key,await call('iris_create',{pack:key,...(source.trim()?{source:source.trim()}:{})}));setSource('');setName('');await list()})}>{source.trim()?'接管为工程副本':'从 Iris 模板创建'}</button></details>
    {inv&&<>
      <p>Iris · Minecraft {target}</p>
      <button disabled={busy} onClick={()=>void run(async()=>{
        if(!await discard())return
        const context=await call<{draft:string}>('iris_context',{surface})
        if(!onDraft(context.draft))throw Error('请在当前会话空闲时重试，并为光影上下文保留草稿空间')
      })}>带入{surface==='workspace'?'工作台':'灵感台'}草稿</button>
      <label className="field">搜索文件或选项<input type="search" value={filter} maxLength={120} onChange={e=>{setFilter(e.target.value);setHits(undefined)}}/></label>
      <button disabled={busy||!filter.trim()} onClick={()=>void run(async()=>setHits(await call('iris_search',{query:filter})))}>查找源码内容</button>
      {hits&&<div><p>{hits.matches.length} 个匹配文件{hits.largeFiles?' · 跳过 '+hits.largeFiles+' 个超出编辑上限的文件':''}</p>
        {hits.matches.map(m=><button key={m.path} title={m.snippet} onClick={()=>void run(()=>openFile(m.path,m.line))}>{m.path} · 第 {m.line} 行</button>)}
        {hits.nextOffset!=null&&<button disabled={busy} onClick={()=>void run(async()=>{const page=await call<Search>('iris_search',{query:filter,offset:hits.nextOffset});setHits({...page,matches:[...hits.matches,...page.matches],largeFiles:hits.largeFiles+page.largeFiles})})}>继续查找</button>}</div>}
      <label className="field">着色源码<select disabled={busy} value={doc?.path??''} onChange={e=>void run(()=>openFile(e.target.value))}><option value="">选择文件</option>{inv.files.filter(f=>f.path.startsWith('shaders/')&&['shader','config','text'].includes(f.kind)&&matches(f.path)).map(f=><option key={f.path}>{f.path}</option>)}</select></label>
      {doc&&<><Suspense fallback={null}><CodeEditor key={doc.path} location={line} value={draft} onChange={setDraft} file={doc.path} dark={document.documentElement.dataset.theme==='dark'} readOnly={busy} eol={doc.content.includes('\r\n')?'\r\n':'\n'}/></Suspense>
        <button disabled={busy||!dirty} onClick={()=>void run(async()=>{const saved=await call<ShaderDocument>('iris_save',{path:doc.path,revision:doc.revision,content:draft});setDoc(saved);setDraft(saved.content);setSample(undefined);setArtifact(undefined);setCheck(undefined);setInv(await call('iris_inventory'));setNotice('源码已保存')})}>保存源码</button></>}
      <details><summary>选项与预设</summary>{inv.optionIssues.map((issue,i)=><p key={i}>{issue.path} · {issue.message}</p>)}
        {inv.options.filter(o=>matches(o.name+' '+o.title+' '+o.files.map(f=>f.path).join(' ')+' '+inv.optionGroups.filter(g=>g.options.includes(o.name)).map(g=>g.title).join(' '))).map(o=><label className="field" key={o.name}>{o.title} · {o.name}<small>{o.files.map(f=>f.path+':'+f.line).join('、')}</small><select aria-label={o.name} value={o.value} disabled={busy||dirty} onChange={e=>void run(()=>apply('iris_options',{values:{[o.name]:e.target.value}}))}>{o.values.map(v=><option key={v}>{v}</option>)}</select></label>)}
        {Object.entries(inv.profiles).map(([profile,values])=><details key={profile}><summary>{profile}</summary><p>{Object.entries(values).map(([k,v])=>k+' = '+v).join(' · ')}</p>
          {Object.entries(inv.profilePrograms[profile]??{}).map(([k,v])=><p key={k}>{k} · {v?'启用':'关闭'}</p>)}
          {inv.profileIssues[profile]?.map(message=><p className="inline-error" key={message}>{message}</p>)}
          <button disabled={busy||dirty||Boolean(inv.profileIssues[profile]?.length)} onClick={()=>void run(()=>apply('iris_options',{profile}))}>应用 {profile}</button></details>)}
        {inv.programs.map(p=>p.name.replace(/^shaders\//,'')).map(program=><label className="field" key={program}>{program}<select aria-label={program} disabled={busy||dirty||inv.configurationConditional} value={inv.programConditions[program]??''} onChange={e=>void run(()=>apply('iris_options',{programs:{[program]:e.target.value==='true'}}))}><option value={['true','false'].includes(inv.programConditions[program])?'':inv.programConditions[program]??''} disabled>{inv.programConditions[program]&&!['true','false'].includes(inv.programConditions[program])?inv.programConditions[program]:'沿用原配置'}</option><option value="true">启用</option><option value="false">关闭</option></select></label>)}</details>
      <div className="test-actions"><button disabled={busy||dirty} onClick={()=>void run(async()=>{setCheck(await call('iris_check'))})}>校验光影</button>
        <button disabled={busy||dirty} onClick={()=>void run(async()=>{if(sample)setSample(undefined);else setSample(await call('iris_final'))})}>{sample?'关闭示例':'预览 final'}</button>
        <button disabled={busy||dirty} onClick={()=>void run(async()=>{if(await dialog.confirm({title:'撤销最近光影修改？',message:pack,confirmLabel:'撤销修改',cancelLabel:'取消'}))await apply('iris_undo',{confirmed:true})})}>撤销修改</button>
        <button disabled={busy||dirty} onClick={()=>void run(async()=>{const result=await call<{artifact:Artifact}>('iris_export',{revision:inv.revision});setArtifact(result.artifact)})}>生成光影 ZIP</button></div>
      {check&&<section><p>{check.status==='failed'?'检查未通过':check.status==='syntax-checked'?'GLSL 语法已检查':'结构已检查'} · {check.parsed} 个已解析阶段</p>{check.issues.map((i,n)=><p key={n}>{i.path}{i.line?':'+i.line:''} · {i.message}</p>)}</section>}
      {sample&&visible&&!dirty&&<Suspense fallback={<p>正在准备预览</p>}><div data-source-revision={sample.revision}><FinalPreview source={sample.source}/><button disabled={busy} onClick={()=>void run(async()=>{
        const gpu=panel.current?.querySelector<HTMLCanvasElement>('canvas[data-shader-rendered="true"]')
        if(!gpu?.dataset.shaderSourceHash)throw Error('示例画面尚未就绪')
        const shot=document.createElement('canvas'),scale=Math.min(1,480/gpu.width,360/gpu.height)
        shot.width=Math.max(1,Math.round(gpu.width*scale));shot.height=Math.max(1,Math.round(gpu.height*scale))
        shot.getContext('2d')!.drawImage(gpu,0,0,shot.width,shot.height)
        const receipt=await call<{artifact:Artifact}>('iris_capture',{revision:sample.revision,sourceHash:gpu.dataset.shaderSourceHash,image:shot.toDataURL('image/png')})
        setArtifact(receipt.artifact);setNotice('已保存当前 final 示例截图')
      })}>保存示例截图</button></div></Suspense>}
      {artifact&&<ArtifactResult artifact={artifact}/>}
    </>}
    {notice&&<p role="status">{notice}</p>}{error&&<p className="inline-error" role="alert">{error}</p>}
    {dialog.dialog}
  </div>
}
