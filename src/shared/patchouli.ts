export interface PatchouliBookInput {
  bookId: string
  name: string
  landingText: string
  locale?: string
  namespace?: string
  baseline?: string
  raw?: Record<string, unknown>
  categories: Array<{ id: string; name: string; description?: string; icon: string; raw?: Record<string, unknown>; entries: Array<{ id: string; name: string; icon: string; text: string; pages?: Array<Record<string, unknown>>; raw?: Record<string, unknown> }> }>
}

export const patchouliSourceIdPattern = '^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\\.|$))[a-z0-9](?:[a-z0-9_.-]{0,61}[a-z0-9_-])?$'
export const patchouliLocalePattern = '^[a-z]{2,3}_[a-z0-9]{2,8}$'
export type PatchouliBookSource = {namespace:string;bookId:string;locale:string}
