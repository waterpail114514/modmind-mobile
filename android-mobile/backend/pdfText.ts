import './pdfDom'
import path from 'node:path'
import {fileURLToPath} from 'node:url'
import {getDocument} from 'pdfjs-dist/legacy/build/pdf.mjs'
// The same fixed parser worker is bundled with the application for offline use.
// @ts-expect-error PDF.js ships this worker without a declaration file.
import {WorkerMessageHandler} from 'pdfjs-dist/legacy/build/pdf.worker.mjs'
;(globalThis as any).pdfjsWorker={WorkerMessageHandler}
export async function mobilePdfText(bytes:Buffer,page:number,signal?:AbortSignal) {
  signal?.throwIfAborted()
  const dataRoot=path.join(path.dirname(fileURLToPath(import.meta.url)),'pdf-data')
  const task=getDocument({data:new Uint8Array(bytes),isEvalSupported:false,useSystemFonts:false,disableFontFace:true,useWorkerFetch:false,cMapUrl:path.join(dataRoot,'cmaps')+path.sep,cMapPacked:true,standardFontDataUrl:path.join(dataRoot,'standard_fonts')+path.sep,verbosity:0})
  const abort=()=>{void task.destroy()}
  signal?.addEventListener('abort',abort,{once:true})
  try {
    const pdf=await task.promise
    signal?.throwIfAborted()
    if(page>pdf.numPages)throw Error('PDF 共 '+pdf.numPages+' 页，请重新选择页码')
    const current=await pdf.getPage(page)
    const content=await current.getTextContent()
    const text=content.items.map(item=>'str' in item?item.str+(item.hasEOL?'\n':' '):'').join('').trim()
    current.cleanup()
    return {text,totalPages:pdf.numPages}
  }catch(error){if((error as Error).name==='PasswordException')throw Error('PDF 已加密，请使用已解密的副本');throw error}
  finally{signal?.removeEventListener('abort',abort);await task.destroy()}
}
