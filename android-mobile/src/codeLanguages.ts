import type {Extension} from '@codemirror/state'
import {ensureSyntaxTree,StreamLanguage} from '@codemirror/language'
import type {Diagnostic} from '@codemirror/lint'
import type {EditorView} from '@codemirror/view'

const MAX_DIAGNOSTIC_LENGTH=96*1024

function syntaxDiagnostics(view:EditorView):Diagnostic[]{
  if(!view.state.doc.length||view.state.doc.length>MAX_DIAGNOSTIC_LENGTH)return []
  const tree=ensureSyntaxTree(view.state,view.state.doc.length,25)
  if(!tree)return []
  const diagnostics:Diagnostic[]=[]
  tree.iterate({enter(node){
    if(!node.type.isError||diagnostics.length===40)return
    const from=Math.min(node.from,Math.max(0,view.state.doc.length-1))
    diagnostics.push({from,to:Math.max(node.to,from+1),severity:'error',message:'此处语法不完整或无效'})
  }})
  return diagnostics
}

export async function codeLanguage(file:string,segmented:boolean):Promise<Extension>{
  const name=file.toLowerCase()
  let language:Extension
  if(name.endsWith('.java'))language=(await import('@codemirror/lang-java')).java()
  else if(/\.(json|bbmodel|mcmeta)$/.test(name))language=(await import('@codemirror/lang-json')).json()
  else if(/\.(ya?ml)$/.test(name))language=(await import('@codemirror/lang-yaml')).yaml()
  else if(/\.(?:js|ts)$/.test(name))language=(await import('@codemirror/lang-javascript')).javascript({typescript:name.endsWith('.ts')})
  else if(name.endsWith('.md'))return (await import('@codemirror/lang-markdown')).markdown()
  else if(/\.(?:gradle|groovy)$/.test(name))return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/groovy')).groovy)
  else if(name.endsWith('.kts'))return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/clike')).kotlin)
  else if(name.endsWith('.py'))return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/python')).python)
  else if(name.endsWith('.toml'))return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/toml')).toml)
  else if(name.endsWith('.properties'))return StreamLanguage.define((await import('@codemirror/legacy-modes/mode/properties')).properties)
  else return []
  if(segmented)return language
  return [language,(await import('@codemirror/lint')).linter(syntaxDiagnostics,{delay:700})]
}
