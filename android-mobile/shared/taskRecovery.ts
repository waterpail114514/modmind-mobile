export const INTERRUPTED_TURN_NOTICE = 'mobile-interrupted'

export type BuildProcessRecovery = {
  state: 'unavailable' | 'none' | 'reaped' | 'incomplete'
  found: number
  reaped: number
}
