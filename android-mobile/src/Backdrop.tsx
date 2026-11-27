import {useEffect,useState} from 'react'
import {native,mobileVisible,onMobileVisibility} from './bridge'

type Wallpaper={kind:'default'|'image'|'video'|'color';color:string;url?:string}
const empty:Wallpaper={kind:'default',color:'#608080'}
const updates=new EventTarget()
let value=empty,read:Promise<Wallpaper>|undefined
function publish(next:Wallpaper){
  value=next;updates.dispatchEvent(new Event('change'))
  return next
}
function useWallpaper(){
  const [settings,setSettings]=useState(value)
  useEffect(()=>{
    const sync=()=>setSettings(value)
    updates.addEventListener('change',sync)
    if(!read)read=native<Wallpaper>('wallpaper',{operation:'read'}).then(publish).catch(()=>{read=undefined;return value})
    sync();return()=>updates.removeEventListener('change',sync)
  },[])
  return settings
}
export function Backdrop({active}:{active:boolean}){
  const state=useWallpaper(),[visible,setVisible]=useState(mobileVisible),[motion,setMotion]=useState(false)
  useEffect(()=>{
    const m=matchMedia('(prefers-reduced-motion: reduce)'),update=()=>{setMotion(!m.matches);setVisible(mobileVisible())}
    update();const stop=onMobileVisibility(update);m.addEventListener('change',update)
    return()=>{stop();m.removeEventListener('change',update)}
  },[])
  useEffect(()=>{
    document.documentElement.toggleAttribute('data-mobile-wallpaper',state.kind!=='default')
    return()=>document.documentElement.removeAttribute('data-mobile-wallpaper')
  },[state.kind])
  if(state.kind==='default'||!visible||!active)return null
  return <div className="mobile-backdrop" aria-hidden="true" style={{backgroundColor:state.color}}>
    {state.kind==='image'&&state.url&&<img src={state.url} alt="" decoding="async"/>}
    {state.kind==='video'&&state.url&&<video key={state.url} src={state.url} preload={motion?'auto':'metadata'} autoPlay={motion} muted loop playsInline/>}
  </div>
}
export function BackdropSettings(){
  const state=useWallpaper(),[color,setColor]=useState(state.color),[busy,setBusy]=useState(false),[error,setError]=useState('')
  useEffect(()=>setColor(state.color),[state.color])
  async function change(operation:Wallpaper['kind']|'reset'){
    if(busy)return
    setBusy(true);setError('')
    try{publish(await native<Wallpaper>('wallpaper',{operation,...(operation==='color'?{color}:{})}))}
    catch(e){setError(e instanceof Error?e.message:String(e))}
    finally{setBusy(false)}
  }
  return <details><summary>工作台背景 · {{default:'跟随主题',image:'图片',color:'纯色',video:'视频'}[state.kind]}</summary>
    <label className="field">背景颜色<input type="color" value={color} onChange={e=>setColor(e.target.value)}/></label>
    <div className="test-actions"><button disabled={busy} onClick={()=>void change('color')}>应用背景色</button>
      <button disabled={busy} onClick={()=>void change('image')}>选择背景图片</button>
      <button disabled={busy} onClick={()=>void change('video')}>选择背景视频</button>
      {state.kind!=='default'&&<button disabled={busy} onClick={()=>void change('reset')}>恢复主题背景</button>}</div>
    <p className="muted">单文件最大 8 MiB，视频支持 15 秒以内的 720p H.264 MP4。</p>
    {error&&<p role="alert" className="inline-error">{error}</p>}
  </details>
}
