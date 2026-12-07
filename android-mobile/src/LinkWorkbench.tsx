import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUp, Check, MessageSquare, Plus, Search, Square, SquarePen } from 'lucide-react'
import { AnimatePresence } from 'motion/react'
import { native } from './bridge'
import type { AiSurface } from '../../src/shared/types'
import ChatHeader from './ChatHeader'
import ChatEmpty from './ChatEmpty'
import HistoryCopy from './HistoryCopy'
import Reply from './Reply'
import Sheet from './Sheet'
import { jobEndpoint, readLinkEvents, readLinkJob, readLinkPage, readLinkResult, submitLinkJob, terminalLinkJob } from './linkCatalog'
import { entity, errorMessage, idOf, link, linkRequest, record, rows, string, type LinkRecord } from './linkClient'

type Props = {
  device: LinkRecord
  project: LinkRecord
  online: boolean
  surface: AiSurface
  notice?: { jobId: string; conversationId: string }
  onSurface(value: AiSurface): void
  onProjects(): void
  onProjectChanged(project: LinkRecord): void
}
type ActiveJob = { id: string; prompt?: string; conversationId?: string }
const eventKind = (item: LinkRecord) => string(item.type ?? item.kind)
const eventSequence = (item: LinkRecord) => Number(item.sequence ?? item.seq) || 0
const titleOf = (item: LinkRecord | undefined) => string(item?.title || item?.name)
const belongsToSurface = (item: LinkRecord, surface: AiSurface) =>
  !item.archived && (surface === 'inspiration' ? item.surface === 'inspiration' : item.surface !== 'inspiration')
async function readHistoryPage(deviceId: string, projectId: string, conversationId: string, signal: AbortSignal, cursor = '') {
  let messages: LinkRecord[] = []
  for (let attempt = 0; attempt < 3; attempt++) {
    const page = await readLinkPage(deviceId, 'get_history', { projectId, conversationId, limit: 10, ...(cursor ? { cursor } : {}) }, signal)
    signal.throwIfAborted()
    messages = rows(page, 'messages')
    const next = string(page.nextCursor)
    if (next && next === cursor) throw new Error('历史位置已变化，请重新打开对话')
    cursor = next
    if (messages.length || !cursor) break
  }
  return { messages, cursor, fetchedAt: Date.now() }
}
function HistoryMessage({ item, deviceId, projectId, conversationId, online }: {
  item: LinkRecord; deviceId: string; projectId: string; conversationId: string; online: boolean
}) {
  const preview = string(item.content || item.text)
  const cursor = string(item.bodyCursor), hash = string(item.bodyHash)
  const [body, setBody] = useState(preview)
  const [complete, setComplete] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const active = useRef<AbortController>()
  useEffect(() => () => active.current?.abort(), [])
  const expand = async () => {
    if (active.current || !online) return
    const controller = new AbortController()
    active.current = controller
    setLoading(true); setError('')
    try {
      let offset = body.length
      for (;;) {
        const part = await readLinkPage(deviceId, 'get_history', { projectId, conversationId, title: 'message-body-v2',
          cursor, instruction: offset + ':' + hash }, controller.signal)
        controller.signal.throwIfAborted()
        const chunk = string(part.content)
        if (part.offset !== offset || part.bodyHash !== hash || !chunk) throw new Error('消息已变化，请刷新对话')
        offset += chunk.length
        if (part.nextOffset !== null && part.nextOffset !== offset) throw new Error('消息分段不连续，请重试')
        setBody(previous => previous + chunk)
        if (part.nextOffset === null) { setComplete(true); break }
      }
    } catch (reason) { if (!controller.signal.aborted) setError(errorMessage(reason)) }
    finally { active.current = undefined; if (!controller.signal.aborted) setLoading(false) }
  }
  return <div className={item.role === 'user' ? 'user-message' : 'assistant-message'}>
    {item.role === 'user' ? body : <Reply text={body}/>}
    {item.truncated === true && !complete ? cursor && hash ?
      <button className="text-button" disabled={!online || loading} onClick={() => void expand()}>{loading ? '正在读取全文…' : error ? '继续读取全文' : '展开全文'}</button>
      : <small className="muted">更新电脑端后可在手机查看全文</small> : null}
    {error ? <small role="alert">{error}</small> : null}
  </div>
}
const savedJob = (key: string): ActiveJob | undefined => {
  const id = sessionStorage.getItem(key)
  return id ? { id } : undefined
}
const chatDirectories = new Map<string, LinkRecord[]>()
const recentHistory = new Map<string, Awaited<ReturnType<typeof readHistoryPage>>>()
function remember<T>(cache: Map<string, T>, key: string, value: T) {
  cache.delete(key)
  cache.set(key, value)
  while (cache.size > 12) cache.delete(cache.keys().next().value!)
}
const selectionKey = 'modmind.link.activeConversations'
const savedSelections = (): { scope: string; id: string }[] => {
  try { return rows(JSON.parse(localStorage.getItem(selectionKey) || '[]'), 'items').flatMap(item =>
    typeof item.scope === 'string' && typeof item.id === 'string' ? [{ scope: item.scope, id: item.id }] : []) }
  catch { return [] }
}

export default function LinkWorkbench({ device, project, online, notice, surface, onSurface, onProjects, onProjectChanged }: Props) {
  const deviceId = idOf(device, 'device'), projectId = idOf(project, 'project')
  const revision = string(project.revision || project.baseRevision)
  const catalogKey = 'modmind.link.job.' + deviceId + '.' + projectId
  const scope = catalogKey + '.' + surface
  const jobKey = surface === 'workspace' ? catalogKey : scope
  const [chats, setChats] = useState<LinkRecord[] | undefined>(() => chatDirectories.get(scope))
  const [selected, setSelected] = useState<string | undefined>(() => notice?.conversationId || savedSelections().find(item => item.scope === scope)?.id)
  const selectionRef = useRef(selected)
  const select = useCallback((id: string) => {
    selectionRef.current = id
    setSelected(id)
    try { localStorage.setItem(selectionKey, JSON.stringify([{ scope, id }, ...savedSelections().filter(item => item.scope !== scope)].slice(0, 24))) }
    catch { /* The active selection still works when storage is unavailable. */ }
  }, [scope])
  const [showHistory, setShowHistory] = useState(false)
  const [directoryCursor, setDirectoryCursor] = useState('')
  const [loadingDirectory, setLoadingDirectory] = useState(false)
  const [directoryPage, setDirectoryPage] = useState('')
  const [historySearch, setHistorySearch] = useState('')
  const [directoryQuery, setDirectoryQuery] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => { setDirectoryQuery(historySearch.trim()); setDirectoryPage('') }, 300)
    return () => clearTimeout(timer)
  }, [historySearch])
  const [showActions, setShowActions] = useState(false)
  const [history, setHistory] = useState<LinkRecord[]>(() => recentHistory.get(scope + '.' + selected)?.messages ?? [])
  const [historyCursor, setHistoryCursor] = useState(() => recentHistory.get(scope + '.' + selected)?.cursor ?? '')
  const [reading, setReading] = useState(false)
  const [readingOlder, setReadingOlder] = useState(false)
  const [historyRefresh, setHistoryRefresh] = useState(0)
  const [hasNewer, setHasNewer] = useState(false)
  const [sending, setSending] = useState('')
  const [error, setError] = useState('')
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [activeJob, setActiveJob] = useState<ActiveJob | undefined>(() => notice ? { id: notice.jobId, conversationId: notice.conversationId } : savedJob(jobKey))
  const [job, setJob] = useState<LinkRecord>()
  const [events, setEvents] = useState<LinkRecord[]>([])
  const [answer, setAnswer] = useState('')
  const [approved, setApproved] = useState<Record<string, boolean>>({})
  const [accepted, setAccepted] = useState<string[]>([])
  const [saved, setSaved] = useState<Record<string, string>>({})
  const [retry, setRetry] = useState(0)
  const [folderRefresh, setFolderRefresh] = useState(0)
  const pendingConversation = useRef('')
  const olderRequest = useRef<AbortController>()
  const list = useRef<HTMLDivElement>(null)
  const projectRef = useRef(project)
  const projectChanged = useRef(onProjectChanged)
  const allowAutoScroll = useRef(true)
  projectRef.current = project
  projectChanged.current = onProjectChanged
  const conversationId = selected ?? ''
  const jobId = activeJob?.id
  const status = string(job?.status)
  const running = !!jobId && !terminalLinkJob(status)
  const createdConversationId = jobId && job?.title === 'new-workspace-v2' ? 'ws-link-' + jobId
    : jobId && job?.title === 'new-inspiration-v2' ? 'idea-link-' + jobId : ''
  const jobConversationId = activeJob?.conversationId || string(job?.conversationId) || createdConversationId
  const turn = jobConversationId === conversationId || !jobConversationId ? activeJob : undefined
  const can = (operation: string) => !Array.isArray(project.operations) || project.operations.includes(operation)
  const showTurn = !!turn && (activeJob?.conversationId !== undefined || !!job)
  const activePrompt = activeJob?.prompt || (['continue_conversation','edit'].includes(string(job?.operation)) ? string(job?.instruction) : '')
  const activeTurnId = jobId && 'turn-link-' + jobId
  const turnSaved = !!activeTurnId && history.some(item => item.role === 'assistant' && item.turnId === activeTurnId)
  const promptSaved = !!activeTurnId && history.some(item => item.role === 'user' && item.turnId === activeTurnId)
  const visibleChats = (chats ?? []).filter(item => belongsToSurface(item, surface))
  const firstConversationId = idOf(visibleChats[0] ?? {}, 'conversation')
  const needsChatList = showHistory || (selected === undefined && !firstConversationId)
  const choosingDefault = online && selected === undefined && (!chats || !!firstConversationId)

  useEffect(() => {
    if (selectionRef.current === undefined && firstConversationId) select(firstConversationId)
  }, [firstConversationId, select])

  useEffect(() => {
    if (!online || !needsChatList) return
    const controller = new AbortController()
    setLoadingDirectory(true)
    const directoryKey = directoryQuery ? scope + '/search/' + directoryQuery : scope
    void readLinkPage(deviceId, 'list_conversations', { projectId, title: surface, limit: 10, ...(directoryQuery ? { instruction: directoryQuery } : {}), ...(directoryPage ? { cursor: directoryPage } : {}) }, controller.signal).then(page => {
      if (controller.signal.aborted) return
      const entries = rows(page, 'conversations')
      const previous = directoryPage ? chatDirectories.get(directoryKey) ?? [] : []
      const combined = [...new Map([...previous, ...entries].map(item => [idOf(item, 'conversation'), item])).values()]
      const next = string(page.nextCursor)
      if (next && next === directoryPage) throw new Error('对话目录已变化，请重新打开')
      remember(chatDirectories, directoryKey, combined)
      setChats(combined); setDirectoryCursor(next)
      if (selectionRef.current === undefined && !combined.some(item => belongsToSurface(item, surface)) && next) setDirectoryPage(next)
    }).catch(reason => {
      if (!controller.signal.aborted) { setChats(previous => previous ?? []); setError(errorMessage(reason)) }
    }).finally(() => { if (!controller.signal.aborted) setLoadingDirectory(false) })
    return () => controller.abort()
  }, [deviceId, projectId, online, folderRefresh, scope, needsChatList, surface, directoryPage, directoryQuery])

  useEffect(() => {
    if (!conversationId || !online || (running && (conversationId === 'ws-link-' + jobId || conversationId === 'idea-link-' + jobId))) { setReading(false); return }
    const key = scope + '.' + conversationId
    const cached = recentHistory.get(key)
    if (!historyRefresh && cached?.messages.length && Date.now() - cached.fetchedAt < 15_000) {
      setHistory(cached.messages); setHistoryCursor(cached.cursor); setHasNewer(false); setReading(false)
      return
    }
    const controller = new AbortController()
    setReading(true)
    void readHistoryPage(deviceId, projectId, conversationId, controller.signal).then(page => {
      if (!controller.signal.aborted) { remember(recentHistory, key, page); setHistory(page.messages); setHistoryCursor(page.cursor); setHasNewer(false) }
    }).catch(reason => {
      if (!controller.signal.aborted && (!cached?.messages.length || historyRefresh)) setError(errorMessage(reason))
    }).finally(() => { if (!controller.signal.aborted) setReading(false) })
    return () => controller.abort()
  }, [deviceId, projectId, conversationId, online, historyRefresh, scope, running, jobId])
  useEffect(() => () => olderRequest.current?.abort(), [])

  useEffect(() => {
    void native('viewRemoteTask', { jobId: turn?.id ?? '' }).catch(() => {})
    return () => { void native('viewRemoteTask', { jobId: '' }).catch(() => {}) }
  }, [turn?.id])
  useEffect(() => {
    if (!jobId) return
    let current = true, busy = false, after = 0
    let timer: ReturnType<typeof setTimeout> | undefined
    const poll = async () => {
      if (!current || busy || document.hidden) return
      busy = true
      let again = true, wait = after ? 2400 : 850
      try {
        const detail = await readLinkJob(jobId)
        if ((detail.targetDeviceId && detail.targetDeviceId !== deviceId) || (detail.projectId && detail.projectId !== projectId))
          throw new Error('任务与当前电脑工程不一致')
        const { events: page, hasMore } = await readLinkEvents(jobId, after)
        if (!current) return
        const more = page.filter(item => eventSequence(item) > after)
        if (more.length) {
          after = Math.max(after, ...more.map(eventSequence))
          setEvents(previous => [...previous, ...more.filter(item => !previous.some(old => eventSequence(old) === eventSequence(item)))].slice(-150))
        }
        setJob(detail)
        const previousConversation = string(detail.conversationId)
        if (selectionRef.current === undefined && !terminalLinkJob(detail.status) && detail.operation === 'continue_conversation' && previousConversation) select(previousConversation)
        const finished = more.find(item => eventKind(item) === 'succeeded')
        if (finished) {
          const result = entity(finished.data, 'result')
          const next = string(result.revision)
          if (next && next !== string(projectRef.current.revision)) projectChanged.current({ ...projectRef.current, revision: next })
          setAnswer(string(result.answer))
          if (result.answerTruncated === true && selectionRef.current === (idOf(record(result.conversation), 'conversation') || previousConversation)) setHistoryRefresh(value => value + 1)
          if (result.conversation) {
            const chat = record(result.conversation)
            setChats(previous => previous && [chat, ...previous.filter(item => idOf(item, 'conversation') !== idOf(chat, 'conversation'))])
          }
        }
        again = !terminalLinkJob(detail.status) || more.length >= 20 || more.length > 0 && hasMore
        if (again && more.length && (more.length >= 20 || hasMore)) wait = 0
      } catch (reason) {
        wait = 5000
        if (current) setError(errorMessage(reason))
      } finally {
        busy = false
        if (current && again && !document.hidden) timer = setTimeout(() => void poll(), wait)
      }
    }
    const visibility = () => { if (timer) clearTimeout(timer); void poll() }
    document.addEventListener('visibilitychange', visibility)
    void poll()
    return () => { current = false; if (timer) clearTimeout(timer); document.removeEventListener('visibilitychange', visibility) }
  }, [jobId, deviceId, projectId, retry, select])

  useEffect(() => {
    if (allowAutoScroll.current && list.current) list.current.scrollTop = list.current.scrollHeight
  }, [history, events, answer, activeJob])

  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true); setError('')
    try { await action() } catch (reason) { setError(errorMessage(reason)) }
    finally { setBusy(false) }
  }
  const choose = (chat?: LinkRecord) => {
    if (reading && idOf(chat ?? {}, 'conversation') === conversationId) return
    allowAutoScroll.current = true
    if (idOf(chat ?? {}, 'conversation') !== conversationId) {
      olderRequest.current?.abort(); olderRequest.current = undefined
      setHistory([]); setHistoryCursor(''); setHasNewer(false); setReading(false); setReadingOlder(false); setText('')
    } else if (chat) setHistoryRefresh(value => value + 1)
    select(idOf(chat ?? {}, 'conversation')); setShowHistory(false); setError('')
  }
  const older = async () => {
    if (olderRequest.current || !historyCursor || reading || !online) return
    const controller = new AbortController()
    olderRequest.current = controller
    setReadingOlder(true); setError('')
    const view = list.current
    const oldHeight = view?.scrollHeight || 0
    const oldTop = view?.scrollTop || 0
    try {
      const page = await readHistoryPage(deviceId, projectId, conversationId, controller.signal, historyCursor)
      const known = new Set(history.map(item => string(item.id)).filter(Boolean))
      const incoming = page.messages.filter(item => !string(item.id) || !known.has(string(item.id)))
      allowAutoScroll.current = false
      setHistory(previous => [...incoming, ...previous].slice(0, 240))
      if (incoming.length + history.length > 240) setHasNewer(true)
      setHistoryCursor(page.cursor)
      requestAnimationFrame(() => { if (view && !controller.signal.aborted) view.scrollTop = oldTop + view.scrollHeight - oldHeight })
    } catch (reason) {
      if (!controller.signal.aborted) setError(errorMessage(reason))
    } finally {
      if (olderRequest.current === controller) { olderRequest.current = undefined; setReadingOlder(false) }
    }
  }
  const start = (operation: string, prompt?: string) => run(async () => {
    if (running || !online || (!revision && !project.summaryOnly) || (prompt && choosingDefault)) return
    if (prompt) setSending(prompt)
    try {
    let actualRevision = revision
    if (!actualRevision) {
      const result = await readLinkPage(deviceId, 'list_projects', { projectId, title: 'project-detail-v2' })
      const detail = record(result.project)
      actualRevision = string(detail.revision)
      if (idOf(detail, 'project') !== projectId || !actualRevision) throw new Error('电脑暂时无法读取工程版本')
      projectChanged.current(detail)
    }
    let chatId = conversationId
    const inlineChat = !!prompt && !chatId && project.inlineChat === true && can('edit')
    if (prompt && !chatId && !inlineChat) {
      const id = pendingConversation.current || await submitLinkJob(deviceId, 'create_conversation', {
        projectId, title: prompt.slice(0, 60), ...(surface === 'inspiration' ? { instruction: 'inspiration' } : {})
      })
      pendingConversation.current = id
      const chat = record((await readLinkResult(id)).conversation)
      pendingConversation.current = ''
      chatId = idOf(chat, 'conversation')
      if (!chatId) throw new Error('电脑没有返回对话')
      if (surface === 'inspiration' && chat.surface !== surface) throw new Error('请更新电脑端后再开启灵感对话')
      select(chatId)
      setChats(previous => [chat, ...(previous ?? [])])
    }
    const id = await submitLinkJob(deviceId, inlineChat ? 'edit' : operation, { projectId, revision: actualRevision,
      ...(inlineChat ? { title: surface === 'inspiration' ? 'new-inspiration-v2' : 'new-workspace-v2' } : {}), ...(chatId ? { conversationId: chatId } : {}), ...(prompt ? { instruction: prompt } : {}) }, surface)
    if (inlineChat) {
      chatId = (surface === 'inspiration' ? 'idea-link-' : 'ws-link-') + id
      select(chatId)
    }
    if (activeTurnId && activePrompt && turn && answer && !turnSaved) {
      setHistory(previous => {
        const saved = previous.filter(item => item.turnId === activeTurnId)
        if (saved.some(item => item.role === 'assistant')) return previous
        return [
          ...previous, ...(!saved.some(item => item.role === 'user') ? [{ role: 'user', content: activePrompt, turnId: activeTurnId }] : []),
          { role: 'assistant', content: answer, turnId: activeTurnId }
        ].slice(-240)
      })
    }
    allowAutoScroll.current = true
    sessionStorage.setItem(jobKey, id)
    setJob(undefined); setEvents([]); setAnswer(''); setApproved({}); setAccepted([]); setActiveJob({ id, prompt, conversationId: chatId }); setText('')
    } finally { setSending('') }
  })
  const stop = () => run(async () => {
    if (!jobId) return
    await linkRequest(jobEndpoint(jobId) + '/cancel', 'POST', {}, 'cancel-' + jobId)
    setJob(previous => ({ ...previous, status: 'cancel_requested' }))
  })
  const approve = (id: string, decision: boolean) => run(async () => {
    if (!jobId) return
    await linkRequest(jobEndpoint(jobId) + '/approval', 'POST', { approvalId: id, approved: decision }, 'approval-' + id)
    setApproved(previous => ({ ...previous, [id]: decision }))
  })
  const artifacts = new Map<string, LinkRecord>()
  const approvals = new Map<string, LinkRecord>()
  for (const item of events) {
    const data = record(item.data)
    if (eventKind(item) === 'artifact') artifacts.set(string(data.artifactId) || string(data.sessionId) || string(data.name), item)
    if (eventKind(item) === 'approval_required' && data.approvalId) approvals.set(string(data.approvalId), item)
  }
  const activity = events.filter(item => ['step','log','diff','failed','cancelled'].includes(eventKind(item)))
  const openHistory = () => { setDirectoryPage(''); setHistorySearch(''); setDirectoryQuery(''); setShowHistory(true); if (online) setFolderRefresh(value => value + 1) }
  const matchingChats = visibleChats.filter(item => titleOf(item).toLocaleLowerCase().includes(historySearch.trim().toLocaleLowerCase()))
  const chatRows = matchingChats.map(item => <button type="button" className="history-row" key={idOf(item, 'conversation')}
    aria-label={titleOf(item) || '对话'} aria-pressed={idOf(item, 'conversation') === conversationId} onClick={() => choose(item)}>
    <MessageSquare size={18}/><HistoryCopy title={titleOf(item)} updatedAt={string(item.updatedAt)}/>
    {idOf(item, 'conversation') === conversationId ? <Check size={16}/> : null}</button>)
  const latest = activity.at(-1)

  const detail = (string(device.name) || '电脑') + (online ? '' : ' · 离线')
  return <div className="chat-shell">
    <ChatHeader name={titleOf(project)} detail={detail} projectLabel={`${titleOf(project)} ${detail}`} surface={surface} onSurface={onSurface}
      onProjects={onProjects} onHistory={openHistory} onNew={!busy && !running ? () => choose() : undefined} switchingDisabled={busy}/>
    <div className="conversation" ref={list} aria-label="电脑对话内容" onScroll={event => {
      const view = event.currentTarget
      allowAutoScroll.current = view.scrollHeight - view.clientHeight - view.scrollTop < 100
    }}>
      {!history.length && !showTurn ? reading || choosingDefault
        ? <div className="chat-empty" role="status"><p className="working-status">正在同步对话</p></div>
        : !error ? <ChatEmpty surface={surface}/> : null : null}
      {historyCursor ? <button className="text-button conversation-page" disabled={reading || readingOlder || !online} onClick={() => void older()}>{readingOlder ? '正在读取…' : '更早的消息'}</button> : null}
      {history.map((item, index) => <HistoryMessage key={[conversationId, string(item.id) || index, string(item.bodyHash), string(item.content || item.text).length].join('/')}
        item={item} deviceId={deviceId} projectId={projectId} conversationId={conversationId} online={online}/>)}
      {hasNewer ? <button className="text-button conversation-page" disabled={reading || readingOlder || !online} onClick={() => { allowAutoScroll.current = true; setHistoryRefresh(value => value + 1) }}>回到最新</button> : null}
      {sending ? <div className="user-message">{sending}<small role="status">发送中</small></div> : null}
      {showTurn && activePrompt && !promptSaved && !turnSaved ? <div className="user-message">{activePrompt}</div> : null}
      {showTurn && jobId ? <section className="chat-turn" aria-label="电脑执行过程">
        {running ? <div className="working-status" role="status"><span className="activity-dot"/>{status === 'cancel_requested' ? '正在停止' : string(latest?.message) || (status === 'running' || status === 'claimed' ? '电脑已接单' : '等待电脑接单')}</div> : null}
        {answer && !turnSaved ? <div className="assistant-message final-message"><Reply text={answer}/></div> : null}
        {activity.length ? <details className="turn-actions"><summary>执行过程 · {activity.length} 条记录</summary><div>{activity.map(item =>
          <div key={eventSequence(item)}><p>{string(item.message || item.failureCode)}</p>{eventKind(item) === 'diff' ? rows(item.data, 'items').map(file =>
            <p key={string(file.path)}>{file.before && file.after ? '修改' : file.after ? '新增' : '移除'} · {string(file.path)}</p>) : null}</div>)}</div></details> : null}
        {running ? [...approvals].map(([id, item]) => <div className="link-job" key={id}>
          <p>{string(item.message || record(item.data).title) || '电脑请求确认'}</p>
          {Object.hasOwn(approved, id) ? <small>{approved[id] ? '已同意' : '已拒绝'}</small> : <div className="link-actions">
            <button className="secondary-button" disabled={busy} onClick={() => void approve(id, true)}>同意</button>
            <button className="text-button" disabled={busy} onClick={() => void approve(id, false)}>拒绝</button>
          </div>}
        </div>) : null}
        {[...artifacts].map(([key, item]) => {
          const data = record(item.data), id = string(data.sessionId)
          const source = { id, sourceDeviceId: deviceId, projectId }
          return <div className="link-job" key={key}>
            <p>{string(data.name) || string(item.message)}</p>
            {data.transport === 'ros' && id && data.transferId ? <button className="text-button" disabled={busy || Boolean(saved[key])} onClick={() => void run(async () => {
              const result = await link('downloadResult', { ...source, transferId: data.transferId, name: data.name, sizeBytes: data.sizeBytes, sha256: data.sha256 })
              setSaved(previous => ({ ...previous, [key]: string(result.name || data.name) }))
            })}>{saved[key] ? '已保存到 下载/ModMind' : '保存到手机'}</button> :
              running && data.status === 'awaiting_acceptance' && id ? <button className="text-button" disabled={busy || accepted.includes(id)} onClick={() => void run(async () => {
                await link('acceptResult', source); setAccepted(previous => [...previous, id])
              })}>{accepted.includes(id) ? '等待电脑上传' : '接受产物'}</button> : null}
          </div>
        })}
      </section> : null}
      {error ? <div className="inline-error" role="alert">{error}{jobId ? <button className="text-button" onClick={() => setRetry(value => value + 1)}>重试连接</button> : null}</div> : null}
    </div>
    <form className="composer" onSubmit={event => { event.preventDefault(); if (text.trim()) void start('continue_conversation', text.trim()) }}>
      <textarea rows={1} aria-label="AI 消息" value={text} maxLength={2000} readOnly={running || busy}
        placeholder={online ? (surface === 'inspiration' ? '聊聊你的想法' : '发消息给电脑') : '电脑离线，暂不可发送'} onChange={event => setText(event.target.value)}/>
      <div className="composer-bottom">
        {surface === 'workspace' && (can('build') || can('test')) ? <button className="icon-button" type="button" aria-label="项目操作" disabled={!online || running || busy || (!revision && !project.summaryOnly)}
          onClick={() => setShowActions(true)}><Plus size={22}/></button> : null}
        {running ? <button className="send-button" type="button" aria-label="停止 AI" disabled={busy || status === 'cancel_requested'} onClick={() => void stop()}><Square size={16} fill="currentColor"/></button> :
          <button className="send-button" aria-label="发送消息" disabled={!online || (!revision && !project.summaryOnly) || !text.trim() || busy || choosingDefault || !can('continue_conversation')}><ArrowUp size={22}/></button>}
      </div>
    </form>
    <AnimatePresence>{showHistory ? <Sheet key="history" title="对话历史" className="history-sheet" side="right" close={() => setShowHistory(false)}><div className="panel-scroll">
      <label className="drawer-search"><Search size={17}/><input aria-label="搜索对话" placeholder="搜索对话" value={historySearch} onChange={event => setHistorySearch(event.target.value)}/></label>
      <button type="button" className="history-row history-new" disabled={busy || running} onClick={() => choose()}><SquarePen size={18}/><span>新建对话</span><Plus size={16}/></button>
      <p className="history-section">{surface === 'inspiration' ? '灵感台' : '工作台'}</p>
      {chatRows}{directoryCursor ? <button className="text-button" disabled={!online || loadingDirectory} onClick={() => setDirectoryPage(directoryCursor)}>加载更多对话</button> : null}{!matchingChats.length ? <p className="empty-small">{historySearch ? '没有匹配对话' : !chats && online ? '正在同步对话' : '还没有对话'}</p> : null}
    </div></Sheet> : null}</AnimatePresence>
    {showActions ? <Sheet title="项目操作" close={() => setShowActions(false)}><div className="panel-scroll">
      {(['build','test'] as const).filter(can).map(operation => <button type="button" key={operation} className="file-row" onClick={() => {
        setShowActions(false); void start(operation)
      }}><span>{operation === 'build' ? '构建' : '测试'}</span></button>)}
    </div></Sheet> : null}
  </div>
}
