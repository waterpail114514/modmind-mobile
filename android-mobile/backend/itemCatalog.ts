import { bundledVanillaItems } from '../../feature-plugins/item-editor/src/main/itemCatalogBundled'
import { catalogPageSize, catalogVersions, type ItemCatalogPage } from '../shared/itemCatalog'
import type { VanillaItemKind } from '../../src/shared/itemEditor'

export function mobileItemCatalog(input: {
  version: string; query?: string; kind?: VanillaItemKind; offset?: number
}): ItemCatalogPage {
  const { version, kind, offset = 0 } = input
  const catalog = catalogVersions.some(candidate => candidate === version) ? bundledVanillaItems(version) : null
  if (!catalog) return { version, supported: false, items: [], total: 0, nextOffset: null }
  const search = input.query?.trim().toLowerCase().replace(/^minecraft:/, '') ?? ''
  const matches = catalog.filter(item => {
    return (!kind || item.kind === kind) && (
      !search || item.id.includes(search) || item.name.includes(search) || item.englishName.toLowerCase().includes(search)
    )
  })
  const end = offset + catalogPageSize
  return {
    version, supported: true, items: matches.slice(offset, end), total: matches.length,
    nextOffset: end < matches.length ? end : null
  }
}
