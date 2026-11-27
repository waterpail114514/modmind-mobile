import { useLayoutEffect, useRef, type ReactNode } from 'react'
import { X } from 'lucide-react'
import {animate,motion,useIsPresent,useMotionValue,usePresence,useTransform} from 'motion/react'
import {useMobileMotion,sheetSpring} from './motion'
import {isOpeningDrawer,registerDrawerSwipe,type DrawerSide} from './drawerSwipe'

function DrawerSurface({side,close,slide,present,children}:{side:DrawerSide;close():void;slide:boolean;present:boolean;children:ReactNode}) {
  const [,safeToRemove]=usePresence()
  const element=useRef<HTMLDivElement>(null),closeRef=useRef(close),control=useRef<ReturnType<typeof animate>>()
  const exitVelocity=useRef(0)
  closeRef.current=close
  const offset=useMotionValue(0),transform=useTransform(offset,value=>`translateX(${value}px)`)
  const hidden=()=> (side==='left'?-1:1)*(element.current?.getBoundingClientRect().width||Math.min(356,innerWidth-32))
  const settle=(value:number,velocity=0)=>{
    control.current?.stop()
    control.current=animate(offset,slide?value:0,slide?{...sheetSpring,velocity}:{duration:0})
  }
  useLayoutEffect(()=>{
    const opening=isOpeningDrawer(side)
    let dragOrigin:number|undefined
    if(slide)offset.set(hidden())
    if(!opening)settle(0)
    const release=registerDrawerSwipe(side,{element:element.current!,move:(distance,opening)=>{
      if(dragOrigin===undefined){control.current?.stop();dragOrigin=opening?hidden():offset.get()}
      const width=Math.abs(hidden()),sign=side==='left'?1:-1
      const value=dragOrigin+distance
      const travel=value*sign
      offset.set(slide?travel>0?sign*Math.min(travel*.12,24):sign*Math.max(travel,-width):0)
    },finish:(open,velocity)=>{
      dragOrigin=undefined
      if(open)settle(0,velocity)
      else {exitVelocity.current=velocity;closeRef.current()}
    }})
    return()=>{control.current?.stop();release()}
  },[side,slide])
  useLayoutEffect(()=>{
    if(!present){settle(hidden(),exitVelocity.current);void control.current?.then(()=>safeToRemove?.())}
  },[present,safeToRemove])
  return <motion.div ref={element} className="sheet-surface" style={{transform:slide?transform:'none'}}>{children}</motion.div>
}

export default function Sheet({ title, children, close, className = '', back, side = false }: {
  title: string; children: ReactNode; close(): void; className?: string; back?: () => boolean; side?: boolean | DrawerSide
}) {
  const dialog = useRef<HTMLDialogElement>(null)
  const present=useIsPresent(),{reduce,keyboard}=useMobileMotion(),slide=!reduce&&!keyboard
  const settings=className.includes('settings-sheet')
  const drawerSide=side==='right'?'right':'left'
  const hidden=side?'translateX(-100%)':settings?'translateX(12%)':'translateY(100%)'
  const shown=side||settings?'translateX(0%)':'translateY(0%)'
  const fade=keyboard||side&&slide?1:0
  useLayoutEffect(()=>{if(dialog.current)dialog.current.inert=!present},[present])
  useLayoutEffect(() => { const element=dialog.current;element?.showModal();return()=>element?.close() }, [])
  const content=<><div className="sheet-handle" /><header className="sheet-heading"><h2>{title}</h2><button className="icon-button" aria-label={'关闭' + title} onClick={close}><X size={20} /></button></header>{children}</>
  return <motion.dialog ref={dialog} className={`sheet ${side?'sheet-drawer ':''}${className}`} aria-label={title} data-drawer-side={side?drawerSide:undefined} data-exiting={!present} initial={{opacity:fade}} animate={{opacity:1}} exit={{opacity:side&&slide?1:0}} transition={{duration:keyboard?0:reduce?.12:side?.25:.2}} onCancel={event => { if (event.target !== event.currentTarget) return; event.preventDefault(); if (present&&!back?.()) close() }} onClick={event => { if (present&&event.target === event.currentTarget) close() }}>
    {side?<DrawerSurface side={drawerSide} close={close} slide={slide} present={present}>{content}</DrawerSurface>:<motion.div className="sheet-surface" initial={{transform:slide?hidden:'none'}} animate={{transform:slide?shown:'none'}} exit={{transform:slide?hidden:'none'}} transition={slide?sheetSpring:{duration:0}}>{content}</motion.div>}
  </motion.dialog>
}
