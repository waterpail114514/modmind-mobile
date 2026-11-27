import {useCallback,useEffect,useState} from 'react'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
import type {PatchouliBookInput,PatchouliBookSource} from '../../src/shared/patchouli'
import {rpc} from './bridge'

type Props={projectId:string;readOnly:boolean}
type Category=PatchouliBookInput['categories'][number]
type Entry=Category['entries'][number]
type Catalog={books:PatchouliBookSource[];truncated:boolean;runtime:{state:'untested';missing:string[]}}
const key=(book:PatchouliBookSource)=>book.namespace+':'+book.bookId+'/'+book.locale
const blank=():PatchouliBookInput=>({bookId:'',locale:'en_us',name:'',landingText:'',categories:[]})

function nextId(prefix:string,entries:readonly {id:string}[]){
  let index=1
  while(entries.some(entry=>entry.id===prefix+'_'+index))index++
  return prefix+'_'+index
}

export default function PatchouliBooks({projectId,readOnly}:Props){
  const [catalog,setCatalog]=useState<Catalog>()
  const [book,setBook]=useState<PatchouliBookInput>()
  const [categoryId,setCategoryId]=useState('')
  const [entryId,setEntryId]=useState('')
  const [dirty,setDirty]=useState(false)
  const [busy,setBusy]=useState(false)
  const [notice,setNotice]=useState('')
  const [error,setError]=useState('')
  const {confirm,dialog}=useConfirmDialog()
  const category=book?.categories.find(item=>item.id===categoryId)
  const entry=category?.entries.find(item=>item.id===entryId)
  const request=<T,>(operation:string,input:object={})=>rpc<T>('project',{operation,projectId,...input})
  const refresh=useCallback(()=>rpc<Catalog>('project',{operation:'patchouli_books',projectId}),[projectId])
  const guard=useCallback(async()=>!busy&&(!dirty||await confirm({title:'放弃未保存的修改？',message:'已保存的指南书会保留。',confirmLabel:'放弃修改',cancelLabel:'继续编辑'})),[busy,dirty,confirm])

  useEffect(()=>{
    let current=true
    void refresh().then(value=>{if(current)setCatalog(value)}).catch(reason=>{if(current)setError(reason.message)})
    return()=>{current=false}
  },[refresh])
  useEffect(()=>{
    window.__modmindToolGuard=guard
    window.__modmindToolBack=()=>{
      if(!book)return false
      void guard().then(allowed=>{if(allowed){setBook(undefined);setDirty(false);setNotice('')}})
      return true
    }
    return()=>{delete window.__modmindToolGuard;delete window.__modmindToolBack}
  },[book,guard])

  const run=async(action:()=>Promise<void>)=>{
    setBusy(true);setError('');setNotice('')
    try{await action()}catch(reason){setError(reason instanceof Error?reason.message:String(reason))}finally{setBusy(false)}
  }
  const chooseCategory=(next?:Category)=>{setCategoryId(next?.id??'');setEntryId(next?.entries[0]?.id??'')}
  const chooseBook=(next:PatchouliBookInput)=>{setBook(next);chooseCategory(next.categories[0]);setDirty(false)}
  const open=async(source:PatchouliBookSource)=>{
    if(!await guard())return
    void run(async()=>chooseBook(await request<PatchouliBookInput>('patchouli_read',source)))
  }
  const update=(change:Partial<PatchouliBookInput>)=>{
    setBook(current=>current?{...current,...change}:current);setDirty(true);setNotice('')
  }
  const updateCategory=(change:Partial<Category>)=>{
    if(!book||!category)return
    update({categories:book.categories.map(item=>item.id===category.id?{...item,...change}:item)})
  }
  const updateEntry=(change:Partial<Entry>)=>{
    if(!entry||!category)return
    updateCategory({entries:category.entries.map(item=>item.id===entry.id?{...item,...change}:item)})
  }
  const addCategory=()=>{
    if(!book)return
    const next={id:nextId('category',book.categories),name:'新分类',description:'',icon:'minecraft:book',entries:[]}
    update({categories:[...book.categories,next]});chooseCategory(next)
  }
  const addEntry=()=>{
    if(!category)return
    const next={id:nextId('entry',category.entries),name:'新条目',icon:'minecraft:book',text:''}
    updateCategory({entries:[...category.entries,next]});setEntryId(next.id)
  }
  const save=()=>{
    if(!book||readOnly)return
    void run(async()=>{
      const saved=await request<{paths:string[];book:PatchouliBookInput}>('patchouli_save',{book})
      setBook(saved.book);setDirty(false);setNotice(`已保存并回读 ${saved.paths.length} 个文件`)
      setCatalog(await refresh())
    })
  }

  return <div className="panel-scroll data-packs">
    {book?<>
      <button className="text-button" disabled={busy} onClick={()=>void guard().then(allowed=>{if(allowed){setBook(undefined);setDirty(false);setNotice('')}})}>返回指南书</button>
      <form onSubmit={event=>{event.preventDefault();save()}}>
        <label className="field">书籍标识<input required value={book.bookId} maxLength={63} readOnly={readOnly||Boolean(book.baseline)} disabled={busy} onChange={event=>update({bookId:event.target.value})}/></label>
        <label className="field">书籍名称<input required maxLength={180} value={book.name} readOnly={readOnly} disabled={busy} onChange={event=>update({name:event.target.value})}/></label>
        <label className="field">首页文本<textarea aria-label="首页文本" required rows={3} maxLength={24000} value={book.landingText} readOnly={readOnly} disabled={busy} onChange={event=>update({landingText:event.target.value})}/></label>
        <div className="section-toolbar">
          {!readOnly?<button type="button" className="text-button" disabled={busy||book.categories.length>=32} onClick={addCategory}>新增分类</button>:null}
          {!readOnly&&category?<button type="button" className="text-button" disabled={busy||category.entries.length>=48} onClick={addEntry}>新增条目</button>:null}
        </div>
        {category?<>
          <label className="field">分类<select value={categoryId} onChange={event=>chooseCategory(book.categories.find(item=>item.id===event.target.value))}>{book.categories.map(item=><option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}</select></label>
          <label className="field">分类名称<input required value={category.name} maxLength={180} readOnly={readOnly} disabled={busy} onChange={event=>updateCategory({name:event.target.value})}/></label>
          <label className="field">分类图标<input required value={category.icon} maxLength={180} readOnly={readOnly} disabled={busy} onChange={event=>updateCategory({icon:event.target.value})}/></label>
          <label className="field">分类说明<textarea aria-label="分类说明" rows={2} maxLength={24000} value={category.description??''} readOnly={readOnly} disabled={busy} onChange={event=>updateCategory({description:event.target.value})}/></label>
        </>:null}
        {category&&entry?<>
          <label className="field">条目<select value={entryId} onChange={event=>setEntryId(event.target.value)}>{category.entries.map(item=><option key={item.id} value={item.id}>{item.name} · {item.id}</option>)}</select></label>
          <label className="field">条目名称<input required maxLength={180} value={entry.name} readOnly={readOnly} disabled={busy} onChange={event=>updateEntry({name:event.target.value})}/></label>
          <label className="field">条目图标<input required maxLength={180} value={entry.icon} readOnly={readOnly} disabled={busy} onChange={event=>updateEntry({icon:event.target.value})}/></label>
          <label className="field">正文<textarea aria-label="正文" rows={5} maxLength={24000} value={entry.text} readOnly={readOnly} disabled={busy} onChange={event=>updateEntry({text:event.target.value,pages:undefined})}/></label>
        </>:null}
        {!readOnly?<button className="primary-button" disabled={busy||!dirty}>保存指南书</button>:null}
      </form>
    </>:<>
      {!readOnly?<button className="text-button" disabled={busy||!catalog} onClick={()=>{chooseBook(blank());setNotice('')}}>新建指南书</button>:null}
      {catalog?.books.length?<label className="field">打开指南书<select value="" disabled={busy} onChange={event=>{const source=catalog.books.find(item=>key(item)===event.target.value);if(source)void open(source)}}><option value="">选择书籍与语言</option>{catalog.books.map(source=><option key={key(source)} value={key(source)}>{source.namespace}:{source.bookId} · {source.locale}</option>)}</select></label>:catalog?<p className="muted">当前项目还没有 KubeJS 布局的指南书。</p>:!error?<p role="status" className="muted">正在读取指南书</p>:<button className="text-button" disabled={busy} onClick={()=>void run(async()=>setCatalog(await refresh()))}>重试</button>}
      {catalog?.truncated?<p className="muted">书籍或语言超过显示上限。</p>:null}
    </>}
    {catalog?<p className="muted">游戏加载待验证{catalog.runtime.missing.length?` · 整合包清单缺少 ${catalog.runtime.missing.join('、')}`:''}</p>:null}
    {notice?<p className="muted" role="status">{notice}</p>:null}
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {dialog}
  </div>
}
