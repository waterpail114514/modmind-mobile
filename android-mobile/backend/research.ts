import { createHash } from 'node:crypto'
import { readWebPage, searchWeb } from '../../src/main/webResearch'
import type { MobileWorkspace } from './workspace'
import { mappingIndexSource, mappingLoaderDocs } from '../shared/mappings'

export class MobileResearch {
  private cache = new Map<string,{at:number;value:Awaited<ReturnType<typeof readWebPage>>;revision:string}>()
  private pending=0
  constructor(private workspace:MobileWorkspace){}
  async operate(projectId:string,input:any,signal?:AbortSignal) {
    const project=await this.workspace.project(projectId)
    if(input.operation==='minecraft') {
      const version=project.minecraftVersion,loader=project.loader
      return {minecraftVersion:version,loader,mappings:mappingIndexSource(version)??null,loaderDocs:mappingLoaderDocs(loader,version)??null,
        query:[input.query??'',`Minecraft ${version}`,loader].filter(Boolean).join(' '),warning:'先读取来源并核对页面标注的版本；通用文档入口保留为通用范围。'}
    }
    if(this.pending>=2)throw Error('研究请求正在运行，请等待或停止本轮后重试')
    this.pending++
    try {
      if(input.operation==='search')return await searchWeb(input,signal)
      const key=JSON.stringify([input.url,input.offset??0,input.maxChars??12000])
      const cached=this.cache.get(key)
      if(cached&&cached.at>Date.now()-5*60000&&!input.refresh){
        if(input.revision&&input.revision!==cached.revision)throw Error('网页内容已变化，请重新读取引用')
        return {...cached.value,revision:cached.revision,cached:true}
      }
      const value=await readWebPage(input,signal)
      const revision=createHash('sha256').update(JSON.stringify([value.url,value.content])).digest('hex')
      if(input.revision&&input.revision!==revision)throw Error('网页内容已变化，请重新读取引用')
      this.cache.delete(key);this.cache.set(key,{at:Date.now(),value,revision})
      while(this.cache.size>32)this.cache.delete(this.cache.keys().next().value!)
      return {...value,revision,cached:false,source:{url:value.url,offset:input.offset??0,characters:value.content.length,revision}}
    }finally{this.pending--}
  }
}
