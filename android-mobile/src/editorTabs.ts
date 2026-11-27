export type EditorContext={anchor:number;head:number;top:number;left:number}
export type EditorTab={path:string;segment?:number;context?:EditorContext}

const key='modmind.mobile.editor-tabs.v1'
export const editorTabLimit=4
type WorkspaceTabs={projectId:string;tabs:EditorTab[]}

function readWorkspaces():WorkspaceTabs[]{
  try{
    const value=JSON.parse(localStorage.getItem(key)||'[]')
    return Array.isArray(value)?value.slice(0,8):[]
  }catch{return []}
}

export function readEditorTabs(projectId:string):EditorTab[]{
  const tabs=readWorkspaces().find(value=>value?.projectId===projectId)?.tabs
  return Array.isArray(tabs)?tabs.filter(tab=>typeof tab?.path==='string'&&tab.path.length<=1024).slice(0,editorTabLimit):[]
}

export function writeEditorTabs(projectId:string,tabs:EditorTab[]){
  try{
    const others=readWorkspaces().filter(value=>value?.projectId!==projectId)
    localStorage.setItem(key,JSON.stringify([{projectId,tabs},...others].slice(0,8)))
  }catch{/* Keep the current editor open when WebView storage is unavailable. */}
}
