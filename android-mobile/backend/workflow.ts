import { createHash, randomUUID } from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { InspirationWorkflowStore, type InspirationWorkflowIdentity } from '../../src/main/inspirationWorkflowStore'
import type { InspirationKnowledgeStore } from '../../src/main/inspirationKnowledgeStore'
import type { InspirationFeatures } from '../../src/shared/inspirationFeatures'
import type { InspirationWorkflow } from '../../src/shared/inspirationWorkflow'
import { INSPIRATION_OPEN, INSPIRATION_CLOSE, parseInspirationWorkflow } from '../../src/shared/inspirationWorkflow'
import { normalizeInspirationSubmission } from '../../src/shared/inspirationSubmission'
import type {InspirationNote} from '../../src/shared/inspirationKnowledge'

export interface MobileWorkflowArtifact extends InspirationWorkflowIdentity {
  workflow: InspirationWorkflow
  revision: string
  finalized: boolean
  promptEdit?: string
  answers?: Record<string, string>
  adopted?: string[]
  handoff?: { id: string; content: string }
}

/** Reuses the desktop protocol, source verification and atomic knowledge receipts. */
export class MobileWorkflow {
  private records: InspirationWorkflowStore
  constructor(private root: string, private notes: InspirationKnowledgeStore) {
    this.records = new InspirationWorkflowStore(path.join(root, 'knowledge'), notes)
  }
  private directory(projectPath: string) {
    return path.join(this.root, createHash('sha256').update(path.resolve(projectPath)).digest('hex'))
  }
  private file(projectPath: string, identity: InspirationWorkflowIdentity) {
    return path.join(this.directory(projectPath), createHash('sha256').update(JSON.stringify([identity.conversationId, identity.turnId, identity.generation])).digest('hex') + '.json')
  }
  private async persist(projectPath: string, artifact: MobileWorkflowArtifact) {
    const file = this.file(projectPath, artifact)
    await fs.mkdir(path.dirname(file), { recursive: true })
    const temporary = file + '.' + randomUUID() + '.tmp'
    try { await fs.writeFile(temporary, JSON.stringify(artifact)); await fs.rename(temporary, file) }
    finally { await fs.rm(temporary, { force: true }).catch(() => {}) }
    const files = await fs.readdir(path.dirname(file))
    if (files.length > 100) {
      const entries = await Promise.all(files.filter(name => name.endsWith('.json')).map(async name => {
        const file = path.join(this.directory(projectPath), name)
        return { file, at: (await fs.stat(file)).mtimeMs }
      }))
      for (const entry of entries.filter(entry => entry.file !== file).sort((a, b) => a.at - b.at).slice(0, Math.max(0, entries.length - 100))) await fs.rm(entry.file, { force: true })
    }
  }
  async read(projectPath: string, identity: InspirationWorkflowIdentity) {
    try { return JSON.parse(await fs.readFile(this.file(projectPath, identity), 'utf8')) as MobileWorkflowArtifact }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null; throw error }
  }
  async submit(projectPath: string, identity: InspirationWorkflowIdentity, input: unknown, question: string, features: InspirationFeatures) {
    const workflow = normalizeInspirationSubmission(input, identity.turnId + ':user', question, features)
    if (workflow.knowledgeCandidates.length > 8) throw Error('每轮最多整理 8 条知识')
    const previous = await this.read(projectPath, identity)
    if (previous?.finalized) throw Error('本轮已结束，请重新整理')
    const artifact: MobileWorkflowArtifact = { ...identity, workflow, revision: randomUUID(), finalized: false }
    await this.persist(projectPath, artifact)
    return { registered: true, revision: artifact.revision, knowledge: '等待本轮完成', prompt: workflow.prompt?.state ?? null }
  }
  async finalize(projectPath: string, identity: InspirationWorkflowIdentity, question: string, features: InspirationFeatures, scopedBaseline?:InspirationNote[]) {
    const artifact = await this.read(projectPath, identity)
    if (!artifact || artifact.finalized) return
    const baseline = scopedBaseline??(await this.notes.read(projectPath)).filter(note=>note.scope!=='task'||note.sourceMessageIds?.includes('conversation:'+identity.conversationId))
    for(const candidate of artifact.workflow.knowledgeCandidates)if(candidate.id&&baseline.some(note=>note.id===candidate.id&&(note.scope??'task')!==candidate.scope))throw Error('知识作用范围已变化，请重新整理此候选')
    await this.records.register(projectPath, identity, INSPIRATION_OPEN + JSON.stringify(artifact.workflow) + INSPIRATION_CLOSE, features, question, baseline)
    artifact.finalized = true
    await this.persist(projectPath, artifact)
  }
  async importLegacy(projectPath:string, identity:InspirationWorkflowIdentity, text:string, question:string, features:InspirationFeatures) {
    if(await this.read(projectPath,identity))return
    const parsed=parseInspirationWorkflow(text,features)
    if(!parsed.complete||!parsed.value)return
    const value=parsed.value
    await this.submit(projectPath,identity,{prompt:value.prompt,questions:value.questions,suggestions:value.suggestions,knowledge:value.knowledgeCandidates.map(({sourceMessageIds,...candidate})=>candidate)},question,features)
    // Reading old history never starts an automatic knowledge write.
    await this.finalize(projectPath,identity,question,{...features,autoSaveKnowledge:false})
  }
  async resolveHandoff(projectPath:string,id:string) {
    const directory=this.directory(projectPath)
    for(const name of (await fs.readdir(directory).catch(()=>[])).filter(name=>name.endsWith('.json')).slice(0,100)){
      const value=JSON.parse(await fs.readFile(path.join(directory,name),'utf8')) as MobileWorkflowArtifact
      if(value.finalized&&value.handoff?.id===id)return {id,conversationId:value.conversationId,turnId:value.turnId,generation:value.generation,content:value.handoff.content}
    }
    throw Error('交接来源已过期，请从灵感台重新交接；草稿保留')
  }
  async operate(projectPath: string, identity: InspirationWorkflowIdentity, input: any) {
    const artifact = await this.read(projectPath, identity)
    const key = { conversationId: identity.conversationId, turnId: identity.turnId, generation: identity.generation }
    if (input.operation === 'workflow_read') return artifact ? { ...artifact, knowledge: await this.records.read(projectPath, key) } : null
    if (!artifact?.finalized) throw Error('本轮产物尚未完整保存，请等待回复结束')
    if (input.revision !== artifact.revision) throw Error('此产物已变化，请刷新后重试；编辑内容已保留')
    if (input.operation === 'workflow_commit') return this.records.commit(projectPath, key, input.edits ?? [], input.undo === true)
    if (input.operation === 'workflow_edit') {
      if (!artifact.workflow.prompt) throw Error('本轮没有制作提示词')
      if (input.text === null) delete artifact.promptEdit
      else { if (!input.text?.trim()) throw Error('提示词内容为空'); artifact.promptEdit = input.text }
      delete artifact.handoff
    } else if (input.operation === 'workflow_answer') {
      const answers = input.answers as Record<string, string>
      if (Object.keys(answers).some(id => !artifact.workflow.questions.some(q => q.id === id))) throw Error('回答包含过期问题')
      artifact.answers = answers
    } else if (input.operation === 'workflow_adopt') {
      if (!artifact.workflow.suggestions.some(s => s.id === input.suggestionId)) throw Error('此建议已过期')
      artifact.adopted = [...new Set([...(artifact.adopted ?? []), input.suggestionId])]
    } else if (input.operation === 'workflow_handoff') {
      if (artifact.workflow.prompt?.state !== 'ready' || artifact.workflow.questions.some(q => q.blocking)) throw Error('请先回答关键问题，再生成可执行提示词')
      if (artifact.handoff) return artifact.handoff
      artifact.handoff = { id: randomUUID(), content: artifact.promptEdit ?? artifact.workflow.prompt.text }
    } else throw Error('未知的产物操作')
    if (input.operation !== 'workflow_handoff') artifact.revision = randomUUID()
    await this.persist(projectPath, artifact)
    return input.operation === 'workflow_handoff' ? artifact.handoff : artifact
  }
}
