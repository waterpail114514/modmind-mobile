import { useEffect, useState } from 'react'
import { native, rpc } from './bridge'
import type { BuildLocation, Task, TaskLogPage } from './types'

export default function TaskLog({ task, onLocation }: { task: Task; onLocation?: (location: BuildLocation) => void }) {
  const [open, setOpen] = useState(false)
  const [page, setPage] = useState(0)
  const [log, setLog] = useState<TaskLogPage>()
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [exporting, setExporting] = useState(false)
  const [exportStatus, setExportStatus] = useState('')
  const exportTask = async () => {
    setExportStatus('')
    setExporting(true)
    try {
      const artifact = await rpc<{id:string}>('settings', { operation: 'diagnostics', projectId: task.projectId, taskId: task.id, hours: 168 })
      const result = await native<{location:string}>('export', { artifactId: artifact.id })
      setExportStatus('已保存至' + result.location)
    } catch (reason) {
      setExportStatus(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setExporting(false)
    }
  }
  useEffect(() => {
    if (!open) return
    let active = true, timer: ReturnType<typeof setTimeout>
    setError('')
    const read = async () => {
      try {
        const result = await rpc<TaskLogPage>('query', { operation: 'task_log', projectId: task.projectId, taskId: task.id, page })
        if (!active) return
        setLog(result)
        if (result.running && result.nextPage === null) timer = setTimeout(read, 1500)
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : String(reason)) }
    }
    void read()
    return () => { active = false; clearTimeout(timer) }
  }, [open, page, task.id, task.projectId, task.status, reload])
  const emptyLog = log?.running ? '正在准备构建环境…' : log?.availability === 'unavailable' ? '保存的日志无法读取' : log?.availability === 'missing' ? '日志未保存或已清理' : '此任务没有输出'
  return <details onToggle={event => { setOpen(event.currentTarget.open); if (!event.currentTarget.open) setLog(undefined) }}>
    <summary>查看日志</summary>
    {open ? <>
      {log?.locations?.map(location => {
        const label = `${location.path}:${location.line}`
        return <div className="task-error" key={label} style={{ overflowWrap: 'anywhere' }}>
          {location.editable && onLocation ? <button className="text-button" onClick={() => onLocation(location)}>{label}</button> : <span>{label}</span>}
          {location.message ? <p>{location.message}</p> : null}
        </div>
      })}
      {log?.locationsTruncated ? <p className="muted">更多错误位置请查看日志</p> : null}
      {log?.artifacts?.filter(artifact => artifact.state !== 'available').map(artifact => <p key={artifact.id} className="muted" style={{ overflowWrap: 'anywhere' }}>
        {artifact.name} {artifact.state === 'expired' ? '已过期或清理' : '无法读取'}，可重新构建
      </p>)}
      {error ? <p className="task-error" role="alert">{error}<button className="text-button" onClick={() => setReload(value => value + 1)}>重试</button></p> :
        <pre aria-busy={log?.page !== page}>{log?.page === page ? log.content || emptyLog : '正在读取日志…'}</pre>}
      {log?.truncated ? <p className="muted">部分日志已达到保留上限</p> : null}
      {page || log?.nextPage != null ? <div className="section-toolbar">
        <button className="text-button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一页</button>
        <span>第 {page + 1} 页</span>
        <button className="text-button" disabled={log?.page !== page || log.nextPage === null} onClick={() => setPage(value => value + 1)}>下一页</button>
      </div> : null}
      <button className="text-button" disabled={exporting} onClick={() => void exportTask()}>导出此任务诊断</button>
      {exportStatus ? <p role="status">{exportStatus}</p> : null}
    </> : null}
  </details>
}
