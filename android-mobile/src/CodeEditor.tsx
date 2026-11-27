import { useEffect, useRef } from 'react'
import { Annotation, EditorState, Compartment } from '@codemirror/state'
import { EditorView, lineNumbers, highlightActiveLine, highlightActiveLineGutter, keymap, drawSelection } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { HighlightStyle, syntaxHighlighting, bracketMatching, indentOnInput } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import {codeLanguage} from './codeLanguages'
import type {EditorContext} from './editorTabs'
const syncValue = Annotation.define<boolean>()
const highlighting = HighlightStyle.define([
  { tag: tags.keyword, color: 'var(--theme-accent)', fontWeight: '500' },
  { tag: [tags.typeName, tags.className], color: 'var(--theme-text)' },
  { tag: [tags.propertyName, tags.definition(tags.variableName)], color: 'var(--theme-accent)' },
  { tag: [tags.string, tags.regexp], color: 'var(--theme-success)' },
  { tag: [tags.number, tags.bool, tags.atom], color: 'var(--theme-warning)' },
  { tag: tags.comment, color: 'var(--theme-muted)', fontStyle: 'italic' },
  { tag: tags.invalid, color: 'var(--theme-danger)' }
])

export default function CodeEditor({ value, onChange, file, dark, eol, readOnly = false, onSelection, location, segment, context, onContext }: { value: string; onChange(value: string): void; file: string; dark: boolean; eol?: '\n' | '\r\n'; readOnly?: boolean; onSelection?(range: {from:number;to:number} | null): void; location?: {line:number}; segment?:number; context?:EditorContext; onContext?(file:string,segment:number|undefined,context:EditorContext):void }) {
  const container = useRef<HTMLDivElement>(null), editor = useRef<EditorView>(), callback = useRef(onChange)
  const selection = useRef(onSelection)
  selection.current = onSelection
  const theme = useRef(new Compartment())
  const language = useRef(new Compartment())
  const saveContext = useRef(onContext)
  saveContext.current=onContext
  callback.current = onChange
  const skin = (dark: boolean) => EditorView.theme({ '&': { height: '100%', backgroundColor: 'var(--theme-panel)', color: 'var(--theme-text)', fontSize: '14px' }, '.cm-scroller': { fontFamily: 'ui-monospace, monospace', lineHeight: '1.65', overflow: 'auto' }, '.cm-content': { padding: '12px 0', caretColor: 'var(--theme-accent)' }, '.cm-gutters': { backgroundColor: 'var(--theme-panel)', color: 'var(--theme-subtle)', border: 'none', minWidth: '36px' }, '.cm-activeLine, .cm-activeLineGutter': { backgroundColor: 'var(--theme-selected)' }, '.cm-cursor': { borderLeftColor: 'var(--theme-accent)' }, '.cm-selectionBackground, &.cm-focused .cm-selectionBackground': { backgroundColor: 'var(--theme-selection)' }, '&.cm-focused': { outline: 'none' } }, { dark })
  useEffect(() => {
    if (!container.current) return
    const view = new EditorView({ parent: container.current, state: EditorState.create({ doc: value, extensions: [...(eol ? [EditorState.lineSeparator.of(eol)] : []), EditorState.readOnly.of(readOnly), EditorView.editable.of(!readOnly), lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), drawSelection(), history(), bracketMatching(), indentOnInput(), syntaxHighlighting(highlighting), keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]), theme.current.of(skin(dark)), language.current.of([]), EditorView.contentAttributes.of({ 'aria-label': '文件内容', autocapitalize: 'off', autocorrect: 'off', spellcheck: 'false' }), EditorView.updateListener.of(update => { if (update.transactions.some(change=>change.docChanged&&!change.annotation(syncValue))) callback.current(update.state.sliceDoc()); if (update.selectionSet || update.docChanged) { const {from,to,empty}=update.state.selection.main; selection.current?.(empty ? null : {from,to}) } })] }) })
    editor.current = view
    let timer:ReturnType<typeof setTimeout>
    const capture=()=>{
      const {anchor,head}=view.state.selection.main
      saveContext.current?.(file,segment,{anchor,head,top:view.scrollDOM.scrollTop,left:view.scrollDOM.scrollLeft})
    }
    const schedule=()=>{clearTimeout(timer);timer=setTimeout(capture,220)}
    view.dom.addEventListener('pointerup',schedule)
    view.dom.addEventListener('keyup',schedule)
    view.scrollDOM.addEventListener('scroll',schedule,{passive:true})
    const flush=()=>{if(document.visibilityState==='hidden')capture()}
    document.addEventListener('visibilitychange',flush)
    if(context&&!location){
      const limit=(position:number)=>Number.isFinite(position)?Math.max(0,Math.min(Math.trunc(position),view.state.doc.length)):0
      view.dispatch({selection:{anchor:limit(context.anchor),head:limit(context.head)}})
      view.requestMeasure({read:()=>null,write:()=>{
        view.scrollDOM.scrollTop=context.top
        view.scrollDOM.scrollLeft=context.left
      }})
    }
    void codeLanguage(file,Boolean(eol)).then(extension=>{
      if(editor.current===view)view.dispatch({effects:language.current.reconfigure(extension)})
    }).catch(()=>{/* Plain text editing remains available if a language chunk fails to load. */})
    return () => {
      clearTimeout(timer)
      capture()
      document.removeEventListener('visibilitychange',flush)
      view.dom.removeEventListener('pointerup',schedule)
      view.dom.removeEventListener('keyup',schedule)
      view.scrollDOM.removeEventListener('scroll',schedule)
      selection.current?.(null); editor.current = undefined; view.destroy()
    }
  }, [file, eol, readOnly, segment])
  useEffect(() => { const view = editor.current; if (view && value !== view.state.sliceDoc()) view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: value }, annotations:syncValue.of(true) }) }, [value])
  useEffect(() => {
    const view = editor.current
    if (!view || !location || location.line > view.state.doc.lines) return
    const position = view.state.doc.line(location.line).from
    view.dispatch({ selection: { anchor: position }, effects: EditorView.scrollIntoView(position, { y: 'center' }) })
  }, [file, location, readOnly, eol])
  useEffect(() => { editor.current?.dispatch({ effects: theme.current.reconfigure(skin(dark)) }) }, [dark])
  return <div className="code-editor" ref={container} />
}
