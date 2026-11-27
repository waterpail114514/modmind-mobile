import type {ConversationEventRecord} from '../../src/shared/types'

export const conversationPageSize=100
export const conversationWindowLimit=240

export interface ConversationWindow {
  windowStart:number
  windowEnd:number
  events:ConversationEventRecord[]
}

export const emptyConversationWindow:ConversationWindow={windowStart:1,windowEnd:0,events:[]}

export function joinConversationWindows(current:ConversationWindow,page:ConversationWindow,keep:'oldest'|'newest'):ConversationWindow {
  const first=current.windowEnd?Math.min(current.windowStart,page.windowStart):page.windowStart
  const last=Math.max(current.windowEnd,page.windowEnd)
  const windowStart=keep==='newest'?Math.max(first,last-conversationWindowLimit+1):first
  const windowEnd=keep==='oldest'?Math.min(last,first+conversationWindowLimit-1):last
  const records=new Map<string,ConversationEventRecord>()
  for(const event of [...current.events,...page.events]){
    const existing=records.get(event.eventId)
    if(!existing||event.sequence>=existing.sequence)records.set(event.eventId,event)
  }
  const events=[...records.values()].filter(event=>event.sequence>=windowStart&&event.sequence<=windowEnd).sort((a,b)=>a.sequence-b.sequence)
  return {windowStart,windowEnd,events}
}
