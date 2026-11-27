import {lazy,Suspense,useEffect,useState} from 'react'
import {LoaderCircle} from 'lucide-react'
import {modelCuboidSize,type CuboidDimensions} from '../../src/shared/modelCuboid'
import type {ResourceModelPreview as Preview} from '../shared/resourcePreview'
import {rpc} from './bridge'
import ModelDimensions from './ModelDimensions'
import {useResourcePreviewVisible} from './ResourcePreviewThumb'

const ModelCanvas=lazy(()=>import('./ModelCanvas'))

type Editor={content:string;busy:boolean;save(dimensions:CuboidDimensions):void}

export default function ResourceModelPreview({projectId,packId,path,onOpen,editor}:{projectId:string;packId:string;path:string;onOpen(path:string):void;editor?:Editor}){
  const {host,visible}=useResourcePreviewVisible<HTMLDivElement>()
  const [preview,setPreview]=useState<Preview>()
  const [error,setError]=useState('')
  const [retry,setRetry]=useState(0)
  const dimensions=editor?modelCuboidSize(editor.content):undefined
  useEffect(()=>{
    if(!visible||preview)return
    let current=true
    setError('')
    void rpc<Preview>('project',{operation:'resource_pack_model_preview',projectId,packId,path}).then(value=>{
      if(current)setPreview(value)
    }).catch(reason=>{if(current)setError(reason instanceof Error?reason.message:String(reason))})
    return()=>{current=false}
  },[visible,projectId,packId,path,retry,preview])

  return <div className="resource-model-preview-mobile">
    <div className="resource-model-stage" ref={host}>
      {visible&&preview?.model?<Suspense fallback={<div className="resource-model-placeholder"><LoaderCircle size={18} className="spin"/></div>}><ModelCanvas preview={preview.model}/></Suspense>:
        visible&&preview?.layers.length?<div className="resource-model-layers" aria-label="物品贴图预览">{preview.layers.map((url,index)=><img key={index} src={url} alt="" draggable={false}/>)}</div>:
        visible?<div className="resource-model-placeholder">
          {error?<><p role="alert">{error}</p><button className="text-button" onClick={()=>setRetry(value=>value+1)}>重试</button></>:
            preview?<p role="status">暂无可预览的模型或贴图</p>:<LoaderCircle size={18} className="spin" aria-label="正在读取模型"/>}
        </div>:null}
    </div>
    {preview?<details>
      <summary>关联资源 · {preview.references.length}</summary>
      {preview.warnings.map((warning,index)=><p className="muted" key={index}>{warning}</p>)}
      {preview.references.map(reference=><button className="text-button" key={reference} onClick={()=>onOpen(reference)}>{reference}</button>)}
    </details>:null}
    {editor&&dimensions?<ModelDimensions initial={dimensions} busy={editor.busy} maximum={48} onSave={editor.save}/>:null}
  </div>
}
