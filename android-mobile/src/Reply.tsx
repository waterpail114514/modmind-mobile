import { useMemo, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { native } from './bridge'
import {parseInspirationWorkflow} from '../../src/shared/inspirationWorkflow'
export default function Reply({text,onFile}:{text:string;onFile?(path:string,line?:number,source?:{entry?:string;revision?:string}):void}){
  const [error,setError]=useState('')
  const html=useMemo(()=>{const preview=parseInspirationWorkflow(text);return DOMPurify.sanitize(marked.parse(preview?.protocol?preview.reply||'正在整理讨论产物…':text,{async:false}) as string,{ALLOWED_TAGS:['p','br','strong','em','del','code','pre','blockquote','ul','ol','li','a','h1','h2','h3','h4','hr','table','thead','tbody','tr','td','th'],ALLOWED_ATTR:['href','title'],ALLOWED_URI_REGEXP:/^(?:(?:https|modmind-source):|[^a-z]|[a-z+.-]+(?:[^a-z+.-:]|$))/i})},[text])
  return <><div className="reply-markdown" dangerouslySetInnerHTML={{__html:html}} onClick={event=>{
    const anchor=(event.target as HTMLElement).closest('a');if(!anchor)return
    event.preventDefault();const href=anchor.getAttribute('href')||''
    setError('')
    if(/^modmind-source:/i.test(href)&&onFile){try{const source=new URL(href),path=source.searchParams.get('path')??'',line=Number(source.searchParams.get('line'));if(!path||/[\\:\x00-\x1f]/.test(path)||path.startsWith('/')||path.split('/').some(part=>part==='..'))throw Error();onFile(path,Number.isSafeInteger(line)&&line>0?line:undefined,{entry:source.searchParams.get('entry')??undefined,revision:source.searchParams.get('revision')??undefined})}catch{setError('来源链接无效，请重新读取来源')}}
    else if(/^https:\/\//i.test(href))void native('openUrl',{url:href}).catch(e=>setError(e.message||'链接未打开，请重试'))
    else if(onFile&&href&&!/^(?:[a-z]+:|\/)/i.test(href)){
      try{const source=new URL(href,'https://project.invalid/');const path=decodeURIComponent(source.pathname.slice(1));if(!path||path.split('/').some(part=>part==='..'))throw Error('来源路径无效');const line=Number(source.searchParams.get('line')??source.hash.match(/^#L(\d+)$/)?.[1]);onFile(path,Number.isSafeInteger(line)&&line>0?line:undefined)}catch{setError('来源路径格式无效，请重新读取来源')}
    }
  }}/>{error?<p className="inline-error" role="alert">{error}</p>:null}</>
}
