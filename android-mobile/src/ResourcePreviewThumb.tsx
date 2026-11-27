import {useEffect,useRef,useState} from 'react'
import {Image} from 'lucide-react'
import type {BudgetedCache} from '../../src/renderer/src/lib/budgetedCache'
import type {ResourceThumbnailPreview} from '../shared/resourcePreview'
import {rpc} from './bridge'
import './resourcePreviews.css'

let active=0
const queue:(()=>Promise<void>)[]=[]
function nextPreview(){
  if(active>=3)return
  const work=queue.shift()
  if(!work)return
  active++
  void work().finally(()=>{active--;nextPreview()})
}

export function useResourcePreviewVisible<T extends HTMLElement>(){
  const host=useRef<T>(null)
  const [visible,setVisible]=useState(false)
  useEffect(()=>{
    if(!host.current)return
    let intersecting=false
    const update=()=>setVisible(intersecting&&!document.hidden)
    const observer=new IntersectionObserver(([entry])=>{intersecting=entry.isIntersecting;update()})
    observer.observe(host.current)
    document.addEventListener('visibilitychange',update)
    return()=>{observer.disconnect();document.removeEventListener('visibilitychange',update)}
  },[])
  return {host,visible}
}

export default function ResourcePreviewThumb({projectId,packId,path,cache}:{projectId:string;packId:string;path:string;cache:BudgetedCache<string,string>}){
  const {host,visible}=useResourcePreviewVisible<HTMLSpanElement>()
  const [url,setUrl]=useState('')
  useEffect(()=>{
    setUrl('')
    if(!visible)return
    const cached=cache.get(path)
    if(cached){setUrl(cached);return}
    let current=true
    queue.push(async()=>{
      if(!current)return
      try{
        const preview=await rpc<ResourceThumbnailPreview>('project',{operation:'resource_pack_thumbnail',projectId,packId,path})
        cache.set(path,preview.dataUrl)
        if(current)setUrl(preview.dataUrl)
      }catch{/* Use the fixed placeholder; the visible row can retry next time. */}
    })
    nextPreview()
    return()=>{current=false}
  },[visible,projectId,packId,path,cache])
  return <span className="resource-thumbnail" ref={host}>{url?<img src={url} alt=""/>:<Image size={18}/>}</span>
}
