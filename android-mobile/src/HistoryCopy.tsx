export default function HistoryCopy({ title, updatedAt }: { title: string; updatedAt?: string }) {
  const time = new Date(updatedAt ?? '')
  const valid = Number.isFinite(time.getTime())
  const today = valid && time.toDateString() === new Date().toDateString()
  return <span className="history-copy"><strong>{title || '新对话'}</strong>{valid ? <small>
    {today ? '今天 ' + time.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })
      : time.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', ...(time.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) })}
  </small> : null}</span>
}
