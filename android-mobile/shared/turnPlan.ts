import type { AiActivity } from '../../src/shared/aiActivity'

export const turnPlanStatuses=['pending','in_progress','completed'] as const
export interface TurnPlanItem {
  id:string
  title:string
  status:typeof turnPlanStatuses[number]
}
export type PublishTurnPlan=(items:TurnPlanItem[])=>Promise<void>

export function turnPlanActivity(items:TurnPlanItem[],startedAt:string):AiActivity {
  const completed=items.filter(item=>item.status==='completed').length
  const statusLabels={pending:'待处理',in_progress:'进行中',completed:'AI 标记完成'}
  const finished=items.length===completed
  return {
    kind:'tool',tool:'modmind_mobile_plan',title:items.length?'本轮计划':'本轮计划已清空',status:finished?'completed':'running',startedAt,
    progress:{current:completed,total:items.length},detail:`AI 标记 ${completed} / ${items.length} 项完成`,
    output:items.map(item=>`${statusLabels[item.status]} · ${item.title.replace(/\s+/g,' ')}`).join('\n')
  }
}
