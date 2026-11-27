import {lazy,Suspense,useEffect,useRef,useState} from 'react'
import {ChevronRight,FolderOpen,LoaderCircle,RefreshCw} from 'lucide-react'
import type {ModpackContentKind} from '../../src/shared/types'
import {packContentKinds,type PackContentPage} from '../shared/packContent'
import {isPlayerPresetPath} from '../shared/playerPreset'
import {rpc} from './bridge'
const PackShaders=lazy(()=>import('./PackShaders'))
const PackUiAssets=lazy(()=>import('./PackUiAssets'))
const PackWorlds=lazy(()=>import('./PackWorlds'))
const PackPlayerPreset=lazy(()=>import('./PackPlayerPreset'))
const PackOptimization=lazy(()=>import('./PackOptimization'))
const PackMigrationPreview=lazy(()=>import('./PackMigrationPreview'))

type Entry=PackContentPage['entries'][number]
const scopeLabels={common:'通用',client:'客户端',server:'服务端'}

export default function PackContentPanel({projectId,sourceId,onOpen,readOnly=false}:{projectId:string;sourceId:string;onOpen(entry:Entry):void;readOnly?:boolean}){
  const [kind,setKind]=useState<ModpackContentKind|''>('')
  const [query,setQuery]=useState('')
  const [result,setResult]=useState<PackContentPage>()
  const [error,setError]=useState('')
  const [loading,setLoading]=useState(true)
  const [scan,setScan]=useState(0)
  const [offset,setOffset]=useState(0)
  const [shader,setShader]=useState<string>()
  const [uiAsset,setUiAsset]=useState<Entry>()
  const [world,setWorld]=useState<string>()
  const [playerPreset,setPlayerPreset]=useState<Entry>()
  const [showMigration,setShowMigration]=useState(false)
  const lastScan=useRef('')

  useEffect(()=>{
    let active=true
    setLoading(true);setError('')
    const timer=setTimeout(()=>{
      const scanKey=projectId+':'+scan
      void rpc<PackContentPage>('project',{
        operation:'modpack_content',projectId,kind:kind||undefined,query,offset,
        refresh:lastScan.current!==scanKey
      }).then(page=>{
        if(active){
          lastScan.current=scanKey
          setResult(previous=>offset&&previous?{...page,entries:[...previous.entries,...page.entries]}:page)
        }
      }).catch(reason=>{if(active)setError(reason instanceof Error?reason.message:String(reason))})
        .finally(()=>{if(active)setLoading(false)})
    },150)
    return ()=>{active=false;clearTimeout(timer)}
  },[projectId,kind,query,scan,offset])

  return <section className="pack-modules" aria-label="整合包内容分类">
    <div className="file-toolbar">
      <select aria-label="内容分类" value={kind} onChange={event=>{setOffset(0);setKind(event.target.value as ModpackContentKind|'')}}>
        <option value="">全部内容</option>
        {Object.entries(packContentKinds).map(([value,label])=><option key={value} value={value}>{label}</option>)}
      </select>
      <button className="icon-button" aria-label="重新扫描内容" disabled={loading}
        onClick={()=>{setOffset(0);setScan(value=>value+1)}}><RefreshCw size={18}/></button>
    </div>
    <details className="task" onToggle={event=>{if(event.currentTarget.open)setShowMigration(true)}}>
      <summary>版本迁移</summary>
      {showMigration?<Suspense fallback={<div className="loading-row">正在打开</div>}>
        <PackMigrationPreview key={projectId} projectId={projectId} sourceId={sourceId} readOnly={readOnly}/>
      </Suspense>:null}
    </details>
    <label className="file-search"><input aria-label="按文件路径筛选" placeholder="按文件路径筛选" value={query}
      maxLength={120} onChange={event=>{setOffset(0);setQuery(event.target.value)}}/></label>
    {kind==='shaderpacks'?<Suspense fallback={<div className="loading-row">正在打开</div>}>
      <PackShaders key={projectId} projectId={projectId} readOnly={readOnly} selected={shader} onChanged={path=>{setShader(path);setOffset(0);setScan(value=>value+1)}}/>
    </Suspense>:null}
    {kind==='ui'&&uiAsset?<Suspense fallback={<div className="loading-row">正在打开</div>}>
      <PackUiAssets key={projectId+':'+uiAsset.path} projectId={projectId} path={uiAsset.path} readOnly={readOnly}
        onOpen={()=>onOpen(uiAsset)} onChanged={()=>{setOffset(0);setScan(value=>value+1)}}/>
    </Suspense>:null}
    {kind==='worlds'?<Suspense fallback={<div className="loading-row">正在打开</div>}>
      <PackWorlds key={projectId} projectId={projectId} selected={world} readOnly={readOnly}
        onImported={path=>{setWorld(path);setOffset(0);setScan(value=>value+1)}}
        onOpen={path=>onOpen({path,kind:'worlds',scope:'common',directory:true,present:true,editable:false})}/>
    </Suspense>:null}
    {kind==='client'&&playerPreset?<Suspense fallback={<div className="loading-row">正在打开</div>}>
      <PackPlayerPreset key={projectId+':'+playerPreset.path} projectId={projectId} path={playerPreset.path} readOnly={readOnly} onOpen={()=>onOpen(playerPreset)}/>
    </Suspense>:null}
    {kind==='client'?<Suspense fallback={<div className="loading-row">正在打开</div>}>
      <PackOptimization key={projectId} projectId={projectId} readOnly={readOnly}/>
    </Suspense>:null}
    <div className="file-list" aria-busy={loading}>
      {result?.entries.map(entry=><button key={entry.path} className="file-row search-result" disabled={loading||!entry.present}
        onClick={()=>{
          if(entry.kind==='shaderpacks'&&!entry.directory&&/\.zip$/i.test(entry.path)){
            setShader(entry.path);setOffset(0);setKind('shaderpacks')
          }else if(entry.kind==='ui'&&!entry.directory&&(entry.editable||/\.png$/i.test(entry.path))){
            setUiAsset(entry);setOffset(0);setKind('ui')
          }else if(entry.kind==='worlds'&&entry.directory){
            setWorld(entry.path);setOffset(0);setKind('worlds')
          }else if(entry.kind==='client'&&!entry.directory&&isPlayerPresetPath(entry.path)){
            setPlayerPreset(entry);setOffset(0);setKind('client')
          }else onOpen(entry)
        }}>
        <span style={{whiteSpace:'normal',overflowWrap:'anywhere'}}>
          {entry.path}
          <small>{packContentKinds[entry.kind]} · {scopeLabels[entry.scope]}
            {entry.ownerHint?` · 可能关联 ${entry.ownerHint.name}`:''}
            {entry.recordedOrigin?` · 来源记录 ${entry.recordedOrigin}`:''}
            {entry.present?'':' · 磁盘文件缺失'}
          </small>
        </span>
        {entry.present?<ChevronRight size={16}/>:null}
      </button>)}
      {loading?<div className="loading-row" role="status"><LoaderCircle size={17} className="spin"/>正在读取内容</div>:null}
      {!loading&&!error&&!result?.entries.length?<div className="empty"><FolderOpen size={25}/><p>没有匹配内容</p></div>:null}
      {!loading&&error?<p className="inline-error" role="alert">{error}</p>:null}
      {!loading&&!error&&result?.nextOffset!=null?<button className="load-more" onClick={()=>setOffset(result.nextOffset!)}>载入更多内容</button>:null}
    </div>
  </section>
}
