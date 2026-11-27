export const EDITABLE_TEXT = /\.(?:bbmodel|java|json|json5|snbt|mcmeta|zs|toml|properties|gradle|kts|md|txt|mcfunction|lang|cfg|conf|yaml|yml|js|mjs|cjs|ts|xml|py|glsl|vsh|fsh|gsh|csh)$/i
export const MANAGED_DIRECTORIES = new Set(['.gradle', '.git', '.modmind', '.mobile-history', 'node_modules', 'build', 'out', 'run', 'run-server', 'exports', 'logs', 'crash-reports', '__MACOSX'])

export function assertManagedPath(relative: string) {
  const value = relative.replaceAll('\\', '/')
  if (!value || value.split('/').some(part => !part || part === '.' || part === '..' || MANAGED_DIRECTORIES.has(part))
    || /[\x00-\x1f:]/.test(value) || value.startsWith('/') || /^(?:gradle(?:\/|$)|mobile\.project\.json$|modmind-transfer\.json$)/i.test(value)) {
    throw Error('此位置由应用或构建工具管理，不能移动、删除或恢复到这里')
  }
  return value
}

export const recoveryFileSupported = (relative: string) => EDITABLE_TEXT.test(relative) || /\.png$/i.test(relative)
