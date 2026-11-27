import { useEffect, useRef, useState } from 'react'
import { ArrowLeft, ArrowRight, Check, File, Laptop, Smartphone, X } from 'lucide-react'
import Sheet from './Sheet'
import { ProjectTransferCancelled, runProjectTransfer, transferAmount, type ProjectTransferRequest, type ProjectTransferUpdate } from './projectTransferFlow'
import type { Project } from './types'
import { string } from './linkClient'
import './projectTransfer.css'

export default function ProjectTransfer({ request, close, imported }: {
  request: ProjectTransferRequest; close(): void; imported(project: Project): void
}) {
  const [progress, setProgress] = useState<ProjectTransferUpdate>({ phase: '正在连接电脑' })
  const [outcome, setOutcome] = useState<'done' | 'cancelled' | 'failed'>()
  const control = useRef<AbortController>(undefined)
  const callbacks = useRef({ close, imported })
  callbacks.current = { close, imported }
  useEffect(() => {
    const controller = new AbortController()
    control.current = controller
    let mounted = true
    void Promise.resolve().then(() => {
      controller.signal.throwIfAborted()
      return runProjectTransfer(request, controller, value => {
      if (mounted && !controller.signal.aborted) setProgress(value)
      }, project => { if (mounted) callbacks.current.imported(project) })
    }).then(() => {
      if (mounted && !controller.signal.aborted) { setOutcome('done'); setProgress({ phase: '项目已传输', done: 1, total: 1 }) }
    }).catch(reason => {
      if (!mounted || controller.signal.aborted && controller.signal.reason?.message === '项目传输已取消') return
      setOutcome(reason instanceof ProjectTransferCancelled ? 'cancelled' : 'failed')
      setProgress({ phase: reason instanceof Error ? reason.message : '项目传输未完成' })
    })
    return () => { mounted = false; controller.abort() }
  }, [request])

  const cancel = () => {
    control.current?.abort(new ProjectTransferCancelled('项目传输已取消'))
    setOutcome('cancelled')
    setProgress({ phase: '项目传输已取消' })
  }
  const sending = request.direction === 'send'
  const Arrow = sending ? ArrowRight : ArrowLeft
  const title = sending ? '将该项目转到电脑' : '将该项目转到手机'
  const percent = progress.total ? Math.min(100, Math.floor(100 * (progress.done ?? 0) / progress.total)) : undefined
  const amount = !outcome && transferAmount(progress)
  return <Sheet title={title} close={outcome ? close : cancel} className="project-transfer-sheet">
    <div className="project-transfer" data-direction={request.direction} data-state={outcome ?? 'running'}>
      <p className="project-transfer-name">{request.name}</p>
      <div className="project-transfer-scene">
        <span className="project-transfer-device"><Smartphone size={27} aria-hidden/><small>手机</small></span>
        <span className="project-transfer-route" aria-hidden>
          <span className="project-transfer-line"/>
          {outcome === 'cancelled' || outcome === 'failed' ? <X className="project-transfer-marker" size={18}/> :
            outcome === 'done' ? <Check className="project-transfer-marker" size={18}/> :
              <><Arrow className="project-transfer-arrow" size={15}/><span className="project-transfer-packet"><File size={15}/></span></>}
        </span>
        <span className="project-transfer-device"><Laptop size={27} aria-hidden/><small>{string(request.device.name) || '电脑'}</small></span>
      </div>
      <div className="project-transfer-info">
        <div role="status">{progress.phase}</div>
        {amount ? <small>{amount}</small> : null}
      </div>
      <div className="project-transfer-meter" role="progressbar" aria-label="项目传输进度" aria-valuenow={percent}
        aria-valuetext={percent === undefined ? progress.phase : undefined}>
        <span style={percent === undefined ? undefined : { transform: 'scaleX(' + percent / 100 + ')' }} data-indeterminate={!outcome && percent === undefined}/>
      </div>
      <button className={outcome === 'done' ? 'primary-button' : 'secondary-button'} onClick={outcome ? close : cancel}>{outcome ? '完成' : '取消传输'}</button>
    </div>
  </Sheet>
}
