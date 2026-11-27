import type { useConfirmDialog } from '../../src/renderer/src/components/InteractionDialogs'
import type { BuildPreparation } from '../shared/buildPreparation'
import { rpc } from './bridge'

type Confirm = ReturnType<typeof useConfirmDialog>['confirm']

export async function chooseBuildMode(projectId: string, offline: boolean, confirm: Confirm, module?: string, recover = false) {
  const { distribution, maven } = await rpc<BuildPreparation>('query', { operation: 'build_preparation', projectId, module })
  if (maven) {
    if (maven.ready && !recover) return offline
    const component = maven.ready ? `复用 Apache Maven ${maven.version} 和本地缓存。` : `从 ${maven.host} 下载 Apache Maven ${maven.version}（${maven.bytes.toLocaleString()} B）并校验 SHA-512。`
    const proceed = await confirm({ title: recover ? '联网重试构建任务？' : '准备构建环境？',
      message: component + 'Maven 会下载缺少的插件和项目依赖，容量由实际依赖决定。',
      confirmLabel: recover ? '联网重试' : '联网准备', cancelLabel: '取消', actionIcon: 'continue' })
    return proceed ? false : undefined
  }
  if (!recover && (!distribution || distribution.ready)) return offline
  const detail = distribution && !distribution.ready
    ? `需要从 ${distribution.host} 下载 Gradle ${distribution.version}（${distribution.variant}）。`
    : distribution ? '复用已准备的 Gradle 和本机依赖缓存。' : '按项目 Wrapper 配置准备 Gradle 分发。'
  const proceed = await confirm({ title: recover ? '联网重试构建任务？' : '准备构建环境？',
    message: detail + 'Gradle 将解析并下载缺少的 Minecraft 和 Maven 依赖，所需容量由实际依赖决定。',
    confirmLabel: recover ? '联网重试' : '联网准备', cancelLabel: '取消', actionIcon: 'continue' })
  return proceed ? false : undefined
}
