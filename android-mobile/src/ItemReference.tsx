import {useEffect,useState} from 'react'
import {ImageIcon} from 'lucide-react'
import type {ManagedItem} from '../../src/shared/itemEditor'
import {catalogKinds, type ItemReference as Reference} from '../shared/itemCatalog'
import {rpc} from './bridge'

type Pack={id:string;name:string;error?:string}
const message=(reason:unknown)=>reason instanceof Error?reason.message:String(reason)

export default function ItemReference({projectId,itemId,version,projectItem}:{projectId:string;itemId:string;version?:string;projectItem?:ManagedItem}){
  const [packId,setPackId]=useState('')
  const [packs,setPacks]=useState<Pack[]>()
  const [value,setValue]=useState<Reference>()
  const [error,setError]=useState('')
  const [packError,setPackError]=useState('')
  const [reload,setReload]=useState(0)
  const [loading,setLoading]=useState(true)

  useEffect(()=>{
    let current=true
    setLoading(true);setError('');setValue(undefined)
    void rpc<Reference>('query',{operation:'item_reference',projectId,itemId,version,packId:packId||undefined})
      .then(result=>{if(current)setValue(result)})
      .catch(reason=>{if(current)setError(message(reason))})
      .finally(()=>{if(current)setLoading(false)})
    return()=>{current=false}
  },[projectId,itemId,version,packId,reload])

  const showSources=async()=>{
    setPackError('')
    try{setPacks((await rpc<{packs:Pack[]}>('project',{operation:'resource_packs',projectId})).packs)}
    catch(reason){setPackError(message(reason))}
  }
  const item=value?.item??projectItem
  const durability=item&&('durability' in item?item.durability:item.maxDurability)
  return <section aria-label="物品参照" aria-busy={loading}>
    <div className="file-row">
      <div style={{width:32,height:32,flexShrink:0,display:'grid',placeItems:'center'}}>
        {value?.dataUrl?<img alt={value.displayName??itemId} width={32} height={32} style={{objectFit:'contain',imageRendering:'pixelated'}} src={value.dataUrl}/>:<ImageIcon aria-hidden="true" size={20}/>}
      </div>
      <span><strong>{value?.displayName??projectItem?.name??itemId}</strong>{value?.displayName||projectItem?<small className="muted" style={{display:'block'}}>{itemId}</small>:null}</span>
    </div>
    {loading?<p className="muted" role="status">正在读取物品参照</p>:null}
    {item&&value?<p className="muted">Java {value.version} · {catalogKinds[item.kind]} · 堆叠 {item.stackSize}{durability ? ' · 耐久 ' + durability : ''}</p>:null}
    {value?.icon?<p className="muted" style={{overflowWrap:'anywhere'}}>{value.icon.blockTexture?'方块表面贴图 · ':''}{value.icon.packId} / {value.icon.path}</p>:null}
    {value&&!value.icon?<p className="muted">当前来源没有可预览的本地图标</p>:null}
    {value?.diagnostics.length?<details>
      <summary>来源诊断</summary>
      {value.diagnostics.map((item,index)=><p className="muted" style={{overflowWrap:'anywhere'}} key={index}>{item.message}{item.path?' · '+item.path:''}</p>)}
    </details>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {packError?<p className="inline-error" role="alert">{packError}</p>:null}
    {!loading&&!value?.icon?<button className="text-button" onClick={()=>setReload(value=>value+1)}>重试图标</button>:null}
    {packs?<label className="field">图标来源<select aria-label="图标来源" value={packId} onChange={event=>setPackId(event.target.value)}>
      <option value="">当前项目资源</option>
      {packs.map(pack=><option key={pack.id} value={pack.id} disabled={Boolean(pack.error)}>{pack.name}</option>)}
    </select></label>:<button className="text-button" onClick={()=>void showSources()}>选择资源包</button>}
  </section>
}
