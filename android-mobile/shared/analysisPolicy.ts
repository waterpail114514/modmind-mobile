import type { InspirationFeatures, InspirationFeature } from '../../src/shared/inspirationFeatures'

export function analysisFeature(action: string, operation: string): InspirationFeature | undefined {
  if (action === 'research') return operation === 'minecraft' ? 'minecraftResearch' : 'webResearch'
  if (action==='mods'&&['search','recommendations','versions','details','mcmod_search','mcmod_files','preview'].includes(operation)||action==='dependencies'&&['search','versions','install_preview'].includes(operation))return 'minecraftResearch'
  if (operation === 'notes') return 'projectKnowledge'
  if (operation === 'image_draft') return 'imageGeneration'
  if (operation.startsWith('mapping_')||operation==='minecraft_version_sources') return 'minecraftResearch'
  if (operation === 'uploaded_log') return 'logAnalysis'
  if (operation === 'compare_jars') return 'comparison'
  if (operation === 'jar_compatibility') return 'compatibility'
  if (['uploaded_jar', 'jar_sources', 'decompile_jar'].includes(operation)) return 'jarAnalysis'
}

export function allowsAnalysis(features: InspirationFeatures | undefined, action: string, operation: string): boolean {
  const required = analysisFeature(action, operation)
  return !features || !required || features[required]
}

export function mobileAnalysisInstruction(features: InspirationFeatures): string {
  return `本轮分析功能：${Object.entries(features).map(([key, enabled]) => `${key}=${enabled}`).join('，')}。
关闭的能力受实际工具权限限制，遵守当前选择。知识只收录用户明确确认的内容，引用本轮用户原文。建议和未回答问题保留为待确认。
${features.autoQuestions ? '按需询问最多三个关键问题。' : '不要主动提问；缺少关键要求时提示词保持 draft。'}
${features.suggestions ? '按需给最多两条可采纳建议。' : '不要主动给方案建议。'}
${features.promptOptimization ? '需要制作时整理独立可用的工作台提示词。' : '不要生成或改写制作提示词。'}
${features.deepAnalysis ? '逐步检索与任务有关的文件。' : '快速分析最多三次文件查找与读取；进一步研究请用户开启深入读项目。'}
${features.design ? '玩法设计包括触发、资源、数值、反馈、联机和验收条件。' : '不要主动扩展玩法设计。'}
${features.feasibility ? '按当前平台和真实工具评估方案。' : '不要主动扩展可行性评估。'}`
}
