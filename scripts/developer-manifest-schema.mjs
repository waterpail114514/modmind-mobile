import fs from 'node:fs/promises'
import path from 'node:path'
import ts from 'typescript'

export async function developerManifestSchema(root) {
  const schemaSource = ts.transpileModule(await fs.readFile(path.join(root, 'src/shared/studioSchema.ts'), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const schemaExports = {}; new Function('exports', schemaSource)(schemaExports)
  const str = { type: 'string', minLength: 1, maxLength: 80 }
  const scope = { studioIds: { type: 'array', minItems: 1, maxItems: 32, uniqueItems: true, items: str }, loaders: { type: 'array', minItems: 1, maxItems: 32, uniqueItems: true, items: str } }
  const entries = (required, properties) => ({ type: 'array', maxItems: 128, items: { type: 'object', required, properties, additionalProperties: false } })
  return { type: 'object', required: ['format', 'apiVersion', 'hostVersion', 'id', 'name', 'version', 'main', 'renderer', 'style'], additionalProperties: false, properties: {
    format: { const: 'modmind-feature' }, apiVersion: { const: 2 }, hostVersion: { const: '1.5.0-plugintest' }, id: { type: 'string', pattern: '^[a-z][a-z0-9-]{0,63}$' }, name: str,
    version: { type: 'string', pattern: '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$' }, main: { const: 'main.cjs' }, renderer: { const: 'renderer.js' }, style: { const: 'renderer.css' }, ...scope,
    capabilities: entries(['id', 'name', 'description'], { id: str, name: str, description: { type: 'string', minLength: 1, maxLength: 2000 } }),
    views: entries(['id', 'label', 'component', 'icon'], { id: str, label: str, component: str, icon: str, group: str, order: { type: 'number' }, ...scope }),
    settings: { type: 'array', maxItems: 0 },
    actions: entries(['id', 'handler', 'permission', 'inputSchema'], { id: str, handler: str, permission: { enum: ['read', 'write', 'network', 'process'] }, inputSchema: { type: 'object' }, projectRequired: { type: 'boolean' }, surfaces: { type: 'array', uniqueItems: true, items: { enum: ['workbench', 'inspiration'] } }, inspirationOutput: { type: 'boolean' }, ...scope }),
    tools: entries(['name', 'action', 'description'], { name: { type: 'string', pattern: '^modmind_[a-z0-9_]+$' }, action: str, description: { type: 'string', minLength: 1, maxLength: 4000 } }),
    studios: { type: 'array', maxItems: 128, items: schemaExports.STUDIO_DEFINITION_SCHEMA },
    hostCapabilities: { type: 'array', uniqueItems: true, items: { enum: ['runtime', 'studioV1'] } }, dependencies: { type: 'array', maxItems: 0 },
    events: { type: 'array', maxItems: 64, uniqueItems: true, items: { type: 'string', pattern: '^[a-zA-Z][a-zA-Z0-9:_-]{0,79}$' } }, assets: { type: 'object', additionalProperties: { type: 'string' } }
  } }
}
