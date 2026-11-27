import {useEffect,useRef,useState} from 'react'
import {Folder,File,ArrowLeft} from 'lucide-react'
import {rpc} from './bridge'
import Sheet from './Sheet'
import type {FileEntry} from './types'
import type {MobileAttachment} from '../shared/attachments'
export default function AttachmentPicker({projectId,onPick,close}:{projectId:string;onPick(value:MobileAttachment):void;close():void}) {
  const [directory,setDirectory]=useState(''),[entries,setEntries]=useState<FileEntry[]>([]),[next,setNext]=useState<number|null>(null)
  const [preview,setPreview]=useState<MobileAttachment>(),[error,setError]=useState(''),[busy,setBusy]=useState(false),[loading,setLoading]=useState(false)
  const request=useRef(0)
  const load=async(offset=0)=> {
    const token=++request.current;setLoading(true);setError('')
    try{const page=await rpc<{entries:FileEntry[];nextOffset:number|null}>('query',{operation:'files',projectId,path:directory,offset});if(token===request.current){setEntries(old=>offset?[...old,...page.entries]:page.entries);setNext(page.nextOffset)}}catch(e){if(token===request.current)setError((e as Error).message)}finally{if(token===request.current)setLoading(false)}
  }
  useEffect(()=>{setEntries([]);setPreview(undefined);void load();return()=>{++request.current}},[projectId,directory])
  const inspect=async(path:string)=>{if(busy)return;const token=++request.current;setBusy(true);setError('');try{const value=await rpc<MobileAttachment>('attachments',{operation:'preview',projectId,path});if(token===request.current)setPreview(value)}catch(e){if(token===request.current)setError((e as Error).message)}finally{if(token===request.current)setBusy(false)}}
  return <Sheet title="添加参考附件" close={close} className="context-sheet"><div className="panel-scroll">
    {preview?<><p>{preview.path}</p><p>{Math.ceil(preview.bytes/1024)} KiB · {preview.kind==='folder'?'文件夹清单':preview.kind==='document'?'文档正文':preview.kind==='image'?preview.preview:preview.kind==='jar'?'JAR 来源':'日志来源'}</p><details><summary>查看读取范围</summary><pre className="source-preview">{preview.preview}</pre></details><div className="workflow-actions"><button className="text-button" onClick={()=>setPreview(undefined)}>重新选择</button><button className="primary-button" onClick={()=>{onPick(preview);close()}}>加入本轮</button></div></>:<>
      <div className="section-toolbar">{directory?<button className="icon-button" disabled={busy} aria-label="返回上级附件目录" onClick={()=>setDirectory(directory.split('/').slice(0,-1).join('/'))}><ArrowLeft size={18}/></button>:null}<span>{directory||'项目文件'}</span>{directory?<button className="text-button" disabled={busy||loading} onClick={()=>void inspect(directory)}>附入此文件夹</button>:null}</div>
      {entries.map(entry=><button className="file-row" key={entry.path} disabled={busy} onClick={()=>entry.directory?setDirectory(entry.path):void inspect(entry.path)}>{entry.directory?<Folder size={18}/>:<File size={18}/>}<span>{entry.name}</span></button>)}
      {next!==null?<button className="text-button" disabled={busy||loading} onClick={()=>void load(next)}>更多文件</button>:null}{loading||busy?<p role="status">{busy?'正在核对附件范围':'正在读取文件'}</p>:!entries.length?<p>此目录没有可用附件</p>:null}
    </>}{error?<p role="alert" className="inline-error">{error}<button className="text-button" disabled={busy} onClick={()=>void load()}>重新读取</button></p>:null}
  </div></Sheet>
}
