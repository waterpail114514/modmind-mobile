import { useEffect, useRef } from 'react'

export type DrawerSide = 'left' | 'right'
type Drawer = { element: HTMLElement; move(distance: number, opening: boolean): void; finish(open: boolean, velocity: number): void }
type Gesture = { x: number; y: number; lastX: number; lastTime: number; velocity: number; distance: number;
  target: Element; pointer: number; side?: DrawerSide; opening: boolean; drawer?: Drawer; rejected?: boolean }
const drawers = new Map<DrawerSide, Drawer>()
let opener: { projects(): void; history(): void } | undefined
let gesture: Gesture | undefined, users = 0
let suppressed: { target: Element; until: number } | undefined

function start(x: number, y: number, target: EventTarget | null, pointer: number) {
  if (gesture) end(true)
  if (!(target instanceof Element) || target.closest('input,textarea,select,[contenteditable="true"],[role="slider"],[data-swipe-ignore]')
    || window.getSelection()?.isCollapsed === false) return
  // Native sideways scrolling (code, tables, carousels) keeps its gesture.
  for (let node: Element | null = target; node && node !== document.body; node = node.parentElement) {
    if (node.scrollWidth > node.clientWidth + 2 && /auto|scroll/.test(getComputedStyle(node).overflowX)) return
  }
  const modal = [...document.querySelectorAll<HTMLDialogElement>('dialog[open]')].at(-1)
  const side = modal?.dataset.drawerSide as DrawerSide | undefined
  const drawer = side && drawers.get(side)
  if (modal && (!drawer || modal.dataset.exiting === 'true') || !modal && !opener) return
  gesture = { x, y, lastX: x, lastTime: performance.now(), velocity: 0, distance: 0, target, pointer,
    side, opening: !modal, drawer: drawer || undefined }
}
function move(x: number, y: number, event: Event) {
  const current = gesture
  if (!current || current.rejected) return
  const distance = x - current.x, vertical = Math.abs(y - current.y)
  if (!current.side || !current.distance) {
    if (vertical > 10 && vertical >= Math.abs(distance)) { current.rejected = true; return }
    if (Math.abs(distance) < 10 || Math.abs(distance) < vertical * 1.25) return
    if (!event.cancelable) { current.rejected = true; return }
    if (!current.side) {
      current.side = distance > 0 ? 'left' : 'right'
      current.distance = distance
      if (current.side === 'left') opener?.projects(); else opener?.history()
    }
  }
  event.preventDefault()
  const now = performance.now(), elapsed = now - current.lastTime
  if (elapsed > 0) current.velocity = elapsed > 100 ? 0 : (x - current.lastX) / elapsed
  current.lastX = x; current.lastTime = now; current.distance = distance
  current.drawer?.move(distance, current.opening)
}
function end(cancelled = false) {
  const current = gesture
  if (!current) return
  gesture = undefined
  if (!current.side || !current.distance || current.rejected) return
  const sign = current.side === 'left' ? 1 : -1
  const velocity = performance.now() - current.lastTime > 100 ? 0 : current.velocity
  const width = current.drawer?.element.getBoundingClientRect().width ?? innerWidth - 32
  const travel = current.distance * sign * (current.opening ? 1 : -1)
  const speed = velocity * sign * (current.opening ? 1 : -1)
  const commit = !cancelled && speed > -.3 && (travel > Math.min(90, width * .3) || travel > 14 && speed > .4)
  current.drawer?.finish(current.opening ? commit : !commit, velocity * 1000)
  suppressed = { target: current.target, until: performance.now() + 400 }
}
const touchStart = (event: TouchEvent) => {
  if (event.touches.length !== 1) { end(true); return }
  const touch = event.touches[0]; start(touch.clientX, touch.clientY, event.target, touch.identifier)
}
const touchMove = (event: TouchEvent) => {
  if (event.touches.length !== 1) { end(true); return }
  const touch = event.touches[0]
  if (touch.identifier === gesture?.pointer) move(touch.clientX, touch.clientY, event)
}
const touchEnd = () => end(), touchCancel = () => end(true)
const pointerDown = (event: PointerEvent) => {
  if (event.pointerType !== 'mouse' || event.button !== 0) return
  start(event.clientX, event.clientY, event.target, event.pointerId)
}
const pointerMove = (event: PointerEvent) => {
  if (event.pointerType === 'mouse' && event.pointerId === gesture?.pointer) move(event.clientX, event.clientY, event)
}
const pointerUp = (event: PointerEvent) => { if (event.pointerType === 'mouse') end() }
const click = (event: MouseEvent) => {
  const current = suppressed; suppressed = undefined
  if (current && performance.now() < current.until && event.target instanceof Node && current.target.contains(event.target)) {
    event.preventDefault(); event.stopImmediatePropagation()
  }
}
const listeners = [
  ['touchstart', touchStart], ['touchmove', touchMove], ['touchend', touchEnd], ['touchcancel', touchCancel],
  ['pointerdown', pointerDown], ['pointermove', pointerMove], ['pointerup', pointerUp], ['click', click]
] as const
function retain() {
  if (users++ === 0) for (const [name, handler] of listeners) document.addEventListener(name, handler as EventListener, { capture: true, passive: false })
  return () => {
    if (--users === 0) {
      end(true)
      for (const [name, handler] of listeners) document.removeEventListener(name, handler as EventListener, true)
    }
  }
}
export function registerDrawerSwipe(side: DrawerSide, drawer: Drawer) {
  const release = retain()
  drawers.set(side, drawer)
  if (gesture?.side === side && gesture.opening) {
    gesture.drawer = drawer; drawer.move(gesture.distance, true)
  }
  return () => {
    if (drawers.get(side) === drawer) drawers.delete(side)
    if (gesture?.drawer === drawer) gesture = undefined
    release()
  }
}
export function isOpeningDrawer(side: DrawerSide) { return gesture?.side === side && gesture.opening }
export function useChatSwipe(projects: () => void, history: () => void) {
  const handlers = useRef({ projects, history }); handlers.current = { projects, history }
  useEffect(() => {
    const current = { projects: () => handlers.current.projects(), history: () => handlers.current.history() }
    opener = current
    const release = retain()
    return () => { if (opener === current) opener = undefined; release() }
  }, [])
}
