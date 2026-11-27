import {ChevronRight} from 'lucide-react'
import type {Studio} from './types'

export type StarterTool='data-packs'|'resource-packs'

export default function ProjectStarter({open}:{open(kind:Studio,tool?:StarterTool):void}){
  return <div className="panel-scroll project-starter">
    <button className="settings-link" onClick={()=>open('mod')}>
      <span className="settings-nav-copy"><span>制作模组</span><small>Fabric 1.21.1。首次构建需要准备 Gradle 与项目依赖，缓存齐全后可离线。</small></span>
      <ChevronRight size={17}/>
    </button>
    <button className="settings-link" onClick={()=>open('modpack')}>
      <span className="settings-nav-copy"><span>制作整合包</span><small>先建立清单。添加模组后可检查文件和版本，再决定导出方式。</small></span>
      <ChevronRight size={17}/>
    </button>
    <button className="settings-link" onClick={()=>open('modpack','data-packs')}>
      <span className="settings-nav-copy"><span>制作数据包</span><small>在整合包中离线创建配方、标签和掉落表。</small></span>
      <ChevronRight size={17}/>
    </button>
    <button className="settings-link" onClick={()=>open('modpack','resource-packs')}>
      <span className="settings-nav-copy"><span>制作资源包</span><small>在整合包中离线新建资源包，也可以导入已有 ZIP。</small></span>
      <ChevronRight size={17}/>
    </button>
  </div>
}
