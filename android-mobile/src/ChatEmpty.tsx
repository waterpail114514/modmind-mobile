import type { AiSurface } from '../../src/shared/types'
import modmindLogo from '../../src/renderer/src/assets/logo.png'

export default function ChatEmpty({ surface }: { surface: AiSurface }) {
  return <div className="chat-empty">
    <img className="empty-logo" src={modmindLogo} alt="ModMind" width={56} height={56}/>
    <h1>{surface === 'inspiration' ? '有什么新想法？' : '今天想做点什么？'}</h1>
  </div>
}
