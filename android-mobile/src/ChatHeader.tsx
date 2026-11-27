import { ChevronDown, History, Menu, SquarePen } from 'lucide-react'
import type { AiSurface } from '../../src/shared/types'
import { useChatSwipe } from './drawerSwipe'

export default function ChatHeader({ name, detail, projectLabel, surface, onSurface, onProjects, onHistory, onNew, switchingDisabled }: {
  name: string
  detail?: string
  projectLabel?: string
  surface: AiSurface
  onSurface(value: AiSurface): void
  onProjects(): void
  onHistory(): void
  onNew?: () => void
  switchingDisabled?: boolean
}) {
  useChatSwipe(onProjects, onHistory)
  return <>
    <header className="chat-header">
      <button className="icon-button" aria-label="切换项目" onClick={onProjects}><Menu size={21}/></button>
      <button className="chat-title" aria-label={projectLabel || '当前项目'} onClick={onProjects}>
        <span>{name}</span>{detail ? <small className="muted chat-project-detail">{detail}</small> : null}<ChevronDown size={14}/>
      </button>
      <button className="icon-button" aria-label="对话历史" onClick={onHistory}><History size={20}/></button>
      <button className="icon-button" aria-label="新建对话" disabled={!onNew} onClick={onNew}><SquarePen size={20}/></button>
    </header>
    <nav className="surface-switch" aria-label="对话模式">
      {([['workspace', '工作台'], ['inspiration', '灵感台']] as const).map(([value, label]) =>
        <button key={value} aria-pressed={surface === value} disabled={switchingDisabled} onClick={() => onSurface(value)}>{label}</button>)}
    </nav>
  </>
}
