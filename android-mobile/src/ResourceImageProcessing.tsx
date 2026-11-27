import {useState} from 'react'
import {rpc} from './bridge'
import {waitJob} from './jobs'
import './resourceImageProcessing.css'

type Method='perfect_pixel'|'solid_background'
type Result={previewId:string;input:{width:number;height:number};output:{width:number;height:number;transparentPixels:number};background?:{changedPixels:number}}
type Props={projectId:string;packId:string;path:string;namespace:string;busy:boolean;run(work:()=>Promise<void>):Promise<void>;setJob(id:string):void;saved(path:string):void;replace(previewId:string):void}

export default function ResourceImageProcessing({projectId,packId,path,namespace,busy,run,setJob,saved,replace}:Props) {
  const [method,setMethod]=useState<Method>('perfect_pixel')
  const [sample,setSample]=useState('center')
  const [width,setWidth]=useState('')
  const [height,setHeight]=useState('')
  const [fixSquare,setFixSquare]=useState(true)
  const [preview,setPreview]=useState<{result:Result;dataUrl:string}>()
  const [destination,setDestination]=useState('')
  const operation=<T,>(name:string,input:object)=>rpc<T>('project',{operation:'resource_pack_image_'+name,projectId,packId,...input})
  const change=(set:(value:string)=>void,value:string)=>{set(value);setPreview(undefined)}

  const process=()=>void run(async()=>{
    const options=method==='perfect_pixel'?{sampleMethod:sample,fixSquare,...(width&&height?{gridSize:[Number(width),Number(height)]}:{})}:undefined
    const job=await operation<{id:string}>('process',{path,method,...(options?{options}:{})})
    setJob(job.id)
    const result:Result=await waitJob(job.id,()=>{})
    const {dataUrl}=await operation<{dataUrl:string}>('preview',{previewId:result.previewId})
    const base=path==='pack.png'?`assets/${namespace}/textures/item/pack`:path.slice(0,-4)
    setDestination(base+(method==='perfect_pixel'?'-pixel.png':'-transparent.png'))
    setPreview({result,dataUrl})
  })

  return <div className="resource-image-processing">
    <form onSubmit={event=>{event.preventDefault();process()}}>
      <label className="field">处理方式<select value={method} disabled={busy} onChange={event=>{setMethod(event.target.value as Method);setPreview(undefined)}}>
        <option value="perfect_pixel">PerfectPixel 像素对齐</option>
        <option value="solid_background">纯色去背</option>
      </select></label>
      {method==='perfect_pixel'?<details>
        <summary>像素参数</summary>
        <label className="field">采样方式<select value={sample} disabled={busy} onChange={event=>change(setSample,event.target.value)}>
          <option value="center">中心像素</option><option value="majority">主色</option><option value="median">中值</option>
        </select></label>
        <div className="resource-image-grid">
          <label className="field">网格宽<input type="number" inputMode="numeric" min={1} max={2048} placeholder="自动" value={width} required={Boolean(height)} disabled={busy} onChange={event=>change(setWidth,event.target.value)}/></label>
          <label className="field">网格高<input type="number" inputMode="numeric" min={1} max={2048} placeholder="自动" value={height} required={Boolean(width)} disabled={busy} onChange={event=>change(setHeight,event.target.value)}/></label>
        </div>
        <label><input type="checkbox" checked={fixSquare} disabled={busy} onChange={event=>{setFixSquare(event.target.checked);setPreview(undefined)}}/> 修正相差一格的方形网格</label>
      </details>:<p className="muted">以四角颜色为参照，移除整张图中的相近颜色。</p>}
      <button className="secondary-button" disabled={busy}>生成预览</button>
    </form>
    {preview?<form onSubmit={event=>{
      event.preventDefault()
      void run(async()=>saved((await operation<{path:string}>('apply',{previewId:preview.result.previewId,to:destination})).path))
    }}>
      <div className="resource-image-preview"><img src={preview.dataUrl} alt="处理后预览"/></div>
      <p className="muted" role="status">{preview.result.input.width} × {preview.result.input.height} → {preview.result.output.width} × {preview.result.output.height} · {preview.result.output.transparentPixels} 个透明或半透明像素{preview.result.background?.changedPixels===0?' · 透明度无变化':''}</p>
      <label className="field">另存到资源包<input required maxLength={400} value={destination} disabled={busy} onChange={event=>setDestination(event.target.value)}/></label>
      <button className="primary-button" disabled={busy}>另存 PNG</button>
      <button type="button" className="text-button" disabled={busy} onClick={()=>replace(preview.result.previewId)}>保存到原图</button>
    </form>:null}
  </div>
}
