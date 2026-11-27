import type { ModpackKeybindConflict } from './types'

export const keybindActionPattern = '^key_[A-Za-z0-9_.-]+$'
export const keybindValuePattern = '^key\\.(?:keyboard|mouse)\\.[a-z0-9_.-]+$'
export const keybindEditLimit = 64
const bindingPattern = new RegExp(keybindValuePattern, 'i')

export function normalizeKeybind(value: string): string {
  const normalized = value.trim()
  if (!bindingPattern.test(normalized)) throw new Error(`invalid key binding: ${value}`)
  return normalized
}

export function detectKeybindConflicts(bindings: Record<string, string>): ModpackKeybindConflict[] {
  const groups = new Map<string, string[]>()
  for (const [action, value] of Object.entries(bindings)) {
    const key = normalizeKeybind(value).toLowerCase()
    if (key === 'key.keyboard.unknown') continue
    const actions = groups.get(key) ?? []
    actions.push(action)
    groups.set(key, actions)
  }
  return [...groups.entries()].filter(([, actions]) => actions.length > 1).map(([key, actions]) => ({key, bindings: actions}))
}
