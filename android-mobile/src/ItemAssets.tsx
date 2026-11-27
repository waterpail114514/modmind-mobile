import {lazy,Suspense,useCallback,useEffect,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {MobileItemAssets} from '../shared/itemAssets'
import type {ManagedItem} from '../../src/shared/itemEditor'
import TransactionHistory from './TransactionHistory'
import {native,rpc} from './bridge'

type Draft={itemId:string;chineseName:string;englishName:string;sourcePath:string;texture:string;mode:'create'|'update'}&Pick<ManagedItem,'kind'|'stackSize'|'durability'|'tier'|'attackDamage'|'attackSpeed'|'armorSlot'|'armorMaterial'>
const ItemReference=lazy(()=>import('./ItemReference'))
const errorText=(error:unknown)=>error instanceof Error?error.message:String(error)
const kinds={item:'普通物品',sword:'剑',pickaxe:'镐',axe:'斧',shovel:'锹',hoe:'锄',armor:'护甲'}
const armorTexture=(material:Draft['armorMaterial'],slot:Draft['armorSlot'])=>'minecraft:item/'+(material==='gold'?'golden':material==='chain'?'chainmail':material)+'_'+slot
const blank=():Draft=>({itemId:'',chineseName:'',englishName:'',sourcePath:'',texture:'minecraft:item/iron_ingot',mode:'create',kind:'item',stackSize:64,durability:0,tier:'iron',attackDamage:3,attackSpeed:-2.4,armorSlot:'helmet',armorMaterial:'iron'})

export default function ItemAssets({projectId,readOnly,onFile}:{projectId:string;readOnly:boolean;onFile(path:string):void}){
  const [current,setCurrent]=useState<MobileItemAssets>()
  const [draft,setDraft]=useState<Draft>()
  const [dirty,setDirty]=useState(false)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const [preview,setPreview]=useState(false)
  const {confirm,dialog}=useConfirmDialog()
  const read=useCallback((itemId?:string)=>rpc<MobileItemAssets>('project',{operation:'item_assets',projectId,itemId}),[projectId])
  const guard=useCallback(async()=>!busy&&(!dirty||await confirm({title:'放弃物品草稿？',message:'未保存的名称和贴图选择会丢失。',confirmLabel:'放弃修改',cancelLabel:'继续编辑'})),[busy,dirty,confirm])
  const leave=useCallback(()=>{
    void guard().then(allowed=>{if(allowed){setDraft(undefined);setDirty(false);setPreview(false);setError('');setNotice('')}})
  },[guard])

  useEffect(()=>{
    let active=true
    void read().then(value=>{if(active)setCurrent(value)}).catch(error=>{if(active)setError(errorText(error))})
    return()=>{active=false}
  },[read])
  useEffect(()=>{
    window.__modmindToolGuard=guard
    window.__modmindToolBack=()=>{if(!draft)return false;leave();return true}
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[draft,guard,leave])

  const run=async(action:()=>Promise<void>)=>{
    if(busy)return
    setBusy(true);setError('');setNotice('')
    try{await action()}catch(error){setError(errorText(error))}
    finally{setBusy(false)}
  }
  const load=(value:MobileItemAssets,itemId:string)=>{
    const item=value.items.find(item=>item.id===itemId)!
    setCurrent(value)
    setDraft({...blank(),kind:item.kind,stackSize:item.stackSize,durability:item.durability,tier:item.tier??'iron',attackDamage:item.attackDamage??3,attackSpeed:item.attackSpeed??-2.4,armorSlot:item.armorSlot??'helmet',armorMaterial:item.armorMaterial??'iron',itemId,chineseName:item.name,englishName:item.englishName,texture:item.texture.startsWith('minecraft:')?item.texture:'',sourcePath:'',mode:'update'})
    setDirty(false);setPreview(false)
  }
  const update=(change:Partial<Draft>)=>{
    setDraft(value=>value?{...value,...change}:value);setDirty(true);setError('');setNotice('')
  }
  const pick=()=>void run(async()=>{
    const result=await native<{path?:string}>('pickAsset',{projectId,directory:''})
    if(result.path)update({sourcePath:result.path})
  })
  const save=()=>void run(async()=>{
    if(!current||!draft||readOnly)return
    const value=await rpc<MobileItemAssets>('project',{operation:'item_asset_save',projectId,itemRevision:current.revision,...draft,sourcePath:draft.sourcePath.trim()||undefined,texture:draft.sourcePath.trim()?undefined:draft.texture.trim()||undefined})
    load(value,draft.itemId)
    setNotice('已保存并回读中英文名称与物品资源')
  })
  const evidence=draft?.mode==='update'?current?.evidence:undefined
  return <div className="panel-scroll data-packs">
    {draft?<>
      <button className="text-button" disabled={busy} onClick={leave}>返回物品</button>
      <form className="data-pack-fields" onSubmit={event=>{event.preventDefault();save()}}>
        <label className="field">物品标识<input required pattern="[a-z0-9_]+" maxLength={64} disabled={busy} readOnly={draft.mode==='update'||readOnly} value={draft.itemId} onChange={event=>update({itemId:event.target.value})}/></label>
        <label className="field">中文名称<input required maxLength={80} disabled={busy} readOnly={readOnly} value={draft.chineseName} onChange={event=>update({chineseName:event.target.value})}/></label>
        <label className="field">英文名称<input required maxLength={80} disabled={busy} readOnly={readOnly} value={draft.englishName} onChange={event=>update({englishName:event.target.value})}/></label>
        <label className="field">类型<select disabled={busy||readOnly} value={draft.kind} onChange={event=>{const kind=event.target.value as ManagedItem['kind'];update({kind,stackSize:kind==='item'?64:1,durability:kind==='item'?0:250,texture:kind==='armor'?'minecraft:item/iron_helmet':kind==='item'?'minecraft:item/iron_ingot':'minecraft:item/iron_'+kind})}}>{Object.entries(kinds).map(([kind,label])=><option key={kind} value={kind}>{label}</option>)}</select></label>
        <label className="field">堆叠上限<input type="number" min={1} max={99} disabled={busy||readOnly} value={draft.stackSize} onChange={event=>update({stackSize:Number(event.target.value)})}/></label>
        <label className="field">耐久<input type="number" min={0} max={100000} disabled={busy||readOnly} value={draft.durability} onChange={event=>update({durability:Number(event.target.value),...(Number(event.target.value)>0?{stackSize:1}:{})})}/></label>
        {!['item','armor'].includes(draft.kind)?<>
          <label className="field">工具等级<select disabled={busy||readOnly} value={draft.tier} onChange={event=>update({tier:event.target.value as ManagedItem['tier']})}>{['wood','stone','iron','gold','diamond','netherite'].map(v=><option key={v}>{v}</option>)}</select></label>
          <label className="field">攻击伤害<input type="number" min={0} max={100} step="any" disabled={busy||readOnly} value={draft.attackDamage} onChange={event=>update({attackDamage:Number(event.target.value)})}/></label>
          <label className="field">攻击速度修正<input type="number" min={-4} max={4} step="any" disabled={busy||readOnly} value={draft.attackSpeed} onChange={event=>update({attackSpeed:Number(event.target.value)})}/></label>
        </>:null}
        {draft.kind==='armor'?<>
          <label className="field">护甲部位<select disabled={busy||readOnly} value={draft.armorSlot} onChange={event=>{const armorSlot=event.target.value as ManagedItem['armorSlot'];update({armorSlot,texture:armorTexture(draft.armorMaterial,armorSlot)})}}>{['helmet','chestplate','leggings','boots'].map(v=><option key={v}>{v}</option>)}</select></label>
          <label className="field">护甲材质<select disabled={busy||readOnly} value={draft.armorMaterial} onChange={event=>{const armorMaterial=event.target.value as ManagedItem['armorMaterial'];update({armorMaterial,texture:armorTexture(armorMaterial,draft.armorSlot)})}}>{['leather','chain','iron','gold','diamond','netherite'].map(v=><option key={v}>{v}</option>)}</select></label>
        </>:null}
        {!readOnly?<>
          <label className="field">原版贴图<input maxLength={120} disabled={busy} value={draft.texture} onChange={event=>update({texture:event.target.value})} placeholder="minecraft:item/iron_ingot"/></label>
          <label className="field">项目贴图路径<input maxLength={512} disabled={busy} value={draft.sourcePath} onChange={event=>update({sourcePath:event.target.value})} placeholder="选择 PNG 可替换原版贴图"/></label>
          <div className="section-toolbar">
            <button type="button" className="text-button" disabled={busy} onClick={pick}>导入 PNG</button>
            <button className="primary-button" disabled={busy||!dirty}>{busy?'正在保存':'保存物品资源'}</button>
          </div>
          {draft.mode==='update'?<button type="button" className="text-button danger" disabled={busy} onClick={()=>void run(async()=>{if(await confirm({title:'删除 '+draft.chineseName+'？',message:'移除注册代码、语言键和模型。已导入的贴图保留，可从事务历史恢复物品。',confirmLabel:'删除物品',cancelLabel:'保留'})){setCurrent(await rpc<MobileItemAssets>('project',{operation:'item_asset_remove',projectId,itemId:draft.itemId,itemRevision:current!.revision,confirmed:true}));setDraft(undefined);setDirty(false)}})}>删除物品</button>:null}
        </>:null}
      </form>
      {evidence?<>
        <details>
          <summary>实际资源</summary>
          {Object.entries(evidence.names).map(([locale,item])=><div key={locale}>
            <p style={{overflowWrap:'anywhere'}}>{locale} · {item.value??'缺失'}</p>
            <button className="text-button" aria-label={'打开 '+locale+' 语言文件'} onClick={()=>void guard().then(ok=>{if(ok)onFile(item.path)})}>查看语言文件</button>
          </div>)}
          <p className="muted" style={{overflowWrap:'anywhere'}}>{evidence.model.texture}</p>
          <button className="text-button" onClick={()=>void guard().then(ok=>{if(ok)onFile(evidence.model.path)})}>查看模型文件</button>
        </details>
        {evidence.diagnostics.map((item,index)=><div key={index}>
          <p className="inline-error">{item.path} · {item.message}</p>
          <button className="text-button" onClick={()=>void guard().then(ok=>{if(ok)onFile(item.path)})}>查看源位置</button>
        </div>)}
        <button className="text-button" aria-expanded={preview} onClick={()=>setPreview(value=>!value)}>物品参照</button>
        {preview?<Suspense fallback={<div className="loading-row">正在打开物品参照</div>}><ItemReference projectId={projectId} itemId={evidence.id}/></Suspense>:null}
      </>:null}
    </>:current?.supported?<>
      {!readOnly?<button className="text-button" disabled={busy} onClick={()=>{setDraft(blank());setDirty(false);setError('')}}>新建物品</button>:null}
      {current.items.map(item=><button className="file-row" key={item.id} disabled={busy} onClick={()=>void run(async()=>load(await read(item.id),item.id))}>
        <span>{item.name}<small className="muted" style={{display:'block'}}>{item.id} · {kinds[item.kind]}</small></span>
      </button>)}
      <TransactionHistory projectId={projectId} readOnly={readOnly} revision={current.revision} onRestore={()=>void read().then(setCurrent).catch(error=>setError(errorText(error)))}/>
    </>:current?<p className="muted">{current.reason}</p>:!error?<div className="loading-row" role="status">正在读取物品资源</div>:null}
    {notice?<p className="muted" role="status">{notice}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {error&&!current?<button className="text-button" disabled={busy} onClick={()=>void run(async()=>setCurrent(await read()))}>重试</button>:null}
    {dialog}
  </div>
}
