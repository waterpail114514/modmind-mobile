import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as client from 'react-dom/client'
import * as jsxRuntime from 'react/jsx-runtime'
import {resolvePreviewPages} from '../../src/shared/developerRenderer'
import {themeCssVariables} from '../../src/shared/appTheme'

type Declaration={id:string;label:string;component:string}
type Manifest={id:string;apiVersion:number;views?:Declaration[];settings?:Declaration[]}
type Config={manifest:Manifest;page:string;dark:boolean;allowDraft?:boolean}
const previewWindow=window as Window & {
  previewConfig:Config
  __modmindFeatureHost:unknown
  __modmindRegisterFeature:(id:string,value:unknown)=>void
}
const {manifest,page,dark}=previewWindow.previewConfig
const root=document.getElementById('root')!
const renderer=client.createRoot(root)
function showError(reason:unknown){
  const error=reason instanceof Error?reason.message:String(reason)
  renderer.render(<p role="alert">{error}</p>)
}
window.addEventListener('error',event=>showError(event.message))
window.addEventListener('unhandledrejection',event=>showError(event.reason))
document.documentElement.style.colorScheme=dark?'dark':'light'
for(const [key,color] of Object.entries(themeCssVariables(undefined,dark?'dark':'light'))){
  document.documentElement.style.setProperty(key,color)
}
const unsupported=async()=>{throw Error('当前为页面预览，业务动作需要独立调试环境')}
function sendToWorkbench(text:string){
  if(!previewWindow.previewConfig.allowDraft)throw Error('从功能管理打开已安装页面后可提交工作台草稿')
  if(!navigator.userActivation.isActive||typeof text!=='string'||!text.trim()||text.length>4000)throw Error('请点按发送，草稿最多 4000 字')
  location.assign('/workbench-draft?'+new URLSearchParams({text}))
}
Object.assign(window,{modmind:{featurePlugins:{invoke:unsupported,onEvent:()=>()=>{}}}})
previewWindow.__modmindFeatureHost={React,ReactDOM:{...ReactDOM,...client},jsxRuntime}
previewWindow.__modmindRegisterFeature=(id,value)=>{
  const views=[...(manifest.views??[]),...(manifest.settings??[])]
  const pages=resolvePreviewPages({...manifest,views},id,value)
  const selected=pages.find(entry=>entry.id===page)??(!page?pages[0]:undefined)
  if(!selected){if(page)throw Error('扩展包未声明所选页面');renderer.render(<p>当前包没有声明页面</p>);return}
  const Page=selected.component
  renderer.render(<Page project={{name:'示例项目',namespace:'devtest',kind:'development',loader:'development',minecraftVersion:'1'}} visible darkMode={dark} uiMode="advanced" projectBusy={false} sendToWorkbench={sendToWorkbench}/>)
}
const script=document.createElement('script')
script.src='/renderer.js'
script.onerror=()=>showError('无法读取扩展界面')
document.body.append(script)
