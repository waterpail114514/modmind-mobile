import {PrivateDocuments} from './privateDocuments'
import {randomUUID,createHash} from 'node:crypto'
import {openAiV1BaseUrl} from '../../src/main/deviceIntegration'
import {networkFetch} from '../../src/main/networkRequest'
import {imageStudioPresets} from '../../src/shared/imageStudioPresets'
type Capabilities={sizes:string[];qualities:string[];maxReferences:number;maxCount:number}
type Config={baseUrl:string;apiKey:string;model:string;capabilities:Capabilities}
type Preset={id:string;projectId?:string;title:string;prompt:string;at:string}
type State={custom?:Config;presets:Preset[]}
const revision=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex')
export class MobileImageSettings {
  private file='image-studio.private.json';private tail=Promise.resolve()
  constructor(root:string,private documents=new PrivateDocuments(root)){}
  private async state():Promise<State>{return this.documents.read(this.file,{presets:[]})}
  private mutate<T>(work:(state:State)=>T|Promise<T>){const operation=this.tail.catch(()=>{}).then(async()=>{const state=await this.state(),result=await work(state);await this.documents.write(this.file,state);return result});this.tail=operation.then(()=>{},()=>{});return operation}
  async custom(){return (await this.state()).custom}
  async info(projectId:string){const state=await this.state();return {provider:state.custom?{kind:'custom',baseUrl:state.custom.baseUrl,model:state.custom.model,keySaved:Boolean(state.custom.apiKey),capabilities:state.custom.capabilities,source:'用户确认的接口能力；实际请求按回执核对'}:{kind:'account',capabilities:{sizes:['1024x1024'],qualities:['medium'],maxReferences:0,maxCount:1},source:'ModMind 图片线路'},presets:[...imageStudioPresets.map(v=>({id:v.id,title:v.label,prompt:v.prompt,requiresReference:v.requiresReference,scope:'builtin'})),...state.presets.filter(v=>!v.projectId||v.projectId===projectId).map(v=>({...v,scope:v.projectId?'project':'global'}))],revision:revision(state.presets.filter(v=>!v.projectId||v.projectId===projectId))}}
  async configure(input:any){return this.mutate(state=>{
    if(input.clear){delete state.custom;return {saved:true,provider:'account'}}
    if(typeof input.model!=='string'||!input.model.trim()||input.model.length>128||typeof input.baseUrl!=='string')throw Error('请填写图片 API 地址与模型')
    const baseUrl=openAiV1BaseUrl(input.baseUrl),apiKey=input.apiKey||state.custom?.apiKey
    if(!apiKey||/[\r\n\0]/.test(apiKey))throw Error('请填写有效的图片 API 密钥')
    const c=input.capabilities as Capabilities
    if(!c||!c.sizes?.length||c.sizes.length>8||c.sizes.some(v=>!/^(auto|\d{2,4}x\d{2,4})$/.test(v))||c.qualities.some(v=>!['low','medium','high','auto'].includes(v))||!c.qualities.length||!Number.isInteger(c.maxReferences)||c.maxReferences<0||c.maxReferences>3||!Number.isInteger(c.maxCount)||c.maxCount<1||c.maxCount>3)throw Error('接口能力格式无效：最多三张参考图和三个输出')
    state.custom={baseUrl,apiKey,model:input.model.trim(),capabilities:c};return {saved:true,model:state.custom.model}
  })}
  async discover(signal?:AbortSignal){const config=await this.custom();if(!config)throw Error('请先保存自定义图片 API');const response=await networkFetch(config.baseUrl+'/models',{headers:{Authorization:'Bearer '+config.apiKey},signal:signal?AbortSignal.any([signal,AbortSignal.timeout(15000)]):AbortSignal.timeout(15000)});if(!response.ok)throw Error('图片模型目录返回 '+response.status);const length=Number(response.headers.get('content-length')??0);if(length>256*1024)throw Error('模型目录超过 256 KiB');let text='';for await(const chunk of response.body as any){text+=Buffer.from(chunk).toString('utf8');if(Buffer.byteLength(text)>256*1024)throw Error('模型目录超过 256 KiB')}const value=JSON.parse(text);return {models:(Array.isArray(value.data)?value.data:[]).slice(0,128).filter((v:any)=>typeof v.id==='string'&&v.id.length<=128).map((v:any)=>({id:v.id,capabilities:v.capabilities??null})),source:config.baseUrl+'/models',note:'目录包含服务商返回的模型，选择支持图片生成或编辑的模型'} }
  async preset(projectId:string,input:any){return this.mutate(state=>{
    const current=state.presets.filter(v=>!v.projectId||v.projectId===projectId)
    if(revision(current)!==input.revision)throw Error('预设已更新，请重新读取；草稿保留')
    const previous=input.presetId?state.presets.find(v=>v.id===input.presetId&&(!v.projectId||v.projectId===projectId)):undefined
    if(input.presetId&&!previous)throw Error('预设不属于当前项目范围')
    if(input.remove){state.presets=state.presets.filter(v=>v!==previous);return {removed:true}}
    if(!previous&&state.presets.length>=64)throw Error('自定义预设最多保留 64 条，请整理后再保存')
    if(typeof input.title!=='string'||typeof input.prompt!=='string'||!['global','project'].includes(input.scope))throw Error('请填写预设名称、提示词和作用范围')
    const value:Preset={id:previous?.id??randomUUID(),...(input.scope==='project'?{projectId}:{}),title:input.title.trim(),prompt:input.prompt.trim(),at:new Date().toISOString()}
    if(!value.title||!value.prompt)throw Error('预设名称和提示词不能为空')
    state.presets=state.presets.filter(v=>v!==previous);state.presets.push(value);return {saved:true,presetId:value.id}
  })}
}
