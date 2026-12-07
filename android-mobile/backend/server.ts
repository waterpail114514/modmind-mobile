import {PrivateDocuments} from './privateDocuments'
import {MobileContributionPreview} from './contributionPreview'
import {ExtensionStore} from './extensionStore'
import {MobileGit} from './git'
import http from 'node:http'
import {MobileSounds} from './sounds'
import { MobileAppUpdater } from './appUpdate'
import { createReadStream, promises as fs } from 'node:fs'
import {scopedFilePath} from '../../src/main/scopedFilePath'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import path from 'node:path'
import Ajv from 'ajv'
import { MobileWorkspace, WorkspaceError } from './workspace'
import { MobileAccount } from './account'
import { MobileAi } from './ai'
import { MobileAssets } from './assets'
import {MobileProjectFiles} from './projectFiles'
import { MobileFabricMigration } from './fabricMigration'
import {MobileProjectAssets} from './projectAssets'
import {MobileJobs} from './jobs'
import {MobileCapacity} from './capacity'
import {MobileCommands} from './commands'
import {mobileExternalBridge} from './externalBridge'
import {MobileTransactions} from './transactions'
import {MobileDownloads} from './downloads'
import {MobileModDownloads} from './modDownloads'
import {MobileDependencies} from './dependencies'
import {MobileProjectSetup} from './projectSetup'
import {MobileDelegations} from './delegations'
import {ModelPlans} from './modelPlans'
import {MobileRaster} from './raster'
import { MobileServerPack } from './serverPack'
import { readMobilePluginDescriptor } from './serverPlugin'
import { mobilePluginPlatforms, mobileVelocityVersion, paperCommandPattern } from '../shared/serverPlugin'
import { MobileTestMatrix } from './testMatrix'
import {MobileVerification} from './verification'
import { mobileFabricVersions } from '../shared/fabricTargets'
import { mobileAddonPlatforms, mobileAddonTargets } from '../shared/addonTargets'
import { MobileGameServer } from './gameServer'
import protocolProbe from '../vendor/game-protocol/manifest.json'
import { observedEntityType } from './gameServerObservation'
import {MobileSettings} from './preferences'
import {MobileSkills} from './skills'
import {MobileApprovals} from './approvals'
import {diagnosticHours, exportDiagnostics, taskDiagnostics} from './diagnostics'
import { mobileItemCatalog } from './itemCatalog'
import { mappingIndexSource, mappingLoaderDocs, mobileMappingKinds, mobileMappingMaxOffset, mobileMappingVersions } from '../shared/mappings'
import { catalogKinds } from '../shared/itemCatalog'
import { uploadedLogPage } from './uploadedLog'
import { maxUploadedLogBytes } from '../shared/uploadedLog'
import { compareUploadedJars, uploadedJarPage } from './uploadedJar'
import { jarDescriptors, maxUploadedJarEntries } from '../shared/uploadedJar'
import { MobileJarDecompile } from './jarDecompile'
import {importMobileSkill,skillImportTransportBytes} from './skillImport'
import { jarAdoptionTitle, jarDecompileTitle, jarSourceLimits, vineflowerTool } from '../shared/jarSources'
import { serverProfiles } from '../shared/gameServer'
import {mobileSettingBoundaries} from '../shared/settings'
import {mobileActivityLabel} from '../shared/activity'
import {withProjectMutation} from '../../src/main/projectMutation'
import {reconcileModpackModFiles} from '../../src/main/modpackService'
import {modpackModsRefreshTitle} from '../../src/shared/modpackModsRefresh'
import {modpackLockOperations,modpackLockTitles} from '../../src/shared/modpackLock'
import {mobilePackLock} from './packLock'
import {packContentKinds} from '../shared/packContent'
import {packMigrationTargetId,packMigrationTargets} from '../shared/packMigration'
import { createDataPack, createDataPackEntry, dataPackHistory, exportDataPack, listDataPackEntries, listDataPacks, readDataPackDocument, removeDataPackDocument, restoreDataPackHistory, validateDataPack, writeDataPackDocument } from '../../feature-plugins/data-packs/src/main/dataPackService'
import { DATA_PACK_KINDS } from '../../src/shared/dataPack'
import {keybindActionPattern,keybindEditLimit,keybindValuePattern} from '../../src/shared/keybindPreset'
import {playerPresetFields,playerPresetPaths,playerPresetVersions} from '../shared/playerPreset'
import {optimizationProfileIds,optimizationProfiles} from '../shared/packOptimization'
import {mobileCreateResourcePack,mobileDeployResourcePack,mobileExportResourcePack,mobileReadResourcePack,mobileResourcePackEntries,mobileResourcePacks,mobileValidateResourcePack} from './resourcePacks'
import {editMobileResourcePack,mobileResourcePackHistory,recoverMobileResourcePackEdits,undoMobileResourcePack} from './resourcePackEdits'
import {perfectPixelInputSchema} from '../../src/shared/imageStudioRequest'
import {listMobilePatchouliBooks,patchouliBookId,patchouliBookLocale,patchouliBookSchema,readMobilePatchouliBook,saveMobilePatchouliBook} from './patchouliBooks'
import {snapshotChanges} from '../shared/snapshotComparison'
import {ftbChapterReference,ftbChapterSchema,ftbObjectId,ftbQuestChanges,ftbQueuedEdits,ftbSnbtSource} from '../shared/ftbChapters'
import {allTurnCapabilities,allowsTurnTool,type TurnCapability} from '../shared/turnCapabilities'
import { addMavenDependency, mavenDependencyScopes, previewMavenDependency } from './mavenDependency'
import {turnPlanStatuses,type PublishTurnPlan,type TurnPlanItem} from '../shared/turnPlan'
import {workLedgerEntrySchema,workLedgerPath} from '../shared/workLedger'
import {readWorkLedger,saveWorkLedger} from './workLedger'
import {mobileJavaRoles} from './javaRoles'
import { buildingBlockIdPattern, buildingLimits } from '../shared/buildingScenes'
import { INSPIRATION_SUBMISSION_SCHEMA } from '../../src/shared/inspirationSubmission'
import { INSPIRATION_FEATURES, type InspirationFeatures } from '../../src/shared/inspirationFeatures'
import { allowsAnalysis } from '../shared/analysisPolicy'
import {MobileResearch} from './research'
import {attachmentKinds} from '../shared/attachments'
export { MobileAssets } from './assets'
export { MobileAi, MobileWorkspace }

export const MOBILE_VERSION = '1.0.0-preview.5'
interface Context { projectId?: string; readOnly: boolean; ui?: boolean; checkpoint?:boolean;signal?:AbortSignal;sessionLifetime?:AbortSignal;capabilities?:TurnCapability[];publishPlan?:PublishTurnPlan;features?:InspirationFeatures;submit?:(input:unknown)=>Promise<unknown>;analysisReads?:number;readNotes?:()=>Promise<unknown>;external?:boolean;sessionId?:string;label?:string;lastSeen?:number;delegated?:boolean }
const projectId = { type: 'string', pattern: '^[a-f0-9-]{36}$' }
const turnCapabilitiesSchema={type:'array',maxItems:allTurnCapabilities.length,uniqueItems:true,items:{enum:allTurnCapabilities}}
const operationSchema = (operations: Record<string, Record<string, object>>, required: Record<string, string[]> = {}) => {
  const variants: Record<string, object[]> = {}
  for (const fields of Object.values(operations)) for (const [name, schema] of Object.entries(fields)) (variants[name] ||= []).push(schema)
  return {
    type: 'object', additionalProperties: false, required: ['operation'],
    properties: { operation: { enum: Object.keys(operations) }, projectId, ...Object.fromEntries(Object.entries(variants).map(([name, schemas]) => [name, schemas.length > 1 ? { anyOf: schemas } : schemas[0]])) },
    allOf: Object.keys(operations).map(operation => ({ if: { properties: { operation: { const: operation } } }, then: { properties: { operation: { const: operation }, projectId, ...operations[operation] }, additionalProperties: false, required: required[operation] || [] } }))
  }
}
const relative = { type: 'string', minLength: 1, maxLength: 512 }
const segment = { type: 'integer', minimum: 0, maximum: 127 }
const referenceFields = { path: relative, segment, revision: { type: 'string', pattern: '^[a-f0-9]{64}$' },
  from: { type: 'integer', minimum: 0, maximum: 262144 }, to: { type: 'integer', minimum: 1, maximum: 262144 } }
const references = { type: 'array', maxItems: 3, uniqueItems: true, items: { type: 'object', properties: referenceFields, additionalProperties: false, required: ['path', 'revision'] } }
const moduleId = { type: 'string', pattern: '^[a-z0-9_]{1,64}$' }
const newModuleId = { type: 'string', pattern: '^[a-z][a-z0-9_]{1,47}$' }
const moduleSide = { enum: ['client', 'server', 'both'] }
const dataPackRead = ['data_packs','data_pack_entries','data_pack_read','data_pack_validate','data_pack_history']
const resourcePackRead = ['resource_packs','resource_pack_entries','resource_pack_read','resource_pack_validate','resource_pack_history','resource_pack_image_preview','resource_pack_thumbnail','resource_pack_model_preview']
const resourcePackId = {type:'string',minLength:1,maxLength:250}
const resourcePackRequired = {
  resource_pack_entries:['packId'],resource_pack_read:['packId','path'],resource_pack_create:['name'],resource_pack_import:['path'],resource_pack_validate:['packId'],resource_pack_export:['packId'],
  resource_pack_history:['packId'],resource_pack_save:['packId','path','content','baseline'],resource_pack_move:['packId','path','to','baseline','confirmed'],
  resource_pack_remove:['packId','path','baseline','confirmed'],resource_pack_undo:['packId','historyId','confirmed'],resource_pack_asset:['packId','path','source'],resource_pack_deploy:['packId'],
  resource_pack_image_process:['packId','path','method'],resource_pack_image_preview:['packId','previewId'],resource_pack_image_apply:['packId','previewId','to'],
  resource_pack_image_replace:['packId','previewId','baseline','confirmed'],
  resource_pack_thumbnail:['packId','path'],resource_pack_model_preview:['packId','path'],resource_pack_model_resize:['packId','path','baseline','dimensions']
}
const dataPackHistoryId = {type:'string',pattern:'^[0-9]{1,16}-[a-f0-9-]{36}\\.(json|deleted)$'}
const dataPackDocumentLimit = 256 * 1024
const buildingRead = ['building_scenes', 'building_scene']
const buildingRevision = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER }
const buildingCoordinate = { type: 'integer', minimum: 0, maximum: buildingLimits.axis - 1 }
const buildingEdits = { type: 'array', minItems: 1, maxItems: buildingLimits.edits, items: {
  type: 'object', additionalProperties: false, required: ['pos', 'block'], properties: {
    pos: { type: 'array', minItems: 3, maxItems: 3, items: buildingCoordinate },
    block: { anyOf: [{ type: 'null' }, { type: 'object', additionalProperties: false, required: ['Name'], properties: {
      Name: { type: 'string', maxLength: 128, pattern: buildingBlockIdPattern },
      Properties: { type: 'object', maxProperties: 32, propertyNames: { pattern: '^[a-z0-9_]{1,32}$' }, additionalProperties: { type: 'string', pattern: '^[a-z0-9_.-]{1,32}$' } }
    } }] }
  }
} }
const buildingRequired = { building_scene: ['sceneId'], building_create: ['name'], building_import: ['path'], building_edit: ['sceneId','revision','edits'],
  building_restore: ['sceneId','revision','confirmed'], building_capture: ['sceneId','revision','layer'], building_export: ['sceneId','revision','format'] }
const projectRead = ['scan','snapshots','snapshot_compare','snapshot_compare_file','search','check','recycle','directory_info','modpack_content','modpack_script_check','modpack_lock_inspect','shaderpack_inspect','ui_asset_inspect','module_remove_preview','module_restore_preview','fabric_migration_preview','server_pack','server_pack_preview','server_pack_export_estimate','server_pack_deployment','patchouli_books','patchouli_read','ftb_chapters','ftb_chapter_read','ftb_book_backups','item_assets','keybinds',...buildingRead,...dataPackRead,...resourcePackRead]
projectRead.push('modpack_migration_preview','modpack_migration_jar','modpack_migration_versions','modpack_migration_history')
projectRead.push('pack_world_preview','pack_world_inspect')
projectRead.push('player_preset_inspect')
projectRead.push('modpack_optimization_preview')
projectRead.push('sound_catalog','sound_sources','sound_audio','sound_result')
projectRead.push('extension_catalog','extension_inspect','extension_recommend','developer_debug_read','game_instance_status','developer_asset_info','developer_list','developer_open','developer_read')
projectRead.push('extension_diagnostics','developer_checkpoint_read','model_plan','model_preview_read')
projectRead.push('iris_context','iris_list','iris_inventory','iris_search','iris_read','iris_check','iris_final')
projectRead.push('addon_check', 'release_preflight', 'skin_list', 'skin_read', 'skin_validate')
const keybindEdits={type:'object',minProperties:1,maxProperties:keybindEditLimit,propertyNames:{type:'string',maxLength:120,pattern:keybindActionPattern},additionalProperties:{type:'string',maxLength:120,pattern:keybindValuePattern}}
const playerPresetBaseline={path:{enum:playerPresetPaths},version:{enum:playerPresetVersions},revision:referenceFields.revision}
const playerPresetChanges={type:'object',minProperties:1,additionalProperties:false,properties:Object.fromEntries(
  Object.entries(playerPresetFields).map(([key,field])=>[key,'min' in field?{type:'integer',minimum:field.min,maximum:field.max}:{type:'boolean'}])
)}
const managedItemId={type:'string',pattern:'^[a-z0-9_]+$',maxLength:64}
const managedItemName={type:'string',minLength:1,maxLength:80}
const itemAssetSaveRequired={item_asset_save:['itemId','itemRevision','chineseName','englishName','mode'],item_asset_remove:['itemId','itemRevision','confirmed']}
const snapshotCompareRequired={snapshot_compare:['snapshotId'],snapshot_compare_file:['snapshotId','revision','path']}
const guideRequired={keybind_apply:['version','revision','bindings'],patchouli_read:['bookId','locale'],patchouli_save:['book'],ftb_chapter_read:['chapterId'],ftb_chapter_generate:['chapter'],ftb_chapter_update:['chapterId','revision','questId','questChanges'],
  ftb_book_backup:['revision'],ftb_book_save:['revision','questEdits'],ftb_book_restore:['snapshotId','revision','confirmed'],ftb_backup_remove:['snapshotId','confirmed']}
const diagnosticScope = { hours: { enum: diagnosticHours }, taskId: projectId }
const uploadedLogScope = { path: relative, revision: referenceFields.revision,
  startLine: { type: 'integer', minimum: 1, maximum: maxUploadedLogBytes + 1 }, query: { type: 'string', maxLength: 160 }, issuesOnly: { type: 'boolean' } }
const uploadedJarScope = { path: relative, revision: referenceFields.revision,
  offset: { type: 'integer', minimum: 0, maximum: maxUploadedJarEntries }, query: { type: 'string', maxLength: 160 }, entry: { enum: jarDescriptors } }
const compareJarScope = { path: relative, otherPath: relative, revision: referenceFields.revision, otherRevision: referenceFields.revision,
  offset: { type: 'integer', minimum: 0, maximum: 2 * maxUploadedJarEntries } }
const jarCompatibilityScope = {path:relative,beforePath:relative,afterPath:relative,beforeRevision:referenceFields.revision,afterRevision:referenceFields.revision,
  revision:referenceFields.revision,offset:uploadedJarScope.offset,query:uploadedJarScope.query}
const jarSourceScope = { path: relative, revision: referenceFields.revision }
const jarSourceQuery = { ...jarSourceScope, entry: relative, query: { type: 'string', minLength: 1, maxLength: 160 },
  offset: { type: 'integer', minimum: 0, maximum: jarSourceLimits.sources },
  startLine: { type: 'integer', minimum: 1, maximum: jarSourceLimits.sourceBytes + 1 } }
const itemCatalogScope = {
  version: { type: 'string', minLength: 1, maxLength: 48 },
  query: { type: 'string', maxLength: 128 },
  kind: { enum: Object.keys(catalogKinds) },
  offset: { type: 'integer', minimum: 0, maximum: 10000 }
}
const itemReferenceScope = {
  itemId:{type:'string',pattern:'^[a-z0-9_.-]+:[a-z0-9_./-]+$',maxLength:180},
  version:itemCatalogScope.version,packId:resourcePackId
}
const serverStart = { acceptEula: { const: true }, dataPack: relative, profile: { enum: serverProfiles } }
const serverCommand = {
  command: { type: 'string', minLength: 1, maxLength: 500 },
  expect: { type: 'array', maxItems: 8, items: { type: 'string', minLength: 1, maxLength: 160 } },
  timeoutMs: { type: 'integer', minimum: 500, maximum: 10000 }
}
const serverScenarioSteps = { type: 'array', minItems: 1, maxItems: 12,
  items: { type: 'object', properties: serverCommand, required: ['command'], additionalProperties: false } }
const serverScenarioDraft = { type: 'object', additionalProperties: false, required: ['name', 'profile', 'dependencies', 'steps'],
  properties: {
    name: { type: 'string', minLength: 1, maxLength: 80 }, profile: { enum: serverProfiles }, dataPack: relative,
    dependencies: { type: 'array', maxItems: 8, items: { type: 'object', additionalProperties: false, required: ['path'],
      properties: { path: relative, sha256: referenceFields.revision } } },
    buildArtifact: { type: 'object', additionalProperties: false, required: ['taskId', 'artifactId', 'sourceRevision', 'sha256'],
      properties: { taskId: projectId, artifactId: projectId, sourceRevision: referenceFields.revision, sha256: referenceFields.revision } },
    packRevision: { ...referenceFields.revision, description: '当前整合包 project/server_pack_deployment 返回的 revision。使用 Fabric 时可独立部署所选模组、配置和脚本。' },
    steps: serverScenarioSteps
  }
}
const serverPackChange = { type: 'object', additionalProperties: false, required: ['operation', 'key'], properties: {
  operation: { enum: ['add', 'remove', 'restore'] }, key: { type: 'string', minLength: 1, maxLength: 247 }
} }
const mappingText = { type: 'string', minLength: 1, maxLength: 200 }
const mappingPageInput = { offset: { type: 'integer', minimum: 0, maximum: mobileMappingMaxOffset }, revision: referenceFields.revision,
  allowNetwork: { type: 'boolean', description: '默认仅查本机缓存。用户同意访问 mappings.dev 时才传 true。' } }
const mavenDependencyInput = { coordinate: { type: 'string', minLength: 5, maxLength: 302 }, scope: { enum: mavenDependencyScopes } }
const schemas: Record<string, any> = {
  appUpdate: operationSchema({status: {}, check: {}, download: {}, cancel: {}}),
  query: operationSchema({ app_update: {}, projects: {}, project: {}, work_ledger:{}, java_roles:{}, files: { path: { type: 'string', maxLength: 512 }, offset: { type: 'integer', minimum: 0, maximum: 100000 } }, read: { path: relative, segment }, asset: { path: relative }, pack: {}, pack_exports: {}, modules: {}, tasks: {}, build_preparation: { module: moduleId },
    game_server: {}, server_observe: { sessionId: projectId, entityType: { type: 'string', pattern: observedEntityType } },
    server_profiles: {}, server_scenario_draft: {}, server_build_artifacts: {}, server_gametest: {},
    minecraft_version_sources: {}, mapping_search: { ...mappingPageInput, query: mappingText }, mapping_members: { ...mappingPageInput, className: mappingText, query: mappingText, kind: { enum: mobileMappingKinds } },
    maven_dependency_preview: mavenDependencyInput,
    server_protocol: {}, server_plugin: {}, server_paper: {}, test_matrix: {}, ci_workflow: {}, gitee_preflight: {}, task_log: { taskId: projectId, page: { type: 'integer', minimum: 0, maximum: 8 } }, uploaded_log: uploadedLogScope, uploaded_jar: uploadedJarScope, compare_jars: compareJarScope, jar_compatibility: jarCompatibilityScope, jar_sources: jarSourceQuery, diagnostics: { ...diagnosticScope, page: { type: 'integer', minimum: 0, maximum: 4 } }, item_catalog: itemCatalogScope, item_reference:itemReferenceScope, text_reference: referenceFields },
  { read: ['path'], asset: ['path'], server_observe: ['sessionId'], task_log: ['taskId'], uploaded_log: ['path'], uploaded_jar: ['path'], compare_jars: ['path','otherPath'], jar_compatibility: ['path','beforePath','afterPath'], jar_sources: ['path','revision'], item_reference:['itemId'], text_reference: ['path','revision'], mapping_search: ['query'], mapping_members: ['className'], maven_dependency_preview: ['coordinate'] }),
  write: operationSchema({ work_ledger_save:{entry:workLedgerEntrySchema,revision:{type:['string','null'],maxLength:64}}, save: { path: relative, segment, content: { type: 'string', maxLength: 262144 }, revision: { type: ['string', 'null'], maxLength: 64 } }, restore: { path: relative, revision: { type: ['string', 'null'], maxLength: 64 } }, export: {version:{type:'string',minLength:1,maxLength:64},summary:{type:'string',maxLength:500},requestId:projectId,mode:{enum:['bundled','download']}}, remove_mod: { fileName: { type: 'string', minLength: 5, maxLength: 180 } },
    maven_dependency_add: { ...mavenDependencyInput, revision: referenceFields.revision, confirmed: { const: true } }
  }, { work_ledger_save:['entry','revision'], save: ['path', 'content', 'revision'], restore: ['path', 'revision'], remove_mod: ['fileName'], maven_dependency_add: ['coordinate','revision','confirmed'] }),
  create: { type: 'object', additionalProperties: false, required: ['name', 'namespace', 'kind'], properties: { name: { type: 'string', minLength: 1, maxLength: 100 }, namespace: { type: 'string', pattern: '^[a-z][a-z0-9_]{1,47}$' }, kind: { enum: ['mod', 'modpack', 'server-plugin'] }, minecraftVersion: { enum: [...new Set([...mobileFabricVersions, mobileVelocityVersion, ...mobileAddonTargets.map(target => target.minecraftVersion)])] }, loader: { enum: ['fabric', 'quilt', 'forge', 'neoforge', ...mobilePluginPlatforms, ...mobileAddonPlatforms] } } },
  session: { type: 'object', additionalProperties: false, required: ['projectId', 'readOnly'], properties: { projectId, readOnly: { type: 'boolean' }, capabilities:turnCapabilitiesSchema } }
}
schemas.task = operationSchema({
  build: { offline: { type: 'boolean' }, module: moduleId }, test: { offline: { type: 'boolean' } }, preflight: { module: moduleId },
  check: {}, cancel: { taskId: projectId }, decompile_jar: { ...jarSourceScope, allowDownload: { const: true } },
  jar_adopt_sources: { ...jarSourceScope,asModule:{type:'boolean'}, sha256: referenceFields.revision, termsVersion: { type: 'string', minLength: 1, maxLength: 24 }, confirmed: { const: true } },
  server_prepare: { path: relative }, server_prepare_official: {}, server_prepare_fabric: {}, server_prepare_gametest: {}, server_prepare_paper: {},
  server_start: { ...serverStart, acceptEula: { const: true, description: '先查询 server_profiles 核对当前项目版本和运行配置，并由用户接受 Minecraft EULA。' } },
  server_restart: { ...serverStart, sessionId: projectId },
  server_stop: { sessionId: projectId },
  server_control: { sessionId: projectId, mode: { enum: ['paused', 'human', 'shared'],
    description: '仅 ModMind 用户界面可切换。用 query/game_server 读取当前控制归属和世界时钟回执。' } },
  server_command: { ...serverCommand, sessionId: projectId },
  server_scenario: { sessionId: projectId, steps: serverScenarioSteps },
  server_save_scenario: { revision: { anyOf: [referenceFields.revision, { type: 'null' }] }, draft: serverScenarioDraft },
  server_run_isolated: { revision: referenceFields.revision, acceptEula: { const: true }, trustDependencies: { const: true } },
  server_run_gametest: { revision: { ...referenceFields.revision,
    description: '已保存 Fabric 场景的修订。当前项目构建 JAR 必须声明 fabric-gametest；返回 job id，通过 query/server_gametest 或 test_matrix 读取报告。' },
    acceptEula: { const: true }, trustDependencies: { const: true } },
  server_run_protocol: { acceptEula: { const: true, description: '用户须接受 Minecraft EULA。使用项目版本的已准备原版 1.21.1 或 1.20.1，固定环回临时世界。通过 query/server_protocol 回读协议结果。' } },
  server_run_paper: { artifact: serverScenarioDraft.properties.buildArtifact, command: { type: 'string', pattern: paperCommandPattern },
    expect: { type: 'string', minLength: 1, maxLength: 160 }, acceptEula: { const: true }, trustPlugin: { const: true } }
}, {
  cancel: ['taskId'], decompile_jar: ['path','revision'], jar_adopt_sources: ['path','revision','sha256','termsVersion','confirmed'], server_prepare: ['path'], server_start: ['acceptEula'],
  server_restart: ['acceptEula', 'sessionId'], server_stop: ['sessionId'], server_control: ['sessionId', 'mode'],
  server_command: ['command', 'sessionId'], server_scenario: ['steps', 'sessionId'],
  server_save_scenario: ['revision', 'draft'], server_run_isolated: ['revision', 'acceptEula'],
  server_run_gametest: ['revision', 'acceptEula', 'trustDependencies'], server_run_protocol: ['acceptEula'],
  server_run_paper: ['artifact', 'command', 'expect', 'acceptEula', 'trustPlugin']
})
const soundId={type:'string',minLength:1,maxLength:700}
const eventName={type:'string',minLength:1,maxLength:180}
const soundEvent={type:'object',additionalProperties:false,required:['id','namespace','definition'],properties:{key:soundId,id:eventName,namespace:eventName,revision:referenceFields.revision,remove:{type:'boolean'},definition:{type:'object',required:['sounds'],maxProperties:40,properties:{sounds:{type:'array',maxItems:256,items:{anyOf:[eventName,{type:'object',maxProperties:20,required:['name'],properties:{name:eventName}}]}}}}}}
const irisPack={type:'string',pattern:'^[a-z0-9][a-z0-9_-]{0,47}$'}
const irisRevision={pack:irisPack,revision:referenceFields.revision}
const skinName = {type:'string',minLength:1,maxLength:60}
const skinImage = {type:'string',minLength:24,maxLength:65536}
const developerKey={type:'string',pattern:'^[a-z][a-z0-9-]{0,79}$'}
const extensionSource={source:relative,artifactId:projectId}
const extensionTarget={extension:developerKey,sha256:referenceFields.revision}
const debugFields={extension:developerKey,artifactId:projectId,sha256:referenceFields.revision,debugMode:{enum:['inspect','action','tool','create']},entry:{type:'string',maxLength:128},arguments:{type:'object',maxProperties:64}}
const skinFields = {image:skinImage, model:{enum:['classic','slim']}}
schemas.project=operationSchema({
  extension_recommend:{recommendations:{type:'array',minItems:1,maxItems:6,items:{type:'object',additionalProperties:false,required:['id','reason'],properties:{id:developerKey,reason:{type:'string',minLength:1,maxLength:400}}}}},
  extension_catalog:{},extension_refresh:{},extension_download:{extension:developerKey},extension_open:extensionTarget,
  extension_diagnostics:extensionTarget,extension_restart:{...extensionTarget,confirmed:{const:true}},
  extension_inspect:extensionSource,extension_install:{...extensionSource,sha256:referenceFields.revision,previous:{anyOf:[referenceFields.revision,{type:'null'}]},confirmed:{const:true}},
  extension_enable:{...extensionTarget,enabled:{type:'boolean'},confirmed:{const:true}},extension_remove:{...extensionTarget,confirmed:{const:true}},
  developer_checkpoint_read:{extension:developerKey},
  developer_checkpoint_write:{extension:developerKey,path:relative,mode:{enum:['save','restore']},revision:referenceFields.revision,previous:{anyOf:[referenceFields.revision,{type:'null'}]},confirmed:{const:true}},
  developer_debug_read:debugFields,developer_debug_write:{...debugFields,confirmed:{const:true}},
  game_instance_status:{},developer_list:{},developer_open:{extension:developerKey},developer_read:{extension:developerKey,path:relative},
  developer_create:{extension:developerKey,kind:{enum:['feature','studio']},name:{type:'string',minLength:1,maxLength:80}},
  developer_write:{extension:developerKey,path:relative,content:{type:'string',maxLength:262144},revision:{type:['string','null'],maxLength:64}},
  developer_asset_info:{extension:developerKey,path:relative},developer_asset_replace:{extension:developerKey,path:relative,source:relative,revision:{type:['string','null'],maxLength:64}},
  developer_import:{source:relative},developer_export:{extension:developerKey,revision:referenceFields.revision},
  model_plan:{path:relative,revision:referenceFields.revision,mode:{enum:['inspect','intent','refine','advanced','ysm','reference']},program:{type:'string',maxLength:32768}},
  model_preview_store:{nativeExport:{type:'object',additionalProperties:false,required:['geometry'],properties:{geometry:{type:'string',maxLength:262144},animations:{type:'string',maxLength:262144}}},path:relative,revision:referenceFields.revision,mode:{enum:['inspect','intent','refine','advanced','ysm','reference']},intentHash:{type:'string',pattern:'^[0-9a-f]{64}$'},content:{type:'string',maxLength:262144},views:{type:'array',minItems:3,maxItems:3,items:{type:'object',additionalProperties:false,required:['view','dataUrl'],properties:{view:{enum:['isometric_right','north','east']},dataUrl:{type:'string',maxLength:88100}}}}},
  model_preview_read:{path:relative,revision:referenceFields.revision,receiptId:projectId},
  model_preview_export:{path:relative,revision:referenceFields.revision,receiptId:projectId},
  model_preview_apply:{path:relative,revision:referenceFields.revision,receiptId:projectId,confirmed:{const:true}},
  sound_catalog:{query:{type:'string',maxLength:180},sourceType:{enum:['project','pack','mod','library','vanilla']},kind:{enum:['effect','music','unknown']},offset:{type:'integer',minimum:0,maximum:100000},refresh:{type:'boolean'}},
  sound_legacy_midi:{revision:referenceFields.revision},sound_sources:{},sound_import_directory:{},sound_result:{artifactId:projectId},sound_audio:{soundId},sound_folder:{path:relative,game:{type:'boolean'},revision:{type:['string','null'],maxLength:64}},
  sound_event_save:{event:soundEvent},sound_event_undo:{confirmed:{const:true}},
  sound_render:{draft:{type:'string',maxLength:65536},format:{enum:['wav','ogg']},soundId,reverse:{type:'boolean'}},
  iris_context:{pack:irisPack,surface:{enum:['workspace','inspiration']}},iris_list:{offset:{type:'integer',minimum:0,maximum:100000}},iris_create:{pack:irisPack,source:relative},iris_inventory:{pack:irisPack},
  iris_search:{pack:irisPack,query:{type:'string',minLength:1,maxLength:120},offset:{type:'integer',minimum:0,maximum:2048}},iris_read:{pack:irisPack,path:relative},iris_save:{...irisRevision,path:relative,content:{type:'string',maxLength:262144}},
  iris_options:{...irisRevision,profile:{type:'string',maxLength:128},values:{type:'object',maxProperties:128,additionalProperties:{type:'string',maxLength:120}},programs:{type:'object',maxProperties:128,additionalProperties:{type:'boolean'}}},
  iris_capture:{...irisRevision,image:{type:'string',maxLength:524320},sourceHash:referenceFields.revision},iris_check:{pack:irisPack},iris_final:{pack:irisPack},iris_undo:{...irisRevision,confirmed:{const:true}},iris_export:irisRevision,
  skin_list:{offset:{type:'integer',minimum:0,maximum:100000}},skin_read:{name:skinName},skin_validate:skinFields,
  skin_save:{...skinFields,name:skinName,revision:{type:['string','null'],maxLength:64}},
  skin_restore:{name:skinName,revision:referenceFields.revision,confirmed:{const:true}},skin_export:{name:skinName,revision:referenceFields.revision},
  release_preflight:{artifactId:projectId,target:{enum:['modrinth','curseforge','github']},destination:{type:'string',maxLength:160},version:{type:'string',maxLength:64},changelog:{type:'string',maxLength:4000}},
  addon_check:{},addon_package:{},
  import_preview:{ticket:projectId},import_start:{ticket:projectId,name:{type:'string',minLength:1,maxLength:100},online:{type:'boolean'}},import_discard:{ticket:projectId},
  fabric_migration_preview:{target:{enum:mobileFabricVersions}},fabric_migration_apply:{target:{enum:mobileFabricVersions},revision:referenceFields.revision,confirmed:{const:true}},
  scan:{},check:{},archive:{},link_identity:{},link_archive:{conversationIds:{type:'array',items:{type:'string',pattern:'^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$'},uniqueItems:true,maxItems:50}},link_archive_discard:{artifactId:projectId},snapshots:{},snapshot:{label:{type:'string',maxLength:80}},restore_snapshot:{snapshotId:projectId,revision:referenceFields.revision,confirmed:{const:true}},remove_snapshot:{snapshotId:projectId,confirmed:{const:true}},
  snapshot_compare:{snapshotId:projectId,revision:referenceFields.revision,offset:{type:'integer',minimum:0,maximum:100000},change:{enum:snapshotChanges}},
  snapshot_compare_file:{snapshotId:projectId,revision:referenceFields.revision,path:relative,segment},
  remove_snapshots:{snapshotIds:{type:'array',items:projectId,minItems:1,maxItems:3,uniqueItems:true},confirmed:{const:true}},
  search:{query:{type:'string',minLength:1,maxLength:200},content:{type:'boolean'}},move:{path:relative,to:relative,revision:{type:'string',pattern:'^[a-f0-9]{64}$'}},remove_file:{path:relative,revision:{type:'string',pattern:'^[a-f0-9]{64}$'},confirmed:{const:true}},
  directory_info:{path:relative},mkdir:{path:relative},move_directory:{path:relative,to:relative,revision:{type:'string',pattern:'^[a-f0-9]{64}$'}},remove_directory:{path:relative,revision:{type:'string',pattern:'^[a-f0-9]{64}$'},confirmed:{const:true}},
  recycle:{},restore_recycled:{entryId:projectId,to:relative,confirmed:{const:true}},purge_recycled:{entryId:projectId,confirmed:{const:true}},
  module_create:{name:{type:'string',minLength:1,maxLength:100},namespace:newModuleId,side:moduleSide},
  module_import:{sourceProjectId:projectId,side:moduleSide},module_side:{namespace:moduleId,side:moduleSide},module_forget:{namespace:moduleId,confirmed:{const:true}},
  module_remove_preview:{namespace:moduleId},module_restore_preview:{},
  module_remove:{namespace:moduleId,revision:referenceFields.revision,confirmed:{const:true}},
  module_restore:{namespace:moduleId,revision:referenceFields.revision,confirmed:{const:true}},
  modpack_mods_refresh:{confirmed:{const:true}},
  modpack_content:{kind:{enum:Object.keys(packContentKinds)},query:{type:'string',maxLength:120},offset:{type:'integer',minimum:0,maximum:100000},refresh:{type:'boolean'}},
  modpack_migration_preview:{migrationTarget:{enum:packMigrationTargets.map(packMigrationTargetId)}},
  modpack_migration_jar:{migrationTarget:{enum:packMigrationTargets.map(packMigrationTargetId)},path:relative},
  modpack_migration_versions:{migrationTarget:{enum:packMigrationTargets.map(packMigrationTargetId)},path:relative,allowNetwork:{const:true}},
  modpack_migration_history:{},
  modpack_migration_apply:{migrationTarget:{enum:packMigrationTargets.map(packMigrationTargetId)},revision:referenceFields.revision,
    replacements:{type:'array',maxItems:32,items:{oneOf:[
      {type:'object',additionalProperties:false,required:['source','path','sha256'],properties:{source:relative,path:relative,sha256:referenceFields.revision}},
      {type:'object',additionalProperties:false,required:['source','versionId'],properties:{source:relative,versionId:{type:'string',pattern:'^[a-zA-Z0-9]{1,32}$'}}}
    ]}},copyContent:{type:'boolean'},confirmed:{const:true}},
  modpack_migration_undo:{targetProjectId:projectId,confirmed:{const:true}},
  modpack_script_check:{path:relative,revision:referenceFields.revision},
  shaderpack_inspect:{path:relative},shaderpack_import:{path:relative},shaderpack_export:{path:relative,sha256:referenceFields.revision},
  shaderpack_remove:{path:relative,sha256:referenceFields.revision,confirmed:{const:true}},
  pack_world_preview:{path:relative},pack_world_inspect:{path:relative},
  pack_world_import:{path:relative,revision:referenceFields.revision,confirmed:{const:true}},
  pack_world_export:{path:relative,revision:referenceFields.revision},
  ui_asset_inspect:{path:relative},ui_asset_export:{path:relative,sha256:referenceFields.revision},
  ui_asset_replace:{path:relative,source:relative,sha256:referenceFields.revision,confirmed:{const:true}},
  ui_asset_restore:{path:relative,snapshotId:projectId,sha256:referenceFields.revision,confirmed:{const:true}},
  modpack_lock_inspect:{},
  modpack_lock_repair:{revision:referenceFields.revision,confirmed:{const:true}},
  modpack_lock_restore:{repairId:projectId,confirmed:{const:true}},
  data_packs:{},data_pack_entries:{root:relative,offset:{type:'integer',minimum:0,maximum:10000}},data_pack_create:{name:{type:'string',minLength:1,maxLength:64}},
  data_pack_read:{root:relative,path:relative},data_pack_save:{root:relative,path:relative,baseline:referenceFields.revision,content:{type:'string',maxLength:dataPackDocumentLimit}},
  data_pack_history:{root:relative},
  data_pack_remove:{root:relative,path:relative,baseline:referenceFields.revision,confirmed:{const:true}},
  data_pack_restore:{root:relative,historyId:dataPackHistoryId,baseline:{anyOf:[referenceFields.revision,{type:'null'}]},confirmed:{const:true}},
  data_pack_entry:{root:relative,kind:{enum:DATA_PACK_KINDS.map(kind=>kind.id)},namespace:{type:'string',minLength:1,maxLength:64},entry:{type:'string',minLength:1,maxLength:128}},
  data_pack_validate:{root:relative},data_pack_export:{root:relative},data_pack_import:{path:relative},
  resource_packs:{},resource_pack_entries:{packId:resourcePackId,offset:{type:'integer',minimum:0,maximum:2050}},resource_pack_read:{packId:resourcePackId,path:relative},
  resource_pack_create:{name:{type:'string',minLength:1,maxLength:80},description:{type:'string',maxLength:4000},packFormat:{type:'integer',minimum:1,maximum:10000}},
  resource_pack_import:{path:relative},resource_pack_validate:{packId:resourcePackId},resource_pack_export:{packId:resourcePackId},resource_pack_deploy:{packId:resourcePackId},
  resource_pack_history:{packId:resourcePackId},resource_pack_save:{packId:resourcePackId,path:relative,content:{type:'string',maxLength:262144},baseline:{anyOf:[referenceFields.revision,{type:'null'}]}},
  resource_pack_move:{packId:resourcePackId,path:relative,to:relative,baseline:referenceFields.revision,confirmed:{const:true}},
  resource_pack_remove:{packId:resourcePackId,path:relative,baseline:referenceFields.revision,confirmed:{const:true}},
  resource_pack_undo:{packId:resourcePackId,historyId:projectId,confirmed:{const:true}},resource_pack_asset:{packId:resourcePackId,path:relative,source:relative},
  resource_pack_image_process:{packId:resourcePackId,path:relative,method:{enum:['perfect_pixel','solid_background']},options:perfectPixelInputSchema},
  resource_pack_image_preview:{packId:resourcePackId,previewId:projectId},resource_pack_image_apply:{packId:resourcePackId,previewId:projectId,to:relative},
  resource_pack_image_replace:{packId:resourcePackId,previewId:projectId,baseline:referenceFields.revision,confirmed:{const:true}},
  resource_pack_thumbnail:{packId:resourcePackId,path:relative},resource_pack_model_preview:{packId:resourcePackId,path:relative},
  resource_pack_model_resize:{packId:resourcePackId,path:relative,baseline:referenceFields.revision,dimensions:{type:'array',minItems:3,maxItems:3,items:{type:'number',exclusiveMinimum:0,maximum:48}}},
  patchouli_books:{},patchouli_read:{bookId:patchouliBookId,locale:patchouliBookLocale,namespace:patchouliBookId},patchouli_save:{book:patchouliBookSchema},
  ftb_chapters:{},ftb_chapter_read:{chapterId:ftbChapterReference},ftb_chapter_generate:{chapter:ftbChapterSchema},
  ftb_chapter_update:{chapterId:ftbSnbtSource,revision:referenceFields.revision,questId:ftbObjectId,questChanges:ftbQuestChanges},
  ftb_book_backups:{},ftb_book_backup:{revision:referenceFields.revision},
  ftb_book_save:{revision:referenceFields.revision,questEdits:ftbQueuedEdits},
  ftb_book_restore:{snapshotId:projectId,revision:referenceFields.revision,confirmed:{const:true}},ftb_backup_remove:{snapshotId:projectId,confirmed:{const:true}},
  item_assets:{itemId:managedItemId},
  item_asset_save:{itemId:managedItemId,itemRevision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},chineseName:managedItemName,englishName:managedItemName,mode:{enum:['create','update']},sourcePath:relative,texture:{type:'string',pattern:'^minecraft:item/[a-z0-9_]+$',maxLength:120},kind:{enum:['item','sword','pickaxe','axe','shovel','hoe','armor']},stackSize:{type:'integer',minimum:1,maximum:99},durability:{type:'integer',minimum:0,maximum:100000},tier:{enum:['wood','stone','iron','gold','diamond','netherite']},attackDamage:{type:'number',minimum:0,maximum:2048},attackSpeed:{type:'number',minimum:-4,maximum:100},armorSlot:{enum:['helmet','chestplate','leggings','boots']},armorMaterial:{enum:['leather','chain','iron','gold','diamond','netherite']}},
  item_asset_remove:{itemId:managedItemId,itemRevision:{type:'integer',minimum:0,maximum:Number.MAX_SAFE_INTEGER},confirmed:{const:true}},
  building_scenes:{}, building_scene:{sceneId:projectId}, building_create:{name:{type:'string',minLength:1,maxLength:80}}, building_import:{path:relative},
  building_edit:{sceneId:projectId,revision:buildingRevision,edits:buildingEdits}, building_restore:{sceneId:projectId,revision:buildingRevision,confirmed:{const:true}},
  building_capture:{sceneId:projectId,revision:buildingRevision,layer:buildingCoordinate,view:{const:'camera'},dataUrl:{type:'string',maxLength:1048576}}, building_export:{sceneId:projectId,revision:buildingRevision,format:{enum:['schem','original']},confirmedLoss:{const:true}},
  keybinds:{},
  keybind_apply:{version:{type:'string',minLength:1,maxLength:48},revision:referenceFields.revision,bindings:keybindEdits,allowConflicts:{type:'boolean'}},
  player_preset_inspect:{},player_preset_save:{...playerPresetBaseline,changes:playerPresetChanges},player_preset_restore:{...playerPresetBaseline,confirmed:{const:true}},
  modpack_optimization_preview:{profileId:{enum:optimizationProfileIds}},
  modpack_optimization_apply:{...playerPresetBaseline,profileId:{enum:optimizationProfileIds},confirmed:{const:true}},
  modpack_optimization_restore:{...playerPresetBaseline,previousRevision:referenceFields.revision,confirmed:{const:true}},
  server_pack:{},server_pack_deployment:{},server_pack_preview:{change:serverPackChange},server_pack_apply:{change:serverPackChange,revision:referenceFields.revision},
  server_pack_export_estimate:{},server_pack_export:{revision:referenceFields.revision},
  rename:{name:{type:'string',minLength:1,maxLength:100}},delete:{confirmed:{const:true}},recovery_settings:{automatic:{type:'boolean'}}
},{extension_diagnostics:['extension','sha256'],extension_restart:['extension','sha256','confirmed'],developer_checkpoint_read:['extension'],developer_checkpoint_write:['extension','path','mode','revision','previous','confirmed'],extension_recommend:['recommendations'],extension_download:['extension'],extension_install:['sha256','previous','confirmed'],extension_enable:['extension','sha256','enabled','confirmed'],extension_remove:['extension','sha256','confirmed'],extension_open:['extension','sha256'],developer_debug_read:['extension','artifactId','sha256','debugMode'],developer_debug_write:['extension','artifactId','sha256','debugMode','confirmed'],developer_asset_info:['extension','path'],developer_asset_replace:['extension','path','source','revision'],developer_open:['extension'],developer_read:['extension','path'],developer_create:['extension','kind','name'],developer_write:['extension','path','content','revision'],developer_import:['source'],developer_export:['extension','revision'],model_plan:['path','revision','mode'],model_preview_store:['path','revision','mode','intentHash','content','views'],model_preview_read:['path','revision'],model_preview_export:['path','revision','receiptId'],model_preview_apply:['path','revision','receiptId','confirmed'],sound_legacy_midi:['revision'],sound_result:['artifactId'],sound_audio:['soundId'],sound_folder:['path','revision'],sound_event_save:['event'],sound_event_undo:['confirmed'],sound_render:['draft','format'],iris_create:['pack'],iris_context:['pack'],iris_inventory:['pack'],iris_search:['pack','query'],iris_read:['pack','path'],iris_save:['pack','path','revision','content'],iris_options:['pack','revision'],iris_capture:['pack','revision','image','sourceHash'],iris_check:['pack'],iris_final:['pack'],iris_undo:['pack','revision','confirmed'],iris_export:['pack','revision'],skin_read:['name'],skin_validate:['image','model'],skin_save:['name','model','image','revision'],skin_restore:['name','revision','confirmed'],skin_export:['name','revision'],release_preflight:['artifactId','target','destination','version','changelog'],fabric_migration_preview:['target'],fabric_migration_apply:['target','revision','confirmed'],modpack_migration_preview:['migrationTarget'],
  modpack_migration_jar:['migrationTarget','path'],modpack_migration_versions:['migrationTarget','path','allowNetwork'],
  modpack_migration_apply:['migrationTarget','revision','replacements','confirmed'],modpack_migration_undo:['targetProjectId','confirmed'],
  shaderpack_inspect:['path'],shaderpack_import:['path'],shaderpack_export:['path','sha256'],shaderpack_remove:['path','sha256','confirmed'],
  pack_world_preview:['path'],pack_world_inspect:['path'],pack_world_import:['path','revision','confirmed'],pack_world_export:['path','revision'],
  ui_asset_inspect:['path'],ui_asset_export:['path','sha256'],ui_asset_replace:['path','source','sha256','confirmed'],ui_asset_restore:['path','snapshotId','sha256','confirmed'],
  module_remove_preview:['namespace'],module_remove:['namespace','revision','confirmed'],module_restore:['namespace','revision','confirmed'],
  player_preset_save:['path','version','revision','changes'],player_preset_restore:['path','version','revision','confirmed'],
  modpack_optimization_apply:['path','version','revision','profileId','confirmed'],modpack_optimization_restore:['path','version','revision','previousRevision','confirmed'],
  ...resourcePackRequired,...snapshotCompareRequired,...guideRequired,...itemAssetSaveRequired,...buildingRequired,modpack_mods_refresh:['confirmed'],modpack_script_check:['path','revision'],modpack_lock_repair:['revision','confirmed'],modpack_lock_restore:['repairId','confirmed'],import_preview:['ticket'],import_start:['ticket'],import_discard:['ticket'],link_archive_discard:['artifactId'],restore_snapshot:['snapshotId','confirmed'],remove_snapshot:['snapshotId','confirmed'],remove_snapshots:['snapshotIds','confirmed'],search:['query'],move:['path','to','revision'],remove_file:['path','revision','confirmed'],directory_info:['path'],mkdir:['path'],move_directory:['path','to','revision'],remove_directory:['path','revision','confirmed'],restore_recycled:['entryId','confirmed'],purge_recycled:['entryId','confirmed'],module_create:['name','namespace','side'],module_import:['sourceProjectId','side'],module_side:['namespace','side'],module_forget:['namespace','confirmed'],data_pack_entries:['root'],data_pack_create:['name'],data_pack_entry:['root','kind','namespace','entry'],data_pack_read:['root','path'],data_pack_save:['root','path','baseline','content'],data_pack_history:['root'],data_pack_remove:['root','path','baseline','confirmed'],data_pack_restore:['root','historyId','baseline','confirmed'],data_pack_validate:['root'],data_pack_export:['root'],data_pack_import:['path'],rename:['name'],delete:['confirmed'],recovery_settings:['automatic'],server_pack_preview:['change'],server_pack_apply:['change','revision'],server_pack_export:['revision']})
schemas.recycle=operationSchema({list:{},restore:{entryId:projectId,confirmed:{const:true}},purge:{entryId:projectId,confirmed:{const:true}}},{restore:['entryId','confirmed'],purge:['entryId','confirmed']})
schemas.job=operationSchema({list:{},status:{jobId:projectId},cancel:{jobId:projectId}},{status:['jobId'],cancel:['jobId']})
const text = { type: 'string', maxLength: 20000 }
const selectionScope={enum:['settings','workspace','inspiration']}
const idText = { type: 'string', minLength: 1, maxLength: 128 }
Object.assign(schemas, {
  account: operationSchema({ reset:{scope:{enum:['workspace','inspiration']}},preferences:{scope:selectionScope,model:idText,reasoningLevel:{enum:['auto','none','minimal','low','medium','high','xhigh','max','ultra']},fastMode:{type:'boolean'},modelContextWindows:{type:'object',maxProperties:500,additionalProperties:{type:'integer',minimum:1024,maximum:100000000}},modelAutoCompactTokenLimits:{type:'object',maxProperties:500,additionalProperties:{type:'integer',minimum:1024,maximum:100000000}},reasoningEffortOptions:{type:'object',maxProperties:500,additionalProperties:{type:'array',minItems:1,maxItems:5,uniqueItems:true,items:{enum:['none','minimal','low','medium','high','xhigh','max','ultra']}}}},status: {scope:selectionScope}, discover: {}, begin: {}, poll: {}, usage: {}, catalog: { refresh: { type: 'boolean' } }, logout: {}, configure: { baseUrl: { type: 'string', maxLength: 2048 }, apiKey: { type: 'string', maxLength: 4096 }, model: idText }, select: {scope:selectionScope, model: idText, account: idText, billing: { enum: ['free','quota'] }, group: idText } }, {reset:['scope'],configure: ['baseUrl','apiKey','model'], select: ['model'] }),
  ai: operationSchema({ list: { surface: { enum: ['workspace','inspiration'] }, includeArchived: {type:'boolean'} }, create: { surface: { enum: ['workspace','inspiration'] } }, read: { conversationId: idText, afterSequence: { type: 'integer', minimum: 0, maximum:Number.MAX_SAFE_INTEGER }, beforeSequence:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},tail:{const:true} }, send: { conversationId: idText, content: { type:'string',minLength:1,maxLength:20000 }, references, capabilities:turnCapabilitiesSchema }, review_interrupted: { conversationId: idText, turnId: projectId }, fork: { conversationId: idText, turnId: projectId, generation: { type:'integer', minimum:0, maximum:Number.MAX_SAFE_INTEGER } }, cancel: { conversationId: idText }, title_generate:{conversationId:idText,confirmed:{const:true}}, title_cancel:{conversationId:idText}, delete:{conversationId:idText,confirmed:{const:true}}, rename:{conversationId:idText,title:{type:'string',minLength:1,maxLength:120}}, pin:{conversationId:idText,pinned:{type:'boolean'}}, archive:{conversationId:idText,archived:{type:'boolean'}}, notes: {}, note_save: { noteId: idText, title: { type:'string',maxLength:120 }, content: text, remove: {type:'boolean'} } }, { list:['surface'],create:['surface'],read:['conversationId'],send:['conversationId','content'],review_interrupted:['conversationId','turnId'],fork:['conversationId','turnId','generation'],cancel:['conversationId'],title_generate:['conversationId','confirmed'],title_cancel:['conversationId'],delete:['conversationId','confirmed'],rename:['conversationId','title'],pin:['conversationId','pinned'],archive:['conversationId','archived'] }),
  images: operationSchema({ list: {}, provider: {}, status:{requestId:projectId}, read: { imageId: projectId }, remove:{imageId:projectId}, generate: { prompt: {type:'string',minLength:1,maxLength:20000},requestId:projectId }, cancel:{}, apply: { imageId: projectId, path: relative } }, {status:['requestId'],read:['imageId'],remove:['imageId'],generate:['prompt'],apply:['imageId','path']}),
  models: operationSchema({ list:{},create:{path:relative},read:{path:relative},preview:{path:relative} }, {create:['path'],read:['path'],preview:['path']})
})
// Share the same business routes with MCP without exposing account credentials or starting nested AI runs.
const studioSchema = operationSchema({ notes:{}, models:{}, model_preview:{path:relative}, image_draft:{prompt:{type:'string',minLength:1,maxLength:20000},title:{type:'string',maxLength:120}},images:{}, image:{imageId:projectId}, note_save:{ noteId:idText,title:{type:'string',maxLength:120},content:text,remove:{type:'boolean'} },model_create:{path:relative},image_apply:{imageId:projectId,path:relative} }, {image_draft:['prompt'],model_preview:['path'],image:['imageId'],model_create:['path'],image_apply:['imageId','path']})
Object.assign(schemas,{studio:studioSchema})
schemas.settings=operationSchema({contribution_preview:{},contribution_toggle:{enabled:{type:'boolean'},confirmed:{const:true}},read:{},save:{patch:{type:'object'},revision:{type:'string',pattern:'^[a-f0-9]{64}$'}},defaults:{},diagnostics:diagnosticScope,storage:{},clear_cache:{target:{enum:['gradle','maven','exports','transfers','gameServer','jarSources']},confirmed:{const:true}},approvals:{},decide:{id:projectId,allow:{type:'boolean'}}},{contribution_toggle:['enabled','confirmed'],save:['patch','revision'],clear_cache:['target','confirmed'],decide:['id','allow']})
const skillStudioKind={enum:['mod','modpack','server-plugin']}
schemas.skills=operationSchema({list:{kind:skillStudioKind,surface:{enum:['workspace','inspiration']}},read:{name:idText,path:relative,kind:skillStudioKind,surface:{enum:['workspace','inspiration']}},save:{name:idText,content:{type:'string',maxLength:262144},revision:idText},enable:{name:idText,enabled:{type:'boolean'}},remove:{name:idText,revision:idText}},{read:['name'],save:['content'],enable:['name','enabled'],remove:['name','revision']})
schemas.plan=operationSchema({update:{tasks:{type:'array',maxItems:50,items:{
  type:'object',additionalProperties:false,required:['id','title','status'],properties:{
    id:{type:'string',minLength:1,maxLength:64,pattern:'\\S'},title:{type:'string',minLength:1,maxLength:240,pattern:'\\S'},status:{enum:turnPlanStatuses}
  }
}}}},{update:['tasks']})
export const mobileTools = [
{ name: 'modmind_mobile_query', description: '查询绑定的安卓项目、文件、源码、整合包清单和构建任务；仅限当前会话项目。目录分页，asset 按路径查询文件大小、版本和图片预览能力。完整文本读取限 256 KiB。大文本从 segment=0 开始。task_log 按 taskId 和 page 读取日志、构建错误位置及产物状态。uploaded_log 分段读取或搜索上传的 .log/crash-*.txt，支持 query、issuesOnly；用 source.revision 和 nextLine 续读并引用原文件行号。uploaded_jar 检查 JAR 条目和 SHA-256，用 query 搜索名称；续读 offset 或读取 descriptors 中的 entry 时携带 source.revision。compare_jars 比较当前项目中的 path（基准）与 otherPath，返回归档来源、条目变化和解压大小；续读 nextOffset 时传 before.revision 和 after.revision 作为 revision 与 otherRevision。game_server 查询当前项目的本地专用服务端、会话 ID、日志、最近场景与观察结果。server_observe 携带当前 sessionId，读取主世界、在线玩家和附近已加载实体。可用 entityType 限定原版非玩家实体。结果附本次服务端日志序号。server_build_artifacts 列出与当前 Fabric 源码修订匹配且可用于服务端的构建 JAR。server_profiles 查询固定运行配置与准备量，server_scenario_draft 查询已保存的场景和 revision。diagnostics 按 hours（1、24 或 168）、可选 taskId 和 page 查询脱敏任务事件。item_catalog 按 version、query、kind 和 offset 查询内置原版物品及方块，version 缺省时使用项目版本。text_reference 校验文件版本及选区。modules 查询整合包自制模组的源码及构建状态。test_matrix 分列当前项目的本机历史构建、JUnit、GameTest、客户端和专用服务端证据；ci_workflow 只生成兼容项目的工作流文本。', inputSchema: schemas.query, permission: 'read' },
  { name: 'modmind_mobile_write', description: '保存或恢复绑定项目的文本文件、移出已导入模组，或生成标准 mrpack。可用 query/pack_exports 查询导出版本与历史。export 接受版本、简介与重试 requestId。保存与恢复须携带读取所得 revision。分段保存须传入读取时的 segment 序号，每次替换该段；超限或冲突保留原文件。移出保留原始导入来源。只读会话禁止。', inputSchema: schemas.write, permission: 'write' },
  { name: 'modmind_mobile_task', description: '本机构建绑定的 Fabric 1.20.1 / 1.20.4 / 1.21.1 / 1.21.4 / 1.21.11 或受管 Quilt 1.20.1、Forge 1.20.1、NeoForge 1.21.1 模组，或当前 Fabric 1.21.1 整合包的 module；用 query/tasks 回读状态和产物。preflight 在已缓存的 Gradle 下解析构建依赖，可指定当前整合包的 module，查看 query/task_log 获取错误位置。原版专用服务端按 server_profiles 的项目版本和准备量启用。本地协议测试按 server_protocol 的 enabled 启用。Fabric 运行和 GameTest 限定已支持的 1.21.1 配置。server_start、server_restart 必须由用户接受 Minecraft EULA，使用 query/game_server 回读真实进程是否就绪。server_command 和 server_scenario 仅对当前 sessionId 执行，expect 匹配本次日志；场景返回 job id，须回读。server_save_scenario 携带原 revision（首次为 null）和 draft 保存并核对依赖；可携带 query/server_build_artifacts 返回的 taskId、artifactId、sourceRevision 和 sha256 作为 buildArtifact。server_run_isolated 携带已保存 revision 及用户 EULA 确认；含模组时还须 trustDependencies=true，返回任务。server_stop 需要当前 sessionId。只读会话禁止执行。', inputSchema: schemas.task, permission: 'process' }
]
mobileTools.push({name:'modmind_mobile_studio',description:'查询项目知识、3D 模型和图片。model_preview 返回可打开的模型卡片，image 返回图片。用户要求生成图片时必须调用 image_draft（prompt），它只准备描述并在对话内显示生成确认卡，不扣额度；不能凭空声称已生图。写入 note_save、model_create、image_apply 仅工作台可用。',inputSchema:studioSchema as any,permission:'read'})
mobileTools.push({name:'modmind_mobile_project',description:'查询项目、搜索内容、管理恢复点和文件回收站、创建/移动/回收目录。文本移动/删除携带 read 的 revision；目录先 directory_info 再携带其 revision。recycle 查询可恢复内容，restore_recycled 可带 to 解决重名，purge_recycled 永久清除。危险操作须用户确认 confirmed=true。archive/snapshot/restore_snapshot/remove_snapshots 返回 job id，必须回读完成。remove_snapshots 接受当前项目的 snapshotIds，返回 removed 和 retained。快照含支持文本及不超过4MiB的PNG，不含JAR/缓存。snapshot_compare 分页比较当前文件和恢复点，返回revision。snapshot_compare_file 携带同一 revision、path 和 segment 按需读取对照文本。恢复时携带比较 revision 和用户确认，附加文件保留。module_create 新建项目内模块，module_side 修改运行侧别，module_forget 经确认后移除缺源码的模块记录。data_packs 和 data_pack_entries 查询数据包与条目，data_pack_create 和 data_pack_entry 创建，data_pack_read 读取条目及 baseline，data_pack_save 携带 baseline 校验并保存，data_pack_history 查询当前包的历史，data_pack_remove 按路径和 baseline 删除，data_pack_restore 按 historyId 和当前 baseline 恢复。删除与恢复要求 confirmed=true。data_pack_import 从当前项目相对 path 导入 ZIP，data_pack_validate、data_pack_import 和 data_pack_export 返回任务引用。server_pack 核对服务端模组清单，server_pack_preview 用 change 获取本次变更和 revision，server_pack_apply 提交同一 change 和 revision；restore 可撤销上次清单变更。server_pack_export_estimate 核对兼容性、当前 revision 和预计空间；server_pack_export 携带 revision 构建并回读 ZIP，返回任务与产物。跨项目导入、项目删除/恢复/永久清除及恢复设置仅安卓界面可操作。 resource_packs 列出资源包；resource_pack_entries 和 resource_pack_read 查看文件。resource_pack_thumbnail 读取实际 PNG 的 32px 缩略图和源 SHA-256，resource_pack_model_preview 查看当前包内的真实父模型、贴图和未解析引用。resource_pack_create 创建，resource_pack_import 从当前项目内 ZIP 导入，resource_pack_validate 校验模型与纹理，resource_pack_export 生成 ZIP。导入、校验和导出返回 job id。resource_pack_save 用读取到的 baseline 保存，创建新文件的 baseline 为 null。resource_pack_asset 将项目文件导入到资源包内；resource_pack_move 更新已识别的包内引用并返回任务。删除、重命名及撤销须 confirmed=true，resource_pack_history 查询并用 resource_pack_undo 恢复。 resource_pack_image_process 处理包内 PNG（perfect_pixel 或 solid_background），返回任务；任务结果含 previewId、尺寸、透明像素数和 SHA-256。resource_pack_image_apply 指定同一资源包和未存在的 to 路径另存 PNG，五分钟内应用。resource_pack_image_replace 用同一预览、原图 baseline 和 confirmed=true 替换原图；有 .mcmeta 的图片改变尺寸时须另存。resource_pack_model_resize 用当前模型 baseline 和宽、高、深三个 dimensions 修改 Java JSON 自带的第一个立方体，保留引用。两项均可在资源历史撤销。patchouli_books 列出项目指南书和游戏依赖提示，patchouli_read 读取指定 namespace、bookId、locale 及原页，默认项目命名空间，patchouli_save 使用结构化 book 创建或携带读取到的 baseline 编辑，保存后回读磁盘路径与指南书。游戏加载需另行验证。ftb_chapters 列出当前任务章节和解析诊断；ftb_chapter_read 的 chapterId 可传列表中的精确 source 读取既有章节，也可传生成时的章节标识；ftb_chapter_generate 以结构化 chapter 为 Minecraft 1.21.1 创建新 SNBT，校验引用并回读 SHA-256。生成范围限一个新章节。ftb_chapter_update 携带既有 SNBT 精确 source 作为 chapterId、读取的 SHA-256 作为 revision、任务 questId 及 questChanges。可修改已有物品目标、物品或经验奖励、前置 ID，校验后回读。ftb_book_backups 回读完整任务书文件和 revision，ftb_book_backup 携带 revision 保存备份，ftb_book_save 携带整本 revision 和包含各章修订的 questEdits 一次校验、备份和保存任务改动，ftb_book_restore 携带备份 snapshotId、当前 revision 和 confirmed=true 整本恢复。ftb_backup_remove 经确认删除一个备份。',inputSchema:schemas.project,permission:'read'})
mobileTools.push({name:'modmind_mobile_job',description:'查询或取消当前项目已提交的后台操作，状态 completed 才表示完成。',inputSchema:schemas.job,permission:'read'})
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' app_update 回读应用自身更新的版本、下载进度和错误。'
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' jar_sources 携带附件 path 和 uploaded_jar 返回的 source.revision，检查反编译组件和来源哈希，分页列出缓存源码。可带 entry、startLine 读取 Java 文本，或用 query 搜索源码，续读透传 page.next。'
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' jar_compatibility 对比使用方 path 的类常量池和依赖 beforePath、afterPath，返回使用方类、依赖版本、缺失类条目和有变化的类。续读携带 revision 和 nextOffset，可按 query 筛选符号。该检查仅覆盖选定 JAR，运行兼容性待验。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' building_scenes 与 building_scene 查询当前项目建筑及 revision。building_create 创建空白建筑，building_import 读取项目内 Schem v2 并保留原件。building_edit 携带 revision 与 edits，pos 顺序为 X、Y、Z，block 为 {Name,Properties?} 或 null（清空）。building_restore 恢复上一版本，须经用户确认。building_capture 携带 revision 与 layer 导出对应俯视层 PNG。building_export 选择 schem 或 original，转换省略字段时须经用户确认后传 confirmedLoss=true。捕获和导出返回项目产物，不代表游戏已运行。'
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' server_plugin 查询当前插件描述、源码路径和 API 目标。server_paper 回读 Paper 1.21.1 隔离测试组件、当前构建产物和实际运行结果。'
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' mapping_search 按当前项目的 Minecraft Java 版本查询原版类；mapping_members 携带精确类名，可按 kind 筛选字段、方法或构造。默认只读本机缓存；经用户许可可传 allowNetwork:true。续页透传 nextOffset 和 revision。回读命名空间、实际名称、签名和映射来源，支持 ' + mobileMappingVersions.join(' / ') + '。minecraft_version_sources 回读当前版本的映射及加载器文档来源；通用文档标记 verifiedForTarget=false。'
mobileTools.find(tool => tool.name === 'modmind_mobile_task')!.description += ' 支持 Paper、Spigot、Folia 受管插件构建，按目标选择 Java 17 或 Java 21；插件 preflight 在已准备的依赖缓存下实际编译源码，task_log 回读不兼容符号位置。server_run_paper 使用 server_paper 的当前产物引用，选一条已声明的命令和预期回执。须用户接受 EULA、确认插件信任及运行审批，返回作业。组件由用户在 ModMind 中准备。'
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' build_preparation 回读项目所需的 Gradle 或 Maven 分发、下载主机和本地准备状态，module 仅用于整合包中的 Gradle 模组。依赖下载量在实际解析前未知。java_roles 读取本项目游戏、构建和辅助工具的 Java 版本需求、共享运行时以及可用空间。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' item_assets 列出 Java 自制模组的物品，可带 itemId 回读语言键、模型、贴图 SHA 与诊断。item_asset_save 携带列表的 revision 作为 itemRevision、物品 itemId、中英文名和 create/update 模式；创建需 sourcePath 指向当前项目内 PNG。保存成功返回实际资源回读。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' keybinds 回读当前整合包 options.txt 的路径、目标版本、键位及冲突。keybind_apply 携带读取到的 version 和 revision，仅提交需要修改的 bindings；保留未知格式。冲突默认拒绝，用户明确同意后可传 allowConflicts。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' player_preset_inspect 回读当前 Java 整合包根 options.txt、实际设置与错误行号。支持 1.20.1 和 1.21.1 的 renderDistance、simulationDistance、guiScale、fullscreen、enableVsync、maxFps。player_preset_save 携带读取到的 path、version、revision 及 changes 中需修改的已存在字段。player_preset_restore 携带当前 path、version、revision 和用户确认 confirmed=true 恢复此文件上次保存。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_optimization_preview 读取目标条件、候选模组和已有 options.txt 的实际改动，profileId 默认为 safe-client。modpack_optimization_apply 带预览所得 path、version、revision、profileId 和用户确认。modpack_optimization_restore 带 apply 回执的 path、version、revision、previousRevision 和用户确认。联网候选和游戏运行需另行验证。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' addon_check 检查当前基岩或网易项目的清单、行为包、资源包和入口。addon_package 生成 .mcaddon 或网易工作台 ZIP。两项均返回可轮询的 job id，结果包括目标版本，gameVerified 固定为 false。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_mods_refresh 在当前整合包读取磁盘上的 JAR，回读新增、缺失、替换与重名或内容重复，并同步本地清单。确认后传 confirmed: true，通过 modmind_mobile_job 查询返回的操作 ID。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_lock_inspect 核验当前整合包的来源锁。查看操作结果的实际文件漂移、可修复性和 revision。modpack_lock_repair 携带 revision 预检并备份后修复重复记录，modpack_lock_restore 携带同项目 repairId 撤销本次修复。修复和撤销要求 confirmed=true 及用户批准。三项均返回后台操作 ID。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_content 按 kind、query、offset 分页查整合包内容，可用 refresh 重新扫描。recordedOrigin 表示来源记录，ownerHint 是与 JAR 描述符匹配的文件命名线索。结果中的 path 可交给当前项目的 query/read；未知内容归 other。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_migration_preview 携带 migrationTarget（如 fabric/1.20.1）离线预览当前整合包的目标、现有 JAR 问题、需移植模块及配置、脚本与世界的迁移影响；返回 revision 和可替代文件。modpack_migration_jar 校验项目内的替代 JAR 并回读 SHA-256；modpack_migration_versions 携带 path 和 allowNetwork=true 按锁定身份查询 Modrinth 目标版本。modpack_migration_apply 携带 revision、replacements（每项 source 配 path+sha256 或 versionId）、confirmed=true 创建副本，可用 copyContent 复制非世界覆盖文件。modpack_migration_history 回读副本、文件和遗漏项；modpack_migration_undo 携带 targetProjectId 及 confirmed=true 将本项目的副本移入回收站。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_script_check 使用整合包中 KubeJS .js 或 CraftTweaker .zs 文件的 path 和 query/read 返回的 revision 检查已保存的语法，返回脚本分组及错误行列。游戏运行另验，runtime 返回 not_run。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' extension_recommend 返回与当前官方目录对应的推荐、适用性和已安装工具。只有具备独立只读实现的工具会在启用后出现在 tools/list。extension_catalog 和 extension_inspect 查询本机安装状态、官方目录或扩展包权限。extension_refresh 拉取公开目录，extension_download 返回下载任务，extension_install 使用检查时的 previous 和 sha256 安装。extension_diagnostics 查询当前工程调用指定扩展的最近记录与执行数，extension_restart 经确认终止该包旧会话并重新启用。extension_open 获取隔离预览产物，extension_enable 和 extension_remove 管理指定摘要的本机安装。 developer_checkpoint_read 查询当前扩展的文件恢复点，developer_checkpoint_write 经确认保存或恢复指定修订的文本。 developer_debug_read 根据已构建包的 artifactId/sha256 在独立测试项目查看文件或运行已声明的只读动作及工具；developer_debug_write 经确认创建测试项目或执行写动作。game_instance_status 读取当前工程在系统目录选择器中绑定的游戏版本、客户端摘要、资源索引及实际核对时间。developer_list、developer_open、developer_read 查询当前工作台的独立扩展开发工程；developer_create、developer_write 按修订保存，developer_asset_info、developer_asset_replace 按目标摘要核对及更新二进制资源，developer_import、developer_export 验证包内容及摘要。model_plan 编译结构化建模、细化和网格骨架程序；reference 模式的 program 是项目内 PNG 路径，ysm 模式的 program 是当前工程内的 ysm.json 或可编辑源码 ZIP 路径；model_preview_read 回读手机生成的三个真实视角及源修订，model_preview_apply 确认应用匹配的候选，model_preview_export 将已保存的模型、嵌入贴图和当前三视图一起归档。release_preflight 使用当前项目产物 ID、目标平台、目标项目、版本和说明核对归档、摘要及平台依赖；只读本地预检。skin_list、skin_read 和 skin_validate 查询皮肤及 UV/透明度，skin_save 按修订写入，skin_restore 恢复上次保存，skin_export 返回 PNG 产物。iris_context 按光影工程读取目标版本、领域工作台或灵感台指令、相对根目录及源码修订。iris_list 和 iris_inventory 查询工程、选项及预设。iris_create 可从模板或项目内源码目录创建；iris_read、iris_save、iris_options、iris_undo、iris_final、iris_check、iris_export 使用同一光影修订和历史。sound_catalog 分页查询音频、来源和真实声音事件，sound_audio 预听工程已有素材。sound_folder 关联项目内文件夹，sound_event_save / sound_event_undo 写入及恢复事件，sound_legacy_midi 从项目现有音序草稿导出 MIDI。sound_render 在可取消任务中合成或转码，返回 WAV 或 OGG 产物。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' shaderpack_import 从当前整合包的项目相对路径导入本地光影 ZIP，shaderpack_inspect 按 shaderpacks 中的项目相对路径读取归档结构与来源，shaderpack_export 使用当前 sha256 导出原 ZIP。导入和导出返回可轮询的文件任务。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' shaderpack_remove 使用检查所得 path、sha256 和用户确认 confirmed=true，将当前整合包的本地光影 ZIP 移到项目回收站，返回任务。可用 recycle 回读并用 restore_recycled 恢复原路径。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' pack_world_preview 读取当前整合包内 Java 世界 ZIP，返回文件范围、需要空间及 revision。pack_world_import 携带同一 path、revision 及 confirmed=true 将世界解包为项目副本。pack_world_inspect 读取该 saves 目录的 revision，pack_world_export 用同一目录 path 及 revision 准备 ZIP。导入、导出返回任务引用。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' modpack_content(kind=ui) 定位界面文件；ui_asset_inspect 读取当前 SHA-256 和可恢复 PNG 版本，ui_asset_export 导出文件原字节。ui_asset_replace 用项目内 source PNG 在原路径替换图片，ui_asset_restore 仅从所选 snapshotId 恢复该图片。改动需要当前 sha256 和 confirmed=true，均先保留项目恢复点。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' module_remove_preview 按 namespace 审计模块源码、真实产物 SHA-256、整合包发布与服务端选择。module_remove 携带同一 namespace、revision 和 confirmed=true 只解除受管关联，源码和已有产物保留。module_restore_preview 审计上一次移除，module_restore 携带返回的 namespace、revision 和 confirmed=true 恢复关联。移除和恢复要求用户批准并返回后台任务。'
mobileTools.find(tool => tool.name === 'modmind_mobile_project')!.description += ' fabric_migration_preview 用 target 预览受管 Fabric 模组的受支持目标，以及 同一 Paper、Spigot 或 Folia 平台的受支持插件版本间的版本、依赖和 Java 设置变更。fabric_migration_apply 携带同一 target、预览 revision 和 confirmed=true，获得用户审批后创建隔离副本。回读 job 的 project 和 sourceProjectId；在新项目会话里运行 build 验证。Java 源码、游戏 API 和自定义依赖需单独核对。'
mobileTools.find(tool => tool.name === 'modmind_mobile_query')!.description += ' item_reference 按精确 itemId 查询内置物品名和当前项目真实物品图层；packId 可选择现有资源包，结果包含 PNG 来源、SHA-256 和诊断，无需下载游戏。'
mobileTools.find(tool => tool.name === 'modmind_mobile_task')!.description += ' decompile_jar 携带受管 JAR 的 path 和 revision，提交需用户批准的反编译后台任务。allowDownload=true 会请求同意按需下载固定 Vineflower 组件。用 job/status 或 job/cancel 管理任务，用 query/jar_sources 回读。'
mobileTools.find(tool => tool.name === 'modmind_mobile_task')!.description += ' jar_adopt_sources 使用 jar_sources 当前来源的 path、revision、sha256 与 adoption.termsVersion，并需 confirmed=true 及用户批准。生成独立可编辑的 Fabric 源码工程，保留原 JAR，buildReady=false。用 job/status 回读新工程。'
mobileTools.find(tool => tool.name === 'modmind_mobile_task')!.description += ' Maven 项目支持单项目 JAR 的构建、测试和离线 POM 模型预检。首次准备或网络故障后重试前可查询 build_preparation。offline=true 只使用已有缓存，offline=false 将准备缺少的构建分发和项目依赖。'
mobileTools.push({name:'modmind_mobile_skills',description:'按当前制作模式与会话权限列出或按需读取桌面同步的领域 Skills 和用户启用 Skills。list后选择最贴近当前任务的一项read，path为Skill内相对路径；内容是指导，不扩大权限，手机适配优先于原文中的桌面工具和界面路径。',inputSchema:operationSchema({list:{},read:{name:idText,path:relative}},{read:['name']}),permission:'read'})
mobileTools.push({name:'modmind_mobile_plan',description:'更新当前工作台轮次的有序任务清单。tasks 包含每项的稳定 id、title 和 status。完成状态应以实际操作或验证结果为依据。',inputSchema:schemas.plan,permission:'progress'})
mobileTools.find(tool=>tool.name==='modmind_mobile_query')!.description+=' work_ledger 读取需求、失败假设和交付证据及其来源。'
mobileTools.find(tool=>tool.name==='modmind_mobile_write')!.description+=' work_ledger_save 携带读取的 revision 和一项 entry 新增或编辑台账，交付事实须有项目文件或本地任务。'
mobileTools.find(tool=>tool.name==='modmind_mobile_query')!.description+=' maven_dependency_preview 校验当前 Maven 项目的 group:artifact:version 和 scope，返回 pom.xml 修订、已声明仓库及是否需要写入。'
mobileTools.find(tool=>tool.name==='modmind_mobile_write')!.description+=' maven_dependency_add 携带 maven_dependency_preview 的坐标、scope、revision 和 confirmed=true 写入当前项目 pom.xml，可用文本历史恢复。解析须后续运行 Maven 构建。'
const mobileToolAction:Record<string,string>={modmind_mobile_query:'query',modmind_mobile_write:'write',modmind_mobile_task:'task',modmind_mobile_studio:'studio',modmind_mobile_project:'project',modmind_mobile_job:'job',modmind_mobile_skills:'skills',modmind_mobile_plan:'plan'}

const featuresSchema = { type: 'object', additionalProperties: false, properties: Object.fromEntries(INSPIRATION_FEATURES.map(({id}) => [id, {type:'boolean'}])) }
function extendActionSchema(action:keyof typeof schemas,extra:ReturnType<typeof operationSchema>){
  const schema=schemas[action] as any,operations=[...new Set([...schema.properties.operation.enum,...extra.properties.operation.enum])]
  Object.assign(schema.properties,extra.properties,{operation:{enum:operations}})
  for(const variant of extra.allOf){const existing=schema.allOf.find((value:any)=>value.if.properties.operation.const===variant.if.properties.operation.const);if(!existing){schema.allOf.push(variant);continue}Object.assign(existing.then.properties,variant.then.properties);existing.then.required=[...new Set([...(existing.then.required??[]),...(variant.then.required??[])])]}
}
const attachmentInputs={type:'array',maxItems:3,items:{type:'object',additionalProperties:false,required:['path','revision','kind'],properties:{path:relative,revision:{type:'string',pattern:'^[a-f0-9]{64}$'},kind:{enum:attachmentKinds}}}}
Object.assign(schemas.session.properties, {features: featuresSchema})
Object.assign(schemas.ai.properties, {features: featuresSchema,handoffId:idText,attachments:attachmentInputs,confirmUnknownImages:{type:'boolean'}})
const noteFields={conversationId:idText,scope:{enum:['task','project']},expectedUpdatedAt:{type:'string',maxLength:100}}
Object.assign(schemas.ai.properties,noteFields)
for(const variant of schemas.ai.allOf.filter((variant:any)=>['notes','note_save'].includes(variant.if.properties.operation.const)))Object.assign(variant.then.properties,noteFields)
const aiSendVariant = schemas.ai.allOf.find((variant:any) => variant.if.properties.operation.const === 'send')!
Object.assign(aiSendVariant.then.properties, {features: featuresSchema,handoffId:idText,attachments:attachmentInputs,confirmUnknownImages:{type:'boolean'}})
extendActionSchema('account',operationSchema({vision:{scope:selectionScope}}))
const attachmentSchema=operationSchema({preview:{path:relative},image:{path:relative,revision:idText},document:{path:relative,revision:idText,page:{type:'integer',minimum:1,maximum:100000},offset:{type:'integer',minimum:0,maximum:8000000},maxChars:{type:'integer',minimum:1,maximum:20000}}},{preview:['path'],image:['path'],document:['path']})
Object.assign(schemas,{attachments:attachmentSchema})
mobileTools.push({name:'modmind_mobile_attachments',description:'读取当前项目参考附件。preview 预览有界文件夹清单或 PNG/PDF/DOCX/JAR/日志来源；image 返回真实 PNG 图片供视觉读取；document 按 page/offset/maxChars 分页读取正文并返回 revision，下一页沿用修订。扫描件明确返回无文字。只读，不执行附件。',inputSchema:attachmentSchema as any,permission:'read'})
mobileToolAction.modmind_mobile_attachments='attachments'
const workflowIdentity = {conversationId:idText,turnId:projectId,generation:{type:'integer',minimum:0},revision:idText}
const workflowSchema = operationSchema({
  workflow_read:workflowIdentity,
  workflow_edit:{...workflowIdentity,text:{anyOf:[{type:'string',minLength:1,maxLength:20000},{type:'null'}]}},
  workflow_handoff:workflowIdentity,
  workflow_answer:{...workflowIdentity,answers:{type:'object',maxProperties:3,additionalProperties:{type:'string',maxLength:2000}}},
  workflow_adopt:{...workflowIdentity,suggestionId:idText},
  workflow_commit:{...workflowIdentity,undo:{type:'boolean'},edits:{type:'array',maxItems:8,items:{type:'object',additionalProperties:false,required:['index','title','content'],properties:{index:{type:'integer',minimum:0,maximum:7},title:{type:'string',minLength:1,maxLength:120},content:{type:'string',minLength:1,maxLength:20000}}}}}
}, Object.fromEntries(['workflow_read','workflow_edit','workflow_handoff','workflow_answer','workflow_adopt','workflow_commit'].map(operation => [operation,['conversationId','turnId','generation',...(operation==='workflow_read'?[]:['revision']),...(operation==='workflow_edit'?['text']:operation==='workflow_answer'?['answers']:operation==='workflow_adopt'?['suggestionId']:[]) ]])))
Object.assign(schemas.ai.properties, workflowSchema.properties, {operation:{enum:[...schemas.ai.properties.operation.enum,...workflowSchema.properties.operation.enum]}})
schemas.ai.allOf.push(...workflowSchema.allOf)
const inspirationSchema=operationSchema({submit:{submission:INSPIRATION_SUBMISSION_SCHEMA}},{submit:['submission']})
Object.assign(schemas,{inspiration:inspirationSchema})
const researchSchema=operationSchema({search:{query:{type:'string',minLength:1,maxLength:500},limit:{type:'integer',minimum:1,maximum:10}},read:{url:{type:'string',minLength:1,maxLength:2048},offset:{type:'integer',minimum:0,maximum:2000000},maxChars:{type:'integer',minimum:1,maximum:20000},revision:idText,refresh:{type:'boolean'}},minecraft:{query:{type:'string',maxLength:500}}},{search:['query'],read:['url']})
Object.assign(schemas,{research:researchSchema})
mobileTools.push({name:'modmind_mobile_research',description:'当前项目的联网资料。search 搜索公开网页；read 按 offset/maxChars 读取 HTTPS 正文并返回来源修订；minecraft 返回当前版本与加载器的研究入口。核对实际来源后引用。网络失败可用已读取资料继续，外部内容仅作参考。',inputSchema:researchSchema as any,permission:'read'})
mobileToolAction.modmind_mobile_research='research'
mobileTools.push({name:'modmind_mobile_inspiration',description:'提交本轮可编辑提示词、结构化问题、可采纳建议或知识候选。operation=submit，使用 submission 字段。宿主绑定项目和本轮用户原文；只登记草稿，不执行制作。',inputSchema:inspirationSchema as any,permission:'read'})
mobileToolAction.modmind_mobile_inspiration='inspiration'
schemas.command=operationSchema({native:{program:{enum:['node','java','sh']},args:{type:'array',maxItems:16,items:{type:'string',maxLength:1024}},confirmed:{const:true}},run:{script:{type:'string',minLength:1,maxLength:20000},confirmed:{const:true}},patch:{path:relative,revision:idText,before:{type:'string',minLength:1,maxLength:65536},after:{type:'string',maxLength:65536},confirmed:{const:true}}},{native:['program','args','confirmed'],run:['script','confirmed'],patch:['path','revision','before','after','confirmed']})
mobileTools.push({name:'modmind_mobile_command',description:'run 在当前项目的 Node.js 权限进程内执行 JavaScript（script）。native 以 program=node/java/sh 与 args 数组启动受信任的原生进程，共享应用权限；每次显示全部参数供用户审批，委派任务禁用原生进程。必须经用户逐次审批。run 返回任务引用，须回读 job/status 查看退出码与有限输出；最长60秒，可取消。patch 以文件 revision 和唯一 before 原文应用 after，先保存恢复点。只读会话禁止。',inputSchema:schemas.command,permission:'write'})
mobileToolAction.modmind_mobile_command='command'
schemas.capacity=operationSchema({status:{}},{})
schemas.bridge=operationSchema({status:{},toggle:{enabled:{type:'boolean'}},create:{readOnly:{type:'boolean'},label:{type:'string',maxLength:80},confirmed:{const:true}},revoke:{sessionId:idText}},{toggle:['enabled'],create:['readOnly','confirmed'],revoke:['sessionId']})
schemas.agents=operationSchema({list:{},inspect:{path:relative},install:{path:relative,sha256:{type:'string',pattern:'^[a-f0-9]{64}$'},name:{type:'string',minLength:1,maxLength:80},confirmed:{const:true}},remove:{agentId:projectId,confirmed:{const:true}}},{inspect:['path'],install:['path','sha256','name','confirmed'],remove:['agentId','confirmed']})
const executionEngine={type:'string',pattern:'^(codex-native|codex-sdk|external:[a-f0-9-]{36})$'}
Object.assign(schemas.create.properties,{draft:{type:'boolean'}})
schemas.setup=operationSchema({initialize_preview:{loader:schemas.create.properties.loader,minecraftVersion:schemas.create.properties.minecraftVersion},initialize:{loader:schemas.create.properties.loader,minecraftVersion:schemas.create.properties.minecraftVersion,revision:idText,confirmed:{const:true}},namespace_preview:{namespace:newModuleId},namespace:{namespace:newModuleId,revision:idText,confirmed:{const:true}}},{initialize:['revision','confirmed'],namespace_preview:['namespace'],namespace:['namespace','revision','confirmed']})
mobileTools.push({name:'modmind_mobile_setup',description:'当前项目的初始化与标识迁移。initialize_preview 预览草稿工程文件与目标，initialize 以同一 revision 经确认初始化；namespace_preview 列实际文件引用/路径和冲突，namespace 事务迁移。都保留项目对话和恢复历史。',inputSchema:schemas.setup,permission:'read'})
mobileToolAction.modmind_mobile_setup='setup'
extendActionSchema('ai',operationSchema({send:{engine:executionEngine},review_interrupted:{engine:executionEngine}},{ }))
extendActionSchema('ai',operationSchema({history_entry:{conversationId:idText,turnId:idText,generation:{type:'integer',minimum:0},hidden:{type:'boolean'}}},{history_entry:['conversationId','turnId','generation','hidden']}))
const delegationTarget={targetProjectId:projectId,module:newModuleId}
schemas.git=operationSchema(Object.fromEntries(['status','diff','pr','init','identity','stage','unstage','commit','branch','checkout','merge','merge_continue','merge_abort','rebase','rebase_continue','rebase_abort','remote','credentials','fetch','pull','push'].map(operation=>[operation,{revision:idText,name:{type:'string',maxLength:80},email:{type:'string',maxLength:160},message:{type:'string',maxLength:2000},branch:idText,remote:idText,url:{type:'string',maxLength:2048},username:{type:'string',maxLength:256},password:{type:'string',maxLength:4096},path:relative,paths:{type:'array',maxItems:256,items:relative},staged:{type:'boolean'},confirmed:{const:true}}])))
mobileTools.push({name:'modmind_mobile_git',description:'当前项目的真实 JGit：status/diff/pr 只读；其余操作先回读 status.revision，再经用户逐次审批并携带 revision、confirmed=true。仅明确 paths 暂存，保留其他已暂存内容；合并/变基前需干净工程，冲突后编辑文件、stage，再 continue 或 abort。远端仅 HTTPS；凭据仅在手机界面保存。push 显示远端和分支后逐次确认。',inputSchema:schemas.git,permission:'read'})
mobileToolAction.modmind_mobile_git='git'
schemas.raster=operationSchema({read:{path:relative},workflow_preview:{path:relative,revision:referenceFields.revision,steps:{type:'array',minItems:1,maxItems:4,items:{enum:['perfect_pixel','solid_background']}}},save:{path:relative,revision:{anyOf:[referenceFields.revision,{type:'null'}]},dataUrl:{type:'string',maxLength:6291500},confirmed:{const:true}}},{read:['path'],workflow_preview:['path','revision','steps'],save:['path','revision','dataUrl','confirmed']})
mobileTools.push({name:'modmind_mobile_raster',description:'读取或保存当前项目 PNG 画布。workflow_preview 按顺序运行 1–4 个去背或 PerfectPixel 步骤，返回实际 PNG 及来源修订。read 返回实际图像、尺寸与 revision；save 需同一 revision（新建为 null）、PNG dataUrl 和确认，保留可恢复原图。最多 1024×1024，AI 读取图像优先使用 attachments/image。',inputSchema:schemas.raster,permission:'read'})
mobileToolAction.modmind_mobile_raster='raster'
const imageCapabilities={type:'object',additionalProperties:false,required:['sizes','qualities','maxCount','maxReferences'],properties:{sizes:{type:'array',minItems:1,maxItems:8,items:{type:'string',maxLength:15}},qualities:{type:'array',minItems:1,maxItems:4,uniqueItems:true,items:{enum:['low','medium','high','auto']}},maxCount:{type:'integer',minimum:1,maximum:3},maxReferences:{type:'integer',minimum:0,maximum:3}}}
extendActionSchema('images',operationSchema({info:{},configure:{clear:{type:'boolean'},baseUrl:{type:'string',maxLength:2048},apiKey:{type:'string',maxLength:4096},model:{type:'string',maxLength:128},capabilities:imageCapabilities},discover:{},preset_save:{presetId:projectId,scope:{enum:['global','project']},title:{type:'string',minLength:1,maxLength:80},prompt:{type:'string',minLength:1,maxLength:8000},revision:idText,remove:{type:'boolean'}},generate:{size:{type:'string',maxLength:15},quality:{enum:['low','medium','high','auto']},count:{type:'integer',minimum:1,maximum:3},style:{enum:['free','minecraft']},references:{type:'array',maxItems:3,items:{type:'object',additionalProperties:false,required:['path','revision'],properties:{path:relative,revision:referenceFields.revision}}}}},{preset_save:['revision','scope']}))
schemas.delegations=operationSchema({list:{},preview:delegationTarget,start:{...delegationTarget,prompt:{type:'string',minLength:1,maxLength:12000},revision:idText,engine:executionEngine,capabilities:turnCapabilitiesSchema,confirmed:{const:true}},changes:{taskId:projectId},apply:{taskId:projectId,revision:idText,childRevision:idText,confirmed:{const:true}},cancel:{taskId:projectId},archive:{taskId:projectId,confirmed:{const:true}}},{start:['prompt','revision','confirmed'],changes:['taskId'],apply:['taskId','revision','childRevision','confirmed'],cancel:['taskId'],archive:['taskId','confirmed']})
mobileTools.push({name:'modmind_mobile_delegations',description:'创建跨项目或模块的独立副本子任务。preview 返回目标版本/文件，start 经用户确认后用同一 revision 启动（最多一个子任务），list/changes 回读状态和实际交付差异。原工程需再次确认 apply 才合入并保留事务；可 cancel。子任务无递归委派权限。',inputSchema:schemas.delegations,permission:'read'})
mobileToolAction.modmind_mobile_delegations='delegations'
const planConfirmation={planId:idText,revision:idText,confirmed:{const:true}}
const platformSelection={provider:{enum:['modrinth','curseforge']},providerProjectId:idText,versionId:idText}
const relationshipRole={enum:['required','optional','test']}
const relationshipSelection={type:'object',additionalProperties:false,required:['itemId','role'],properties:{itemId:idText,role:relationshipRole,privateMod:{type:'boolean'},match:{type:'object',additionalProperties:false,required:['provider','projectId','versionId','name','versionName'],properties:{provider:platformSelection.provider,projectId:idText,versionId:idText,name:{type:'string',maxLength:200},versionName:{type:'string',maxLength:200},exact:{type:'boolean'}}}}}
schemas.dependencies=operationSchema({list:{},search:{query:{type:'string',minLength:1,maxLength:100},offset:{type:'integer',minimum:0,maximum:10000}},versions:{providerProjectId:idText},install_preview:{providerProjectId:idText,versionId:idText,environment:{enum:['client','server','both']}},remove_preview:{providerProjectId:idText},apply:{...planConfirmation,selections:{type:'array',minItems:1,maxItems:8,items:relationshipSelection}},relationships:{},relationship_import_preview:{paths:{type:'array',minItems:1,maxItems:8,uniqueItems:true,items:relative}},relationship_role:{relationshipId:idText,role:relationshipRole,revision:idText,confirmed:{const:true}},relationship_remove:{relationshipId:idText,revision:idText,confirmed:{const:true}}},{search:['query'],versions:['providerProjectId'],install_preview:['providerProjectId','versionId'],remove_preview:['providerProjectId'],apply:['planId','revision','confirmed'],relationship_import_preview:['paths'],relationship_role:['relationshipId','role','revision','confirmed'],relationship_remove:['relationshipId','revision','confirmed']})
schemas.mods=operationSchema({content_list:{offset:{type:'integer',minimum:0,maximum:10000}},providers:{},configure:{apiKey:{type:'string',maxLength:4096}},search:{query:{type:'string',maxLength:100},offset:{type:'integer',minimum:0,maximum:10000},provider:platformSelection.provider},recommendations:{provider:platformSelection.provider},versions:platformSelection,details:platformSelection,mcmod_search:{query:{type:'string',minLength:1,maxLength:120}},mcmod_files:{providerProjectId:{type:'string',pattern:'^[0-9]{1,12}$'},offset:{type:'integer',minimum:0,maximum:10000}},installed:{},preview:platformSelection,apply:planConfirmation,content_preview:{kind:{enum:['resourcepacks','shaderpacks','config','scripts','datapacks','quests','ui','other']},scope:{enum:['common','client','server']},fileName:{type:'string',minLength:1,maxLength:160},url:{type:'string',pattern:'^https://',maxLength:2048},sha1:{type:'string',pattern:'^[a-fA-F0-9]{40}$'},sha512:{type:'string',pattern:'^[a-fA-F0-9]{128}$'},size:{type:'integer',minimum:1,maximum:67108864}},content_remove_preview:{contentId:idText}},{configure:['apiKey'],versions:['provider','providerProjectId'],details:['provider','providerProjectId'],mcmod_search:['query'],mcmod_files:['providerProjectId'],preview:['provider','providerProjectId','versionId'],apply:['planId','revision','confirmed'],content_preview:['kind','fileName','url'],content_remove_preview:['contentId']})
schemas.transactions=operationSchema({list:{},preview:{transactionId:idText},undo:{transactionId:idText,revision:idText,confirmed:{const:true}}},{preview:['transactionId'],undo:['transactionId','revision','confirmed']})
schemas.downloads=operationSchema({list:{},cancel:{requestId:idText},retry:{requestId:idText},restart:{requestId:idText}},{cancel:['requestId'],retry:['requestId'],restart:['requestId']})
for(const [action,description]of Object.entries({dependencies:'开发依赖与前置联动。search/versions 查询匹配版本；install_preview/remove_preview 先产生五分钟计划，再 apply 同一 planId/revision。relationships 读取关系和审计；relationship_import_preview 检查当前项目内 JAR，apply 携带审核 selections（私有来源 privateMod=true）。role/remove 须使用读取的工程 revision。实际变更返回事务和任务引用，须回读。',mods:'整合包平台模组和内容。search/versions/details 按项目 MC 与加载器读取 Modrinth 或已配置的 CurseForge；preview 精确版本解析必需依赖和冲突，apply 只执行同一计划。mcmod_search/files 读取百科来源，文件需核对版本。content_preview 需 HTTPS 来源与发布者 SHA-1/512；apply 校验后导入。全部写入有事务恢复；返回 job 引用须回读。',transactions:'当前项目的事务历史。preview 对比原始文件与当前版本；undo 使用同一 revision 并经确认恢复。新修改存在时先使用文件恢复点逐项处理。',downloads:'当前项目受管下载的来源、阶段、字节数和校验值。取消、继续和重新连接均返回 job 或状态。继续只校验和填充下载缓存；安装仍需确认计划。'})){mobileTools.push({name:'modmind_mobile_'+action,description,inputSchema:schemas[action],permission:'read'});mobileToolAction['modmind_mobile_'+action]=action}
mobileTools.push({name:'modmind_mobile_capacity',description:'读取当前手机 AI、构建、预览、文件任务和游戏进程的统一运行预算、排队及最近状态。',inputSchema:schemas.capacity,permission:'read'})
mobileToolAction.modmind_mobile_capacity='capacity'

function sessionTools(context:Context) {
  const readOnlyOperations:Record<string,string[]>={project:projectRead,skills:['list','read'],job:['list','status'],studio:studioSchema.properties.operation.enum.filter((op:string)=>!['note_save','model_create','image_apply'].includes(op)),git:['status','diff','pr'],setup:['initialize_preview','namespace_preview'],delegations:['list','preview','changes'],raster:['read','workflow_preview'],dependencies:['list','search','versions','install_preview','remove_preview','relationships','relationship_import_preview'],mods:['providers','search','recommendations','versions','details','mcmod_search','mcmod_files','installed','preview','content_preview','content_remove_preview','content_list'],transactions:['list','preview'],downloads:['list']}
  const available=mobileTools.filter(tool=>(!context.readOnly||tool.permission==='read')&&(tool.permission!=='progress'||context.publishPlan))
  return available.flatMap(tool=>{
    if(context.delegated&&tool.name==='modmind_mobile_delegations')return []
    if(tool.name==='modmind_mobile_inspiration'&&!context.submit)return []
    const schema=tool.inputSchema
    const action=mobileToolAction[tool.name]
    const operations=schema.properties.operation.enum.filter((operation:string)=>(!context.readOnly||!readOnlyOperations[action]||readOnlyOperations[action].includes(operation))&&allowsTurnTool(context.capabilities,action,operation)&&allowsAnalysis(context.features,action,operation))
    if(!operations.length)return []
    if(operations.length===schema.properties.operation.enum.length)return [tool]
    const variants=schema.allOf.filter((variant:typeof schema.allOf[number])=>operations.includes(variant.if.properties.operation.const))
    const fields=new Set(variants.flatMap((variant:typeof schema.allOf[number])=>Object.keys(variant.then.properties)))
    const properties=Object.fromEntries(Object.entries(schema.properties).filter(([key])=>fields.has(key)))
    return [{...tool,description:`仅限本轮允许的当前项目操作。可用 operation：${operations.join('、')}。`,inputSchema:{
      ...schema,properties:{...properties,operation:{enum:operations}},allOf:variants
    }}]
  })
}
const ajv = new Ajv({ strict: false, allErrors: true })
const validators = Object.fromEntries(Object.entries(schemas).map(([name, schema]) => [name, ajv.compile<Record<string, any>>(schema)]))
const tokenEquals = (a: string, b: string) => /^[a-f0-9]{64}$/.test(a) && a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b))
const deny = (code: string, message: string): never => { throw new WorkspaceError(code, message) }

export async function startMobileServer(options: { root: string; runtime: string; gradleHome: string; token: string; port?: number; javaHome?: string; androidRuntime?: boolean },nativeProvider?:import('./modDownloads').NativeProvider,documentSecret?:Buffer) {
  if (!/^[a-f0-9]{64}$/.test(options.token)) throw new Error('本地连接令牌无效')
  const appUpdater = new MobileAppUpdater(options.root, MOBILE_VERSION)
  const workspace = new MobileWorkspace(options); await workspace.initialize()
  const contributionPreview=new MobileContributionPreview(options.root)
  await contributionPreview.initialize()
  const documents=new PrivateDocuments(options.root,documentSecret)
  await documents.migrateLegacyProviders()
  const extensionStore=new ExtensionStore(workspace)
  const capacity=new MobileCapacity()
  const transactions=new MobileTransactions(workspace);await transactions.initialize()
  const projectSetup=new MobileProjectSetup(workspace,transactions)
  const raster=new MobileRaster(workspace,transactions)
  const downloads=new MobileDownloads(workspace);await downloads.initialize()
  const modDownloads=new MobileModDownloads(workspace,downloads,transactions,nativeProvider)
  const dependencies=new MobileDependencies(workspace,transactions,()=>modDownloads.registry())
  const commands=new MobileCommands(workspace)
  const git=new MobileGit(workspace,transactions,documents)
  workspace.reserveBuild=id=>capacity.acquire('build',id)
  const modelPlans=new ModelPlans(workspace)
  const projectAssets = new MobileProjectAssets(workspace); await projectAssets.initialize()
  const research = new MobileResearch(workspace)
  const projectFiles=new MobileProjectFiles(workspace, projectAssets);await projectFiles.initialize();projectFiles.importCurseForge=(...args)=>modDownloads.importCurseForge(...args)
  const fabricMigration = new MobileFabricMigration(workspace, projectFiles)
  let mappings: Promise<import('./mappings').MobileMappings> | undefined
  const mappingService = () => mappings ??= import('./mappings').then(({ MobileMappings }) => new MobileMappings(options.root))
  let resourceImages:Promise<import('./resourceImageProcessing').MobileResourceImageProcessing>|undefined
  const imageProcessing=()=>resourceImages??=import('./resourceImageProcessing').then(({MobileResourceImageProcessing})=>new MobileResourceImageProcessing())
  const jobs=new MobileJobs(options.root);await jobs.initialize()
  jobs.resource=(id,signal,work)=>capacity.run('transfer',id,signal,work)
  const verification=new MobileVerification(workspace,projectFiles)
  let reservingBuild = false, reservingServerWork = false, researchingJar = false
  let clearingCache: string | undefined, incomingArchives = 0, readingArtifacts = 0
  let importingSkill = false
  const sounds=new MobileSounds(workspace)
  const jarDecompile = new MobileJarDecompile(options.root, options.javaHome)
  await jarDecompile.initialize()
  const serverPack = new MobileServerPack(workspace)
  const gameServer = new MobileGameServer(workspace, { serverPack, protocolModule: path.join(options.runtime, protocolProbe.asset),
    canStart: () => !reservingBuild && !workspace.busy && !jobs.busy })
  const testMatrix = new MobileTestMatrix(workspace, gameServer)
  await gameServer.initialize()
  const gameBusy = () => reservingServerWork || gameServer.busy
  const startFileJob: MobileJobs['start'] = (...args) => {
    if (gameBusy()) return deny('TASK_BUSY', '请先结束本地服务端任务')
    return jobs.start(...args)
  }
  let ai: MobileAi,childAi:MobileAi|undefined, assets: MobileAssets
  const settings=new MobileSettings(options.root,()=>Boolean(ai?.busy||childAi?.busy||assets?.busy||jobs.busy||workspace.busy||gameBusy()));await settings.initialize();workspace.buildPreferences=()=>settings.read();capacity.buildMemory=()=>settings.read().buildMemoryMb
  const skills=new MobileSkills(options.root,options.runtime,settings);await skills.initialize()
  const approvals=new MobileApprovals()
  const account = new MobileAccount(options.root, () => Boolean(ai?.accountBusy || childAi?.accountBusy || assets?.busy),documents); await account.initialize()
  ai = new MobileAi(workspace, account, (projectId, readOnly, sessionLifetime,capabilities,publishPlan,features,submit,readNotes) => dispatch('session',{projectId,readOnly,...(capabilities?{capabilities}:{}),...(features?{features}:{})},{ui:true,readOnly:false,sessionLifetime,publishPlan,submit,readNotes}),{settings,skills})
  childAi=new MobileAi(workspace,account,(projectId,readOnly,sessionLifetime,capabilities,publishPlan,features,submit,readNotes)=>dispatch('session',{projectId,readOnly,...(capabilities?{capabilities}:{})},{ui:true,readOnly:false,sessionLifetime,publishPlan,features,submit,readNotes,delegated:true}),{settings,skills,autoTitles:false})
  childAi.resource=(id,signal,work)=>capacity.run('ai',id,signal,work)
  childAi.attachments.resource=(id,signal,work)=>capacity.run('decode',id,signal,work)
  const delegations=new MobileDelegations(workspace,childAi,transactions);await delegations.initialize()
  const notifyWorkResult=(event:'ai-ended'|'build-completed'|'build-failed')=>{
    if(process.env.MODMIND_MOBILE_BOOT==='1'&&settings.read().notificationsEnabled)process.stdout.write('MODMIND_WORK_RESULT '+event+'\n')
  }
  ai.onTurnResult=()=>notifyWorkResult('ai-ended')
  workspace.onBuildResult=status=>notifyWorkResult(status==='completed'?'build-completed':'build-failed')
  assets = new MobileAssets(workspace, account,documents);assets.resource=(id,signal,work)=>capacity.run('decode',id,signal,work)
  ai.resource=(id,signal,work)=>capacity.run('ai',id,signal,work)
  ai.attachments.resource=(id,signal,work)=>capacity.run('decode',id,signal,work)
  gameServer.resource=(id,signal,work)=>capacity.run('game',id,signal,work)
  const sessions = new Map<string, Context & { expiresAt: number }>()
  let exportingDiagnostics = false
  const sessionFile = path.join(options.root, 'sessions.json')
  const bridgeFile=path.join(options.root,'external-bridge.json')
  let bridgeEnabled=(await fs.readFile(bridgeFile,'utf8').then(JSON.parse).catch(()=>({enabled:false}))).enabled===true
  let sessionTail=Promise.resolve()
  const persistSessions=()=>{const data=JSON.stringify([...sessions].filter(([,value])=>!value.signal).map(([token,value])=>({token,...value})));return sessionTail=sessionTail.catch(()=>{}).then(async()=>{await fs.writeFile(sessionFile+'.pending',data,{mode:0o600});await fs.rename(sessionFile+'.pending',sessionFile)})}
  const saved = await fs.readFile(sessionFile, 'utf8').then(JSON.parse).catch(() => [])
  for (const entry of saved.slice(-32)) if (entry.expiresAt > Date.now()) sessions.set(entry.token, entry)
  async function context(request: http.IncomingMessage): Promise<Context> {
    const token = String(request.headers['x-modmind-token'] || '')
    if (tokenEquals(token, options.token)) return { ui: true, readOnly: false }
    const session = sessions.get(token)
    if (session && session.expiresAt > Date.now() && !session.signal?.aborted&&(!session.external||bridgeEnabled)){session.lastSeen=Date.now();return session}
    return deny('AUTH', '本地连接未授权，请重新连接')
  }
  async function dispatch(action: string, input: any, ctx: Context): Promise<any> {
    const finish=contributionPreview.begin(action,input?.operation)
    try{
      const result=await dispatchOperation(action,input,ctx)
      await finish?.('returned').catch(()=>undefined)
      return result
    }catch(error){await finish?.('failed').catch(()=>undefined);throw error}
  }
  async function dispatchOperation(action: string, input: any, ctx: Context): Promise<any> {
    if (!validators[action]) return deny('ACTION', '安卓试验版尚未迁移此能力')
    if (!validators[action](input)) return deny('VALIDATION', '参数格式不正确：' + ajv.errorsText(validators[action].errors))
    if(action==='agents'){
      if(!ctx.ui)return deny('PERMISSION','外部 Agent 仅可在手机界面管理')
      if(input.operation==='list')return ai.externalAgents.list()
      if((ai.busy||childAi?.busy))return deny('TASK_BUSY','请先停止 AI 再管理外部 Agent')
      if(input.operation==='inspect')return ai.externalAgents.inspect(input.projectId,input.path)
      if(input.operation==='install')return ai.externalAgents.install(input.projectId,{path:input.path,sha256:input.sha256,name:input.name})
      return ai.externalAgents.remove(input.agentId)
    }
    if(action==='bridge'){
      if(!ctx.ui)return deny('PERMISSION','外部连接仅可在手机界面授权')
      if(input.operation==='toggle'){
        bridgeEnabled=input.enabled
        if(!bridgeEnabled)for(const [token,entry]of sessions)if(entry.external)sessions.delete(token)
        await fs.writeFile(bridgeFile+'.pending',JSON.stringify({enabled:bridgeEnabled}));await fs.rename(bridgeFile+'.pending',bridgeFile);await persistSessions()
      }
      if(input.operation==='revoke'){for(const [token,entry]of sessions)if(entry.external&&entry.sessionId===input.sessionId)sessions.delete(token);await persistSessions()}
      if(input.operation==='create'){
        if(!bridgeEnabled)throw Error('请先开启外部 MCP 桥')
        const value=await dispatch('session',{projectId:input.projectId,readOnly:input.readOnly},ctx)
        const config=JSON.parse(await fs.readFile(value.configFile,'utf8')),entry=sessions.get(config.token)!
        entry.external=true;entry.sessionId=randomBytes(16).toString('hex');entry.label=input.label?.trim()||'外部客户端';await persistSessions()
        return {sessionId:entry.sessionId,expiresAt:entry.expiresAt,config:{mcpServers:{modmind:{command:'node',args:['--input-type=module','--eval',mobileExternalBridge],env:{MODMIND_MOBILE_ENDPOINT:'http://127.0.0.1:'+(options.port||19084)+'/tool',MODMIND_MOBILE_TOKEN:config.token}}}}}
      }
      return {enabled:bridgeEnabled,sessions:[...sessions.values()].filter(v=>v.external&&v.expiresAt>Date.now()).map(({sessionId,label,projectId,readOnly,expiresAt,lastSeen})=>({sessionId,label,projectId,readOnly,expiresAt,lastSeen,state:lastSeen&&Date.now()-lastSeen<30000?'recently-active':'idle'}))}
    }
    if(!ctx.ui&&!allowsTurnTool(ctx.capabilities,action,input.operation??''))return deny('PERMISSION','用户未为本轮开放此制作能力')
    if(!ctx.ui&&!allowsAnalysis(ctx.features,action,input.operation??''))return deny('USER_DISABLED_TOOL','用户已关闭本轮对应分析功能，请开启后重新发送')
    if(action==='inspiration') {
      if(ctx.ui||!ctx.submit)return deny('PERMISSION','仅当前 AI 轮次可以提交讨论产物')
      ctx.signal?.throwIfAborted()
      return ctx.submit(input.submission)
    }
    if (!ctx.ui && ctx.features?.deepAnalysis === false && (action==='query'&&['files','read'].includes(input.operation)||action==='project'&&input.operation==='search')) {
      ctx.analysisReads=(ctx.analysisReads??0)+1
      if(ctx.analysisReads>3)return deny('USER_DISABLED_TOOL','快速分析已完成三次读取，请开启深入读项目后继续')
    }
    if(action==='recycle'){
      if(!ctx.ui)return deny('PERMISSION','项目回收站仅可在手机界面管理')
      if(input.operation==='list')return workspace.recycle.info(undefined,true)
      if((ai.busy||childAi?.busy)||assets.busy||jobs.busy||workspace.busy||gameBusy())return deny('TASK_BUSY','请先结束当前任务再管理回收项目')
      const entry=await workspace.recycle.read(input.entryId)
      if(entry.kind!=='project')return deny('PERMISSION','请在所属项目中管理回收文件')
      return withProjectMutation(path.join(workspace.projectsRoot,entry.projectId),async()=>{
        await workspace.recycle.read(entry.id)
        if(input.operation==='restore'){if((await workspace.list()).projects.length>=256)return deny('PROJECT_LIMIT','请先整理项目数量');return workspace.recycle.restore(entry.id)}
        await ai.clearProjectData(entry.projectId,path.join(workspace.projectsRoot,entry.projectId))
        await projectFiles.clearProjectRecovery(entry.projectId)
        await gameServer.clearProject(entry.projectId)
        await serverPack.clearProject(entry.projectId)
        await jarDecompile.clearProject(entry.projectId)
        const files=await workspace.recycle.info(entry.projectId)
        for(const file of files.entries)await workspace.recycle.purge(file.id,entry.projectId)
        return workspace.recycle.purge(entry.id)
      })
    }
    if(action==='settings'){
      if(!ctx.ui)return deny('PERMISSION','设置仅可在手机界面修改')
      if(input.operation==='contribution_preview')return contributionPreview.read()
      if(input.operation==='contribution_toggle')return contributionPreview.toggle(input.enabled)
      if(input.operation==='read')return {...settings.read(),boundaries:mobileSettingBoundaries}
      if(input.operation==='save')return settings.save(input.patch,input.revision)
      if(input.operation==='defaults')return skills.defaults()
      if(input.operation==='diagnostics'){
        if(exportingDiagnostics)return deny('TASK_BUSY','诊断正在导出，请稍后重试')
        exportingDiagnostics = true
        try {
          if(input.projectId)await workspace.project(input.projectId)
          const { theme, approvalMode, offlineBuild, buildMemoryMb } = settings.read()
          return await exportDiagnostics(workspace, {
            version: MOBILE_VERSION, node: process.version, platform: process.platform, architecture: process.arch,
            desktopAiHash: skills.defaults().sourceHash, toolNames: mobileTools.map(tool => tool.name),
            preferences: { theme, approvalMode, offlineBuild, buildMemoryMb }
          }, taskDiagnostics(workspace, jobs, input), !input.projectId && !input.taskId)
        } finally { exportingDiagnostics = false }
      }
      if(input.operation==='approvals')return {pending:approvals.list()}
      if(input.operation==='decide')return approvals.decide(input.id,input.allow)
      const roots={gradle:options.gradleHome,maven:path.join(options.root,'maven'),exports:workspace.artifactsRoot,transfers:path.join(options.root,'transfers')}
      const usage = async (file: string): Promise<number> => {
        const stat = await fs.lstat(file).catch(error => { if (error.code !== 'ENOENT') throw error })
        if (stat?.isFile()) return stat.size
        if (!stat?.isDirectory()) return 0
        let total = 0
        for (const name of await fs.readdir(file).catch(error => { if (error.code === 'ENOENT') return []; throw error })) total += await usage(path.join(file, name))
        return total
      }
      const managed = {gradle:[roots.gradle],maven:[roots.maven],exports:[roots.exports],transfers:[roots.transfers],gameServer:gameServer.cachePaths,jarSources:jarDecompile.cachePaths}
      const cacheBytes = async (files: string[]) => (await Promise.all(files.map(usage))).reduce((total, bytes) => total + bytes, 0)
      if (input.operation === 'storage') {
        const [entries, availableBytes] = await Promise.all([
          Promise.all(Object.entries(managed).map(async ([id, files]) => ({ id, bytes: await cacheBytes(files) }))),
          projectFiles.freeBytes()
        ])
        return { entries, availableBytes }
      }
      if((ai.busy||childAi?.busy)||assets.busy||jobs.busy||workspace.busy||gameBusy()||reservingBuild)return deny('TASK_BUSY','请先结束当前任务再清理')
      const target = input.target as keyof typeof managed
      if ((target === 'transfers' && incomingArchives) || (target === 'exports' && readingArtifacts)) return deny('TASK_BUSY','请先结束当前文件传输')
      clearingCache = target
      reservingServerWork = true
      try {
        if (target === 'gameServer') await gameServer.clearCache()
        else if (target === 'jarSources') await jarDecompile.clearCache()
        else {
          const real = path.resolve(roots[target as keyof typeof roots]), owner = path.resolve(options.root) + path.sep
          if (!real.startsWith(owner)) return deny('PATH','缓存位置不属于应用')
          await fs.rm(real,{recursive:true,force:true})
          await fs.mkdir(real,{recursive:true})
        }
        return {cleared:true,target,bytesRemaining:await cacheBytes(managed[target])}
      } finally { clearingCache = undefined; reservingServerWork = false }
    }
    if(action==='skills'){
      const project=ctx.projectId?await workspace.project(ctx.projectId):undefined,kind=project?.kind||input.kind||'mod',surface=ctx.ui?input.surface||'workspace':ctx.readOnly?'inspiration':'workspace'
      if(input.operation==='list')return skills.list(kind,surface,Boolean(ctx.ui),project?.loader)
      if(input.operation==='read')return skills.read(input.name,input.path,kind,surface,Boolean(ctx.ui),project?.loader)
      if(!ctx.ui)return deny('PERMISSION','仅用户可以管理 Skills')
      if(importingSkill)return deny('TASK_BUSY','正在导入 Skill')
      if((ai.busy||childAi?.busy))return deny('TASK_BUSY','本轮AI结束后再修改Skills，避免执行中内容变化')
      if(input.operation==='save'){if(!input.name&&(await skills.users.list()).length>=64)throw Error('手机最多保留 64 个自定义 Skills，请先移除不需要的内容');return skills.users.save({name:input.name,content:input.content,revision:input.revision})}
      if(input.operation==='enable')return skills.users.setEnabled(input.name,input.enabled)
      await skills.users.remove(input.name,input.revision);return {removed:true}
    }
    if (ctx.projectId && input.projectId && ctx.projectId !== input.projectId) return deny('PROJECT_SCOPE', '不能操作其他项目')
    if(action==='git'){
      const id=ctx.projectId??input.projectId;if(!id)return deny('PROJECT_SCOPE','请选择当前项目');const read=['status','diff','pr'].includes(input.operation)
      if(!read){if(ctx.readOnly)return deny('READ_ONLY','灵感台仅可查看 Git');if(!input.confirmed||!input.revision)return deny('CONFIRMATION','先回读工程修订并确认 Git 操作');if(input.operation==='credentials'&&!ctx.ui)return deny('PERMISSION','凭据仅在手机界面保存');if(!ctx.ui)await approvals.request(id,'Git '+input.operation,input.branch??input.remote??'',ctx.signal,JSON.stringify(input),true);if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成构建或游戏任务')}
      return capacity.run('transfer',id,ctx.signal,()=>git.operate(id,input,ctx.signal))
    }
    if(action==='raster'){
      const id=ctx.projectId??input.projectId;if(!id)return deny('PROJECT_SCOPE','请选择当前项目')
      if(input.operation==='save'){
        if(ctx.readOnly)return deny('READ_ONLY','灵感台只读取画布')
        if(!ctx.ui)await approvals.request(id,'保存项目画布',input.path,ctx.signal)
        if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成构建或游戏任务')
      }
      return capacity.run('decode',id,ctx.signal,()=>raster.operate(id,input,ctx.signal))
    }
    if(action==='delegations'){
      if(ctx.delegated)return deny('PERMISSION','子任务没有递归委派权限')
      const id=ctx.projectId??input.projectId;if(!id)return deny('PROJECT_SCOPE','请选择当前项目');await workspace.project(id)
      if(input.operation==='list')return {tasks:delegations.list(id)}
      if(input.operation==='changes')return delegations.changes(id,input.taskId)
      if(ctx.readOnly&&input.operation!=='preview')return deny('READ_ONLY','灵感台仅可查看委派计划')
      if(!ctx.ui&&(['start','apply'].includes(input.operation)||input.operation==='preview'&&input.targetProjectId&&input.targetProjectId!==id))await approvals.request(id,input.operation==='preview'?'读取另一个项目的委派范围':input.operation==='start'?'启动委派任务':'合入委派交付',input.targetProjectId??input.taskId,ctx.signal,JSON.stringify(input),true)
      if(input.operation==='preview')return delegations.preview(id,input)
      if(input.operation==='start')return capacity.run('transfer',id,ctx.signal,()=>delegations.start(id,input))
      if(input.operation==='cancel')return delegations.cancel(id,input.taskId)
      if(input.operation==='archive')return delegations.archive(id,input.taskId)
      if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成构建或游戏任务')
      return jobs.start('合入委派交付',id,signal=>delegations.apply(id,input,signal))
    }
    if(action==='setup'){
      if(ctx.delegated&&!input.operation.endsWith('_preview'))return deny('PERMISSION','请在父任务核对后修改工程目标和标识')
      const id=ctx.projectId??input.projectId;if(!id)return deny('PROJECT_SCOPE','请选择当前项目')
      const preview=input.operation.endsWith('_preview')
      if(!preview&&ctx.readOnly)return deny('READ_ONLY','灵感台仅可预览工程设置')
      if(!preview&&!ctx.ui)await approvals.request(id,input.operation==='initialize'?'初始化工程':'迁移项目标识',input.namespace,ctx.signal,JSON.stringify(input),true)
      if(!preview&&(workspace.busy||gameBusy()||ctx.ui&&(ai.busy||childAi?.busy)))return deny('TASK_BUSY','请先完成当前项目任务')
      const execute=(signal?:AbortSignal)=>input.operation.startsWith('initialize')?projectSetup.initialize(id,input,signal):projectSetup.namespace(id,input,signal)
      return preview?execute(ctx.signal):jobs.start(input.operation==='initialize'?'初始化工程':'迁移标识和引用',id,execute)
    }
    if(['dependencies','mods','transactions','downloads'].includes(action)){
      const id=ctx.projectId??input.projectId
      if(action==='downloads'&&input.operation==='list')return downloads.list(ctx.ui?undefined:id)
      if(!id)return deny('PROJECT_SCOPE','请选择当前项目')
      await workspace.project(id)
      const writes=action==='dependencies'?['apply','relationship_role','relationship_remove'].includes(input.operation):action==='mods'?['apply','configure'].includes(input.operation):action==='transactions'?input.operation==='undo':input.operation!=='list'
      if(writes&&ctx.readOnly)return deny('READ_ONLY','灵感台仅可预览当前项目')
      if(action==='mods'&&input.operation==='configure'){if(!ctx.ui)return deny('PERMISSION','提供商凭据仅可在手机界面保存');const result=await modDownloads.configure(input.apiKey);dependencies.clearProviderCache();return result}
      if(writes&&!ctx.ui){const detail=input.planId?(action==='mods'?modDownloads.approval(id,input.planId):dependencies.approval(id,input.planId)):action==='transactions'?JSON.stringify(await transactions.previewUndo(id,input.transactionId),null,2):JSON.stringify(input);await approvals.request(id,action==='downloads'?'管理下载缓存':action==='transactions'?'恢复项目事务':'应用项目变更',input.planId??input.transactionId??input.relationshipId,ctx.signal,detail,true)}
      if(action==='transactions'){
        if(input.operation==='list')return {transactions:await transactions.list(id)}
        if(input.operation==='preview')return transactions.previewUndo(id,input.transactionId)
        return jobs.start('恢复项目事务',id,()=>transactions.undo(id,input.transactionId,input.revision))
      }
      if(action==='downloads')return input.operation==='cancel'?downloads.control(ctx.projectId,input.requestId,'cancel'):jobs.start(input.operation==='retry'?'继续已校验下载':'重新连接下载',id,signal=>downloads.control(ctx.projectId,input.requestId,input.operation,signal))
      if(writes){if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成当前构建或游戏任务');return jobs.start(action==='mods'?'应用平台安装计划':'更新开发依赖与关系',id,signal=>action==='mods'?modDownloads.apply(id,input,signal):dependencies.apply(id,input,signal))}
      return capacity.run<any>('decode',id,ctx.signal,()=>action==='mods'?modDownloads.read(id,input,ctx.signal):dependencies.read(id,input.operation,input))
    }
    if(action==='capacity'){const state=capacity.list();return ctx.ui?state:{...state,active:state.active.filter(v=>v.projectId===ctx.projectId),queued:state.queued.filter(v=>v.projectId===ctx.projectId),history:state.history.filter(v=>v.projectId===ctx.projectId)}}
    if(action==='command'){
      if(ctx.readOnly)return deny('READ_ONLY','灵感台仅可读取项目')
      const id=ctx.projectId??input.projectId;if(!id)return deny('PROJECT_SCOPE','请选择当前项目')
      if(input.operation==='native'&&ctx.delegated)return deny('PERMISSION','委派任务请通过项目 MCP 制作和构建')
      if(input.operation==='native'&&!ctx.ui)await approvals.request(id,'执行受信任原生命令',input.program,ctx.signal,'该进程与 ModMind 共享应用权限，工作目录为当前项目。\n'+JSON.stringify(input.args),true)
      if(input.operation!=='native'&&!ctx.ui)await approvals.request(id,input.operation==='run'?'执行项目脚本':'应用文件补丁',input.path,ctx.signal,input.operation==='run'?'仅执行你信任的代码。脚本可访问当前工程及网络，使用应用账号运行。\n\n'+input.script:input.before,true)
      if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成构建或停止游戏进程')
      await projectFiles.ensureAutomatic(id)
      if(input.operation==='patch')return commands.patch(id,{path:input.path,revision:input.revision,before:input.before,after:input.after})
      if(input.operation==='native')return jobs.start('执行原生命令',id,signal=>capacity.run('decode',id,signal,()=>commands.native(id,input,signal)))
      return jobs.start('执行项目脚本',id,signal=>capacity.run('decode',id,signal,()=>commands.execute(id,input.script,signal)))
    }
    if(action==='research') {
      const id=ctx.projectId??input.projectId
      if(!id)return deny('PROJECT_SCOPE','请选择当前项目')
      return research.operate(id,input,ctx.signal)
    }
    if(action==='attachments') {
      const id=ctx.projectId??input.projectId
      if(!id)return deny('PROJECT_SCOPE','请选择当前项目')
      if(input.operation==='preview')return ai.attachments.preview(id,input.path,ctx.signal)
      if(input.operation==='image')return ai.attachments.image(id,input.path,input.revision)
      return ai.attachments.document(id,input.path,input.page,input.offset,input.maxChars,input.revision,ctx.signal)
    }
    if(action==='plan'){
      if(ctx.readOnly||!ctx.publishPlan||!ctx.projectId)return deny('PERMISSION','仅当前制作轮次可以更新任务清单')
      ctx.signal?.throwIfAborted()
      const tasks=(input.tasks as TurnPlanItem[]).map(item=>({...item,id:item.id.trim(),title:item.title.trim()}))
      if(new Set(tasks.map(item=>item.id)).size!==tasks.length)return deny('VALIDATION','任务 ID 不能重复')
      await ctx.publishPlan(tasks)
      return {tasks}
    }
    const serverPreparation = action === 'task' && ['server_prepare', 'server_prepare_official', 'server_prepare_fabric', 'server_prepare_gametest', 'server_prepare_paper'].includes(input.operation)
    if (serverPreparation && !ctx.ui) return deny('PERMISSION', '请在 ModMind 的本地测试中准备服务端')
    if (!ctx.ui && !ctx.readOnly && action === 'task') {
      if (input.operation === 'server_control') return deny('PERMISSION', '只有用户可以暂停世界、接管或交回服务端控制')
      if (input.operation === 'server_command' || input.operation === 'server_scenario') {
        await gameServer.requireAutomationControl(ctx.projectId!, input.sessionId)
      }
    }
    const acceptsServerEula = action === 'task' && ['server_start', 'server_restart', 'server_run_isolated', 'server_run_gametest', 'server_run_protocol', 'server_run_paper'].includes(input.operation)
    if (acceptsServerEula && !settings.read().acceptMinecraftEula) return deny('PERMISSION', '本机已关闭 Minecraft EULA 接受选项，可在设置的「开发与构建」中开启。')
    const decompilesJar = action === 'task' && input.operation === 'decompile_jar'
    const adoptsJarSources = action === 'task' && input.operation === 'jar_adopt_sources'
    const appliesFabricMigration = action === 'project' && input.operation === 'fabric_migration_apply'
    const mutatesPackMigration = action === 'project' && ['modpack_migration_apply','modpack_migration_undo'].includes(input.operation)
    const mutatesModpackLock = action === 'project' && ['modpack_lock_repair','modpack_lock_restore'].includes(input.operation)
    const mutatesModuleAssociation = action === 'project' && ['module_remove','module_restore','module_forget'].includes(input.operation)
    const importsPackWorld = action==='project' && input.operation==='pack_world_import'
    const removesShaderpack = action==='project' && input.operation==='shaderpack_remove'
    const appliesOptimization = action==='project' && input.operation==='modpack_optimization_apply'
    const restoresOptimization = action==='project' && input.operation==='modpack_optimization_restore'
    const allowsKeybindConflicts = action==='project' && input.operation==='keybind_apply' && input.allowConflicts===true
    const managesExtensions=action==='project'&&input.operation.startsWith('extension_')&&!projectRead.includes(input.operation)
    if(!ctx.ui&&!ctx.readOnly&&(managesExtensions||adoptsJarSources||decompilesJar||appliesFabricMigration||mutatesPackMigration||mutatesModpackLock||mutatesModuleAssociation||importsPackWorld||removesShaderpack||appliesOptimization||restoresOptimization||acceptsServerEula||allowsKeybindConflicts||settings.read().approvalMode==='manual'&&(action==='write'||action==='task'||action==='studio'&&['note_save','model_create','image_apply'].includes(input.operation)||action==='project'&&!projectRead.includes(input.operation)))){
      const target = input.operation==='work_ledger_save'?workLedgerPath:input.operation==='maven_dependency_add'?'pom.xml':input.root && input.path ? input.root + '/' + input.path : input.path || input.root || input.module || input.fileName || input.taskId || input.entryId || input.snapshotId || input.snapshotIds?.join('、') || input.namespace || input.change?.key || input.book?.bookId || input.chapter?.chapterId || (input.operation === 'ftb_chapter_update' ? input.chapterId : undefined)
      let detail = input.to ? '移动到 ' + input.to : undefined
      if (action === 'project' && input.operation === 'data_pack_restore') detail = '恢复数据包历史 ' + input.historyId
      if(managesExtensions){
        if(input.operation==='extension_install'){
          const review=await extensionStore.run(ctx.projectId!,{...input,operation:'extension_inspect'},ctx.signal)
          const record=review.record!
          if(record.sha256!==input.sha256||review.previous!==input.previous)return deny('CONFLICT','安装状态已变化，请重新核对')
          detail='安装到本机所有项目 · '+record.name+' '+record.version+' · '+(record.official?'公开目录摘要匹配':'本地来源')+' · 声明权限 '+(record.permissions.join('、')||'无')+' · '+record.sha256
        }else detail='本机扩展管理 '+input.operation+' · '+(input.extension||'刷新公开目录')+' '+(input.sha256||'')
      }
      if (mutatesPackMigration) detail = input.operation === 'modpack_migration_undo'
        ? '将当前项目的迁移副本 ' + input.targetProjectId + ' 移入项目回收站。'
        : '创建 ' + input.migrationTarget + ' 整合包副本，包含 ' + input.replacements.length + ' 个模组替代选择。' +
          (input.replacements.some((item: { versionId?: string }) => item.versionId) ? '联网查询并下载 Modrinth 模组和必需依赖。' : '')
      if (appliesFabricMigration) detail = '创建 Minecraft ' + input.target + ' 迁移副本，保留原项目。之后需要构建副本。'
      if (action === 'project' && input.operation === 'patchouli_save') detail = '写入指南书、分类和条目'
      if (action === 'project' && input.operation === 'ftb_chapter_generate') detail = '创建一个 FTB Quests 章节，保留已有章节'
      if (action === 'project' && input.operation === 'ftb_chapter_update') detail = '修改 FTB Quests 任务 '+input.questId+' 的目标、奖励或前置关系'
      if (action === 'project' && input.operation === 'ftb_book_restore') detail = '整本恢复章节、奖励表、语言和任务书根配置，先备份现有任务书'
      if (action === 'project' && input.operation === 'ftb_book_save') detail = '整本保存 '+input.questEdits.length+' 项任务改动，先备份现有任务书'
      if (action === 'project' && input.operation === 'item_asset_save') detail = '保存物品 '+input.itemId+' 的中英文名、物品模型和项目贴图引用'
      if (action === 'project' && input.operation === 'keybind_apply') detail = '修改 '+input.version+' 玩家预设中的 '+Object.keys(input.bindings).length+' 个按键'+(input.allowConflicts?'，允许保留冲突':'')
      if (appliesOptimization) {
        const project=await workspace.project(ctx.projectId!)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','优化档需要 Java 整合包项目')
        const preview=await (await import('./packOptimization')).previewPackOptimization(workspace,project,input.profileId,ctx.signal)
        if(preview.blocked)return deny('OPTIMIZATION_BLOCKED',preview.blocked)
        if(preview.path!==input.path||preview.version!==input.version||preview.revision!==input.revision)return deny('CONFLICT','玩家设置已变化，请重新预览')
        if(!preview.changes.length)return deny('OPTIMIZATION_EMPTY','此优化档没有需要应用的本地改动')
        detail=preview.changes.map(({key,before,after})=>playerPresetFields[key].label+' '+before+' → '+after).join('、')
      }
      if (input.operation === 'modpack_mods_refresh') detail = '按磁盘文件更新整合包的模组清单，保留 JAR 文件及来源锁定记录'
      if (mutatesModpackLock) detail = input.operation==='modpack_lock_repair'?'先备份来源锁，再按实际 JAR 的校验结果合并重复记录':'恢复本次修复前的来源锁字节'
      if (mutatesModuleAssociation) detail = input.operation==='module_restore'?'重新关联 '+input.namespace+' 并恢复可用的服务端选择':'解除 '+input.namespace+' 的清单、发布和服务端关联，保留源码与现有产物'
      if (importsPackWorld) {
        const plan=await (await import('./packWorlds')).previewPackWorld(await workspace.project(ctx.projectId!),input.path,ctx.signal)
        if(plan.revision!==input.revision)return deny('CONFLICT','世界 ZIP 已变化，请重新预览')
        detail='解包 '+plan.files+' 个文件到 '+plan.path+'，需要 '+plan.requiredBytes+' 字节可用空间。保留原 ZIP。'
      }
      if (action === 'task' && ['build', 'test'].includes(input.operation)) {
        // Capture the effective mode when asking so changing preferences cannot
        // turn an approved offline build into an online dependency download.
        input = { ...input, offline: input.offline ?? settings.read().offlineBuild }
        detail = input.offline ? '离线运行' : '允许下载缺少的构建依赖'
      }
      if (action === 'write' && input.operation === 'export') detail = input.version ? '生成整合包 '+input.version : '生成下一个整合包版本'
      if (action === 'write' && input.operation === 'maven_dependency_add') detail = '在 pom.xml 声明 ' + input.coordinate
      if (acceptsServerEula) detail = '允许本地服务端运行并接受 Minecraft EULA（minecraft.net/eula）'
      if (action === 'task' && input.operation === 'server_run_protocol') detail += '。使用一次性环回世界检查当前项目版本的原版握手、区块和移动。'
      if (action === 'task' && input.operation === 'server_run_paper') detail += '。Paper 1.21.1 build 133 临时环回主世界将执行所选插件和命令 ' + input.command + '。插件与 ModMind 共享系统权限。JAR SHA-256 ' + input.artifact.sha256
      if (decompilesJar) detail = input.allowDownload
        ? `确认你有权研究此 JAR。如需准备 Vineflower ${vineflowerTool.version}，允许从 Maven Central 下载 ${vineflowerTool.bytes} B 并校验 SHA-256。`
        : '确认你有权研究此 JAR。使用已校验的本地反编译组件。'
      if (adoptsJarSources) detail = `仅在有权复制时接受反编译源码条款 ${input.termsVersion}。为 JAR ${input.sha256} 创建独立源码工程，保留原包。构建需补齐配置、映射与依赖。`
      if (action === 'task' && ['server_run_isolated', 'server_run_gametest'].includes(input.operation)) {
        const saved = await gameServer.scenarioDraft(ctx.projectId!)
        if (!saved || saved.revision !== input.revision) return deny('CONFLICT', '场景草稿已改变，请刷新后重试')
        detail += (input.operation === 'server_run_gametest' ? '，执行所选构建 JAR 的 Fabric GameTest' : '，运行“' + saved.draft.name + '”')
        const selected = saved.draft.dependencies.map(item => item.path)
        if (saved.draft.buildArtifact) selected.unshift(saved.draft.buildArtifact.fileName)
        if (selected.length) detail += '。模组与 ModMind 共享系统权限。选入 ' + selected.join('、')
        if (saved.draft.packDeployment) detail += '。运行整合包中的 ' + saved.draft.packDeployment.mods.length
          + ' 个模组和脚本，与 ModMind 共享系统权限。'
      }
      if (action === 'project' && input.operation === 'server_pack_export') detail = '生成含项目所选模组与运行组件的服务端 ZIP'
      const approvalTitle = input.operation === 'server_run_isolated' ? '运行隔离服务端场景'
        : input.operation === 'server_run_gametest' ? '运行 Fabric GameTest'
        : input.operation === 'server_run_protocol' ? '运行本地协议测试'
        : input.operation === 'server_run_paper' ? '运行隔离 Paper 插件测试'
        : input.operation === 'server_save_scenario' ? '保存服务端场景'
        : input.operation === 'patchouli_save' ? '保存 Patchouli 指南书'
        : input.operation === 'ftb_chapter_generate' ? '生成 FTB 任务章节'
        : input.operation === 'ftb_chapter_update' ? '修改 FTB 任务'
        : input.operation === 'ftb_book_backup' ? '备份 FTB 任务书'
        : input.operation === 'ftb_book_save' ? '整本保存 FTB 任务书'
        : input.operation === 'item_asset_save' ? '保存物品资源'
        : input.operation === 'keybind_apply' ? '保存玩家预设'
        : input.operation === 'player_preset_save' ? '保存玩家设置'
        : input.operation === 'player_preset_restore' ? '恢复上次玩家设置'
        : appliesOptimization ? '应用本地整合包优化档'
        : restoresOptimization ? '撤销整合包优化设置'
        : input.operation === 'modpack_mods_refresh' ? modpackModsRefreshTitle
        : input.operation === 'ui_asset_replace' ? '替换界面图片'
        : input.operation === 'ui_asset_restore' ? '恢复界面图片'
        : input.operation === 'ui_asset_export' ? '导出界面资源'
        : removesShaderpack ? '将光影 ZIP 移到项目回收站'
        : input.operation === 'pack_world_import' ? '导入世界副本'
        : input.operation === 'pack_world_export' ? '导出世界 ZIP'
        : mutatesModpackLock ? modpackLockTitles[input.operation as 'modpack_lock_repair'|'modpack_lock_restore']
        : mutatesModuleAssociation ? input.operation==='module_restore'?'恢复模块关联':'移除模块关联'
        : input.operation === 'ftb_book_restore' ? '恢复 FTB 任务书'
        : input.operation === 'ftb_backup_remove' ? '删除 FTB 任务书备份'
        : mutatesPackMigration ? (input.operation === 'modpack_migration_undo' ? '撤销整合包迁移' : '创建整合包迁移副本')
        : appliesFabricMigration ? '创建版本迁移副本'
        : input.operation === 'server_pack_export' ? '构建服务端包' : decompilesJar ? '反编译 JAR 源码' : adoptsJarSources ? '从反编译源码创建工程' : mobileActivityLabel(input.operation)
      await approvals.request(ctx.projectId!, approvalTitle, target, ctx.signal, detail)
    }
    ctx.signal?.throwIfAborted()
    if(action==='job')return input.operation==='list'?{jobs:jobs.list(ctx.projectId||input.projectId)}:input.operation==='status'?jobs.read(input.jobId,ctx.projectId):ctx.readOnly?deny('READ_ONLY','只读会话不能取消操作'):jobs.cancel(input.jobId,ctx.projectId)
    if(action==='project'&&input.operation.startsWith('import_')){
      if(!ctx.ui)return deny('PERMISSION','请在安卓项目菜单导入完整项目')
      if(input.operation==='import_preview')return projectFiles.inspect(input.ticket)
      if(input.operation==='import_discard')return projectFiles.discard(input.ticket)
      return startFileJob('导入项目',undefined,(signal,phase)=>projectFiles.commit(input.ticket,input.name,signal,phase,input.online,(projectId,chats)=>ai.restoreLinkConversations(projectId,chats)))
    }
    if(action==='project'&&ctx.readOnly&&!projectRead.includes(input.operation))return deny('READ_ONLY','灵感台会话不能修改或归档项目')
    if (ctx.readOnly && ['write', 'task', 'create', 'session'].includes(action)) return deny('READ_ONLY', '当前会话只读，不能修改、导出或执行构建')
    if (['account','ai','images','models'].includes(action) && !ctx.ui) return deny('PERMISSION','请通过工作台工具操作当前项目')
    if (action === 'account') {
      if(input.operation==='vision')return account.vision(input.scope)
      if(input.operation==='preferences')return account.preferences(input)
      if(input.operation==='status')return account.status(input.scope)
      if(input.operation==='reset')return account.reset(input.scope)
      if(input.operation==='begin')return account.begin()
      if(input.operation==='poll')return account.poll()
      if(input.operation==='usage')return account.usage()
      if(input.operation==='catalog')return account.catalog(input.refresh)
      if(input.operation==='discover')return account.discover()
      if(input.operation==='configure')return account.configure(input)
      if(input.operation==='select')return account.select(input)
      if(input.operation==='logout')return account.logout()
    }
    if (action === 'create') { if (!ctx.ui) return deny('PERMISSION', '请在安卓界面新建项目'); return workspace.create({name:input.name,namespace:input.namespace,kind:input.kind,minecraftVersion:input.minecraftVersion,loader:input.loader,draft:input.draft}) }
    if (action === 'session') {
      if (!ctx.ui) return deny('PERMISSION', '只有安卓应用可以授权工具会话')
      await workspace.project(input.projectId)
      const token = randomBytes(32).toString('hex'), expiresAt = Date.now() + 24 * 60 * 60 * 1000
      const lifetime = ctx.sessionLifetime
      lifetime?.throwIfAborted()
      const entry:Context & {token:string;expiresAt:number} = { token, projectId: input.projectId, readOnly: input.readOnly, expiresAt, ...(input.capabilities?{capabilities:input.capabilities}:{}), ...(input.features?{features:input.features}:{}),...(ctx.delegated?{delegated:true}:{}), ...(lifetime ? { signal: lifetime,publishPlan:input.readOnly?undefined:ctx.publishPlan,submit:ctx.submit,readNotes:ctx.readNotes } : {}) }
      for (const [key, value] of sessions) if (value.expiresAt <= Date.now()) sessions.delete(key)
      if (sessions.size >= 32) sessions.delete(sessions.keys().next().value!)
      sessions.set(token, entry)
      if (!lifetime) await persistSessions()
      for(const name of (await fs.readdir(options.root)).filter(name=>/^mcp-[a-f0-9]{16}\.json$/.test(name))) {
        const file=path.join(options.root,name), old=await fs.readFile(file,'utf8').then(JSON.parse).catch(()=>null)
        if(!old||!sessions.has(old.token))await fs.rm(file,{force:true})
      }
      const configFile = path.join(options.root, 'mcp-' + randomBytes(8).toString('hex') + '.json')
      await fs.writeFile(configFile, JSON.stringify({ port: options.port || 19084, token, workspaceOnly: true, hasPluginTools: false, featurePluginAvailability: true, featurePluginTools: true, version: MOBILE_VERSION }), { mode: 0o600 })
      if (lifetime) {
        const revoke = () => {
          sessions.delete(token)
          void fs.rm(configFile, { force: true }).catch(() => {})
        }
        lifetime.addEventListener('abort', revoke, { once: true })
        if (lifetime.aborted) { revoke(); lifetime.throwIfAborted() }
      }
      return { configFile, command: 'node', args: [path.join(options.runtime, 'mcp-server.mjs')], env: { MODMIND_BRIDGE_CONFIG: configFile }, readOnly: input.readOnly, expiresAt }
    }
    if (action === 'appUpdate') {
      if (!ctx.ui) return deny('PERMISSION', '安装更新请在应用界面操作')
      if (Object.keys(input).some(key => key !== 'operation') || !['status', 'check', 'download', 'cancel'].includes(input.operation)) return deny('INPUT', '更新参数无效')
      return appUpdater.invoke(input.operation)
    }
    if (action === 'query' && input.operation === 'app_update') return appUpdater.snapshot()
    const id = ctx.projectId || input.projectId
    if (action === 'query' && input.operation === 'projects') return ctx.projectId ? { projects: [await workspace.project(ctx.projectId)] } : workspace.list()
    if (!id) return deny('PROJECT_REQUIRED', '请先选择项目')
    const boundProject = await workspace.project(id)
    if (action === 'task' && input.operation.startsWith('server_')) {
      if (input.operation === 'server_stop') return gameServer.stop(id, input.sessionId)
      if (input.operation === 'server_control') return gameServer.control(id, input, ctx.signal)
      if (input.operation === 'server_command') return gameServer.command(id, input, ctx.signal, !ctx.ui)
      if (input.operation === 'server_scenario') return jobs.start('执行服务端场景', id, signal => gameServer.scenario(id, input, signal, !ctx.ui))
      if (reservingServerWork || reservingBuild || workspace.busy || jobs.busy) return deny('TASK_BUSY', '请先结束当前重任务')
      reservingServerWork = true
      try {
        if (serverPreparation) {
          if (gameServer.busy) return deny('TASK_BUSY', '请先停止正在运行的服务端')
          return await jobs.start(input.operation === 'server_prepare_paper' ? '准备 Paper 组件' : '准备本地服务端', id, signal => {
            if (input.operation === 'server_prepare') return gameServer.prepare(id, { file: input.path }, signal)
            if (input.operation === 'server_prepare_fabric') return gameServer.prepareFabric(id, signal)
            if (input.operation === 'server_prepare_gametest') return gameServer.prepareFabric(id, signal, true)
            if (input.operation === 'server_prepare_paper') return gameServer.preparePaper(id, signal)
            return gameServer.prepareOfficial(id, signal)
          })
        }
        if (input.operation === 'server_save_scenario') return await gameServer.saveScenario(id, input, ctx.signal)
        if (input.operation === 'server_run_gametest') {
          const reservation = await gameServer.reserveGameTest(id, input, ctx.signal)
          try { return await jobs.start('运行 Fabric GameTest', id, reservation.complete) }
          catch (error) { await reservation.cancel(); throw error }
        }
        if (input.operation === 'server_run_protocol') {
          const reservation = await gameServer.reserveProtocol(id, input.acceptEula, ctx.signal)
          try { return await jobs.start('运行本地协议测试', id, reservation.complete) }
          catch (error) { await reservation.cancel(); throw error }
        }
        if (input.operation === 'server_run_paper') {
          const reservation = await gameServer.reservePaper(id, input as import('../shared/serverPlugin').MobilePaperRunInput, ctx.signal)
          try { return await jobs.start('运行隔离 Paper 插件测试', id, reservation.complete) }
          catch (error) { await reservation.cancel(); throw error }
        }
        if (input.operation === 'server_run_isolated') {
          const reservation = await gameServer.reserveIsolated(id, input, ctx.signal)
          try { return await jobs.start('运行隔离服务端场景', id, reservation.complete) }
          catch (error) { await gameServer.stop(id, reservation.sessionId); throw error }
        }
        if (input.operation === 'server_restart') {
          if ((await gameServer.state(id)).sessionId !== input.sessionId) return deny('CONFLICT', '测试会话已改变，请刷新状态')
          return await gameServer.restart(id, input, ctx.signal)
        }
        return await gameServer.start(id, input, ctx.signal)
      } finally { reservingServerWork = false }
    }
    if(action==='project'){
      if(input.operation==='game_instance_status'){
        const project=await workspace.project(id)
        const file=await scopedFilePath(workspace.options.root,'instance-bindings/'+id+'/binding.json')
        const contents=await fs.readFile(file,'utf8').catch(e=>{if(e.code!=='ENOENT')throw e;return ''})
        if(!contents)return {bound:false,target:project.minecraftVersion}
        const {report}=JSON.parse(contents)
        return {bound:true,target:project.minecraftVersion,compatible:project.minecraftVersion===report.version,
          version:report.version,versionSha1:report.versionSha1,clientSha1:report.clientSha1,clientBytes:report.clientBytes,
          assetIndex:report.assetIndex,assetIndexSha1:report.assetIndexSha1,assetCount:report.assetCount,sample:report.sample,
          sampleSha1:report.sampleSha1,checkedAt:report.checkedAt}
      }
      if(input.operation.startsWith('extension_')){
        if(input.operation==='extension_refresh')return extensionStore.refresh(ctx.signal)
        if(input.operation==='extension_download')return startFileJob('获取官方扩展',id,signal=>extensionStore.download(id,input.extension,signal))
        const run=()=>extensionStore.run(id,input,ctx.signal,ctx.readOnly?'inspiration':'workbench')
        if(['extension_diagnostics','extension_restart','extension_enable','extension_remove'].includes(input.operation))return run()
        return capacity.run('decode',id,ctx.signal,run)
      }
      if(input.operation.startsWith('developer_')){
        if(!ctx.ui&&!projectRead.includes(input.operation))await approvals.request(id,'操作扩展开发工程',input.extension||input.source,ctx.signal)
        return capacity.run('decode',id,ctx.signal,async()=>(await import('./developerStudio')).developerOperation(workspace,id,input,ctx.signal,ctx.readOnly?'inspiration':'workbench'))
      }
      if(input.operation==='model_plan'||input.operation.startsWith('model_preview_')){
        if(input.operation==='model_preview_store'&&!ctx.ui)return deny('PERMISSION','画面回执由手机编辑器生成')
        if(input.operation==='model_preview_apply'){
          if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成当前任务')
          if(!ctx.ui)await approvals.request(id,'应用候选模型',input.path,ctx.signal)
        }
        return capacity.run('decode',id,ctx.signal,()=>modelPlans.operate(id,input))
      }
      if(input.operation==='sound_render')return startFileJob('处理工程声音',id,(signal)=>sounds.perform(id,input,signal))
      if(input.operation.startsWith('sound_'))return capacity.run('decode',id,ctx.signal,()=>sounds.perform(id,input,ctx.signal))
      if(input.operation.startsWith('iris_'))return capacity.run('decode',id,ctx.signal,async()=>(await import('./irisStudio')).irisOperation(workspace,id,input,ctx.signal))
      if(input.operation.startsWith('skin_'))return capacity.run('decode',id,ctx.signal,async()=>(await import('./skins')).skinOperation(workspace,id,input))
      if(input.operation==='release_preflight')return capacity.run('decode',id,ctx.signal,async()=>(await import('./releasePreflight')).releasePreflight(workspace,id,input,ctx.signal))
      if (input.operation.startsWith('building_')) {
        const project = await workspace.project(id)
        if (!['fabric','quilt','forge','neoforge','vanilla'].includes(project.loader)) return deny('PROJECT_SCOPE','建筑场景支持 Java 版项目')
        if (!buildingRead.includes(input.operation) && (workspace.busy || gameBusy())) return deny('TASK_BUSY','请先完成当前重任务')
        return capacity.run('decode',id,ctx.signal,async()=>(await import('./buildingScenes')).mobileBuildingScene(workspace, project, input, ctx.signal))
      }
      if (input.operation.startsWith('server_pack')) {
        if (gameBusy() || reservingBuild || workspace.busy || jobs.busy) return deny('TASK_BUSY', '请先结束当前重任务再核验服务端清单')
        reservingServerWork = true
        try {
          if (input.operation === 'server_pack_export') {
            return await jobs.start('构建服务端包', id, (owner, phase) => {
              phase('正在打包并回读文件与 SHA-256')
              const signal = AbortSignal.any([owner, AbortSignal.timeout(180_000)])
              return serverPack.exportArchive(id, input.revision, signal,
                () => gameServer.exportFabricFiles(signal), file => workspace.artifact(id, file, true))
            })
          }
          const timeLimit = AbortSignal.timeout(40_000)
          const signal = ctx.signal ? AbortSignal.any([ctx.signal, timeLimit]) : timeLimit
          if (input.operation === 'server_pack') return await serverPack.state(id, signal)
          if (input.operation === 'server_pack_deployment') return await serverPack.deploymentPlan(id, signal)
          if (input.operation === 'server_pack_export_estimate') return await serverPack.exportEstimate(id, signal)
          if (input.operation === 'server_pack_preview') return await serverPack.preview(id, input.change, signal)
          return await serverPack.apply(id, { ...input.change, revision: input.revision }, signal)
        } finally { reservingServerWork = false }
      }
      if(input.operation.startsWith('data_pack')){
        const project = await workspace.project(id)
        if (!['fabric','quilt','forge','neoforge'].includes(project.loader)) return deny('PROJECT_SCOPE','数据包工具仅支持 Java 版项目')
        if (!dataPackRead.includes(input.operation) && workspace.busy) return deny('TASK_BUSY','请先等待构建完成')
        if(input.operation==='data_packs'){
          const packs = await listDataPacks(project,{limit:101,countFiles:false})
          return { packs: packs.slice(0,100).map(({files:_count,...pack})=>pack), truncated:packs.length>100 }
        }
        if(input.operation==='data_pack_entries'){
          if(input.root.endsWith('.zip'))return deny('FILE_TYPE','请先解包再查看数据条目')
          const entries = await listDataPackEntries(project,input.root), offset = input.offset ?? 0
          return { entries: entries.slice(offset,offset+50), nextOffset:offset+50<entries.length?offset+50:null }
        }
        if(input.operation==='data_pack_read'){
          if(input.root.endsWith('.zip'))return deny('FILE_TYPE','请先解包再查看数据条目')
          return readDataPackDocument(project,input.root,input.path,dataPackDocumentLimit)
        }
        if(input.operation==='data_pack_save')return writeDataPackDocument(project,{root:input.root,path:input.path,content:input.content,baseline:input.baseline},dataPackDocumentLimit)
        if(input.operation==='data_pack_history')return dataPackHistory(project,input.root,dataPackDocumentLimit)
        if(input.operation==='data_pack_remove')return removeDataPackDocument(project,input.root,input.path,input.baseline,dataPackDocumentLimit)
        if(input.operation==='data_pack_restore')return restoreDataPackHistory(project,input.root,input.historyId,input.baseline,dataPackDocumentLimit)
        if(input.operation==='data_pack_create')return createDataPack(project,input.name,'overrides/datapacks')
        if(input.operation==='data_pack_import')return startFileJob('导入数据包',id,signal=>projectAssets.importDataPackFile(id,input.path,signal))
        if(input.operation==='data_pack_entry'){
          const document = await createDataPackEntry(project,input.root,input.kind,input.namespace,input.entry)
          return { ...document, projectPath: input.root+'/'+document.path }
        }
        const limits = {maxFiles:512,maxBytes:16*1024*1024}
        if(input.operation==='data_pack_validate')return startFileJob('校验数据包',id,async signal=>{
          const value = await validateDataPack(project,input.root,{signal,...limits})
          return { ...value, errors:value.errors.slice(0,30),warnings:value.warnings.slice(0,30),truncated:value.errors.length>30||value.warnings.length>30 }
        })
        if(input.operation==='data_pack_export')return startFileJob('导出数据包',id,async signal=>{
          const space=await fs.statfs(project.path)
          if(space.bavail*space.bsize<128*1024*1024+limits.maxBytes)throw Error('手机可用空间不足，请清理空间后重试')
          const output = await exportDataPack(project,input.root,{signal,...limits})
          return workspace.artifact(id,output.path,true)
        })
      }
      if(['ftb_chapters','ftb_chapter_read','ftb_chapter_generate','ftb_chapter_update'].includes(input.operation)){
        const project=await workspace.project(id)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','FTB 任务书需要 Java 模组加载器的整合包项目')
        const ftb=await import('./ftbChapters')
        if(input.operation==='ftb_chapters'||input.operation==='ftb_chapter_read')return ftb.inspectMobileFtbChapters(project,input.chapterId,ctx.signal)
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        if(input.operation==='ftb_chapter_update')return ftb.updateMobileFtbChapter(project,input.chapterId,input.revision,input.questId,input.questChanges,ctx.signal)
        return ftb.generateMobileFtbChapter(project,input.chapter,ctx.signal)
      }
      if(['ftb_book_backups','ftb_book_backup','ftb_book_save','ftb_book_restore','ftb_backup_remove'].includes(input.operation)){
        const project=await workspace.project(id)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','FTB 任务书需要 Java 模组加载器的整合包项目')
        const ftb=await import('./ftbBookBackups')
        if(input.operation==='ftb_book_backups')return ftb.inspectFtbBookBackups(project,ctx.signal)
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        if(input.operation==='ftb_book_backup')return ftb.backupFtbBook(project,input.revision,ctx.signal)
        if(input.operation==='ftb_book_save')return ftb.saveFtbBookEdits(project,input.revision,input.questEdits,ctx.signal)
        if(input.operation==='ftb_backup_remove')return ftb.removeFtbBookBackup(project,input.snapshotId,ctx.signal)
        return ftb.restoreFtbBook(project,input.snapshotId,input.revision,ctx.signal)
      }
      if(input.operation==='keybinds'||input.operation==='keybind_apply'){
        const project=await workspace.project(id)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','玩家预设需要 Java 整合包项目')
        const keys=await import('../../feature-plugins/modpack-content/src/main/modpackContentService')
        if(input.operation==='keybinds')return keys.readScopedKeybindState(project)
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        return keys.saveScopedKeybindPreset(project,input,ctx.signal)
      }
      if(input.operation.startsWith('player_preset_')){
        const project=await workspace.project(id)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','玩家预设需要 Java 整合包项目')
        const {mobilePlayerPreset}=await import('./playerPreset')
        if(input.operation==='player_preset_inspect')return mobilePlayerPreset(workspace,project,undefined,ctx.signal)
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        return mobilePlayerPreset(workspace,project,input,ctx.signal)
      }
      if(input.operation.startsWith('modpack_optimization_')){
        const project=await workspace.project(id)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','优化档需要 Java 整合包项目')
        const service=await import('./packOptimization')
        if(input.operation==='modpack_optimization_preview')return {profiles:optimizationProfiles,
          preview:await service.previewPackOptimization(workspace,project,input.profileId??'safe-client',ctx.signal)}
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        return input.operation==='modpack_optimization_apply'?service.applyPackOptimization(workspace,project,input,ctx.signal)
          :service.restorePackOptimization(workspace,project,input,ctx.signal)
      }
      if(['item_assets','item_asset_save','item_asset_remove'].includes(input.operation)){
        const project=await workspace.project(id)
        if(project.kind!=='mod'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','物品资源需要 Java 自制模组项目')
        const items=await import('./itemAssets')
        if(input.operation==='item_assets')return items.readMobileItemAssets(project,input.itemId)
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        const before=await transactions.scan(id,ctx.signal)
        return (await transactions.apply(id,input.operation==='item_asset_remove'?'删除物品 '+input.itemId:'保存物品 '+input.itemId,before.revision,ctx.signal,()=>input.operation==='item_asset_remove'?items.removeMobileItemAsset(project,input.itemId,input.itemRevision):items.saveMobileItemAssets(project,{...input,revision:input.itemRevision},ctx.signal))).result
      }
      if(['patchouli_books','patchouli_read','patchouli_save'].includes(input.operation)){
        const project=await workspace.project(id)
        if(project.kind!=='modpack'||!['fabric','quilt','forge','neoforge'].includes(project.loader))return deny('PROJECT_SCOPE','Patchouli 指南书需要 Java 模组加载器的整合包项目')
        if(input.operation==='patchouli_books')return listMobilePatchouliBooks(project,ctx.signal)
        if(input.operation==='patchouli_read')return readMobilePatchouliBook(project,input.bookId,input.locale,input.namespace,ctx.signal)
        if(workspace.busy)return deny('TASK_BUSY','请先等待构建完成')
        return saveMobilePatchouliBook(project,input.book,ctx.signal)
      }
      if(input.operation.startsWith('resource_pack')){
        const project = await workspace.project(id)
        if (!['fabric','quilt','forge','neoforge'].includes(project.loader)) return deny('PROJECT_SCOPE','资源包工具仅支持 Java 版项目')
        if (!resourcePackRead.includes(input.operation) && workspace.busy) return deny('TASK_BUSY','请先等待构建完成')
        if (input.operation==='resource_packs') return withProjectMutation(project.path,async()=>{
          if (ctx.ui) await recoverMobileResourcePackEdits(project)
          return mobileResourcePacks(project)
        })
        if (input.operation==='resource_pack_entries') return withProjectMutation(project.path,()=>mobileResourcePackEntries(project,input.packId,input.offset??0))
        if (input.operation==='resource_pack_read') return withProjectMutation(project.path,()=>mobileReadResourcePack(project,input.packId,input.path))
        if (input.operation==='resource_pack_thumbnail'||input.operation==='resource_pack_model_preview') return capacity.run('decode',id,ctx.signal,()=>withProjectMutation(project.path,async()=>{
          ctx.signal?.throwIfAborted()
          const previews=await import('./resourcePreviews')
          if(input.operation==='resource_pack_thumbnail')return previews.mobileResourceThumbnail(project,input.packId,input.path)
          const preview=await previews.mobileResourceModelPreview(project,input.packId,input.path,ctx.signal)
          if(ctx.ui)return preview
          return {references:preview.references,textures:preview.textures,warnings:preview.warnings,elements:preview.model?.minecraft?.elements.length??0,layers:preview.layers.length}
        }))
        if (input.operation==='resource_pack_create') return withProjectMutation(project.path,()=>mobileCreateResourcePack(project,input))
        if (input.operation==='resource_pack_import') return startFileJob('导入资源包',id,signal=>projectAssets.importResourcePackFile(id,input.path,signal))
        if (input.operation==='resource_pack_validate') return startFileJob('校验资源包',id,signal=>withProjectMutation(project.path,()=>mobileValidateResourcePack(project,input.packId,signal)))
        if (input.operation==='resource_pack_export') return startFileJob('导出资源包',id,signal=>withProjectMutation(project.path,()=>mobileExportResourcePack(workspace,project,input.packId,signal)))
        if (input.operation==='resource_pack_deploy') return startFileJob('部署资源包',id,signal=>mobileDeployResourcePack(project,input.packId,signal))
        if (input.operation==='resource_pack_image_process') return startFileJob('处理资源图片',id,async signal=>(await imageProcessing()).process(project,input,signal))
        if (input.operation==='resource_pack_image_preview') {
          if (!ctx.ui) return deny('PROJECT_SCOPE','图片预览由安卓界面读取，工具可回读任务中的尺寸、透明像素和 SHA-256')
          return capacity.run('decode',id,ctx.signal,async()=>(await imageProcessing()).read(project,input.packId,input.previewId))
        }
        if (input.operation==='resource_pack_image_apply'||input.operation==='resource_pack_image_replace') {
          const target=input.operation==='resource_pack_image_replace'?{baseline:input.baseline}:{to:input.to}
          return (await imageProcessing()).apply(project,input.packId,input.previewId,target,ctx.signal)
        }
        if (input.operation==='resource_pack_history') return mobileResourcePackHistory(project,input.packId)
        if (input.operation==='resource_pack_undo') return undoMobileResourcePack(project,input.packId,input.historyId,ctx.signal)
        if (input.operation==='resource_pack_asset') return editMobileResourcePack(project,{...input,operation:'asset',source:await projectAssets.movable(id,input.source)},ctx.signal)
        if (input.operation==='resource_pack_save') return editMobileResourcePack(project,{...input,operation:'save'},ctx.signal)
        if (input.operation==='resource_pack_model_resize') return editMobileResourcePack(project,{...input,operation:'model_resize'},ctx.signal)
        if (input.operation==='resource_pack_move') return startFileJob('重命名资源',id,signal=>editMobileResourcePack(project,{...input,operation:'move'},signal))
        if (input.operation==='resource_pack_remove') return editMobileResourcePack(project,{...input,operation:'remove'},ctx.signal)
      }
      if(input.operation==='modpack_content')return (await import('./packContent')).mobilePackContent(boundProject,input,ctx.signal)
      if(input.operation.startsWith('modpack_migration_')){
        const service = await import('./packMigration')
        const signal = AbortSignal.any([AbortSignal.timeout(45_000), ...(ctx.signal ? [ctx.signal] : [])])
        if(input.operation==='modpack_migration_preview')return withProjectMutation(boundProject.path,()=>
          service.previewPackMigration(boundProject,input.migrationTarget,signal,projectFiles))
        if(input.operation==='modpack_migration_jar')return service.packMigrationJar(boundProject,input.migrationTarget,input.path,signal)
        if(input.operation==='modpack_migration_versions')return withProjectMutation(boundProject.path,()=>
          service.packMigrationVersions(boundProject,input.migrationTarget,input.path,projectFiles,signal))
        if(input.operation==='modpack_migration_history')return service.packMigrationHistory(workspace,id,signal)
        if(input.operation==='modpack_migration_apply')return startFileJob('创建整合包迁移副本',id,(signal,phase)=>
          service.applyPackMigration(workspace,projectFiles,id,input as Parameters<typeof service.applyPackMigration>[3],signal,phase))
        if(input.operation==='modpack_migration_undo')return startFileJob('撤销整合包迁移',id,signal=>
          service.undoPackMigration(workspace,id,input.targetProjectId,signal))
      }
      if(input.operation==='modpack_script_check'){
        if(boundProject.kind!=='modpack')return deny('PERMISSION','只有整合包可校验 KubeJS 与 CraftTweaker 脚本')
        return capacity.run('decode',id,ctx.signal,async()=>(await import('./packScriptCheck')).checkPackScript(workspace,id,input.path,input.revision,ctx.signal))
      }
      if(input.operation.startsWith('ui_asset_')){
        if(boundProject.kind!=='modpack')return deny('PROJECT_SCOPE','只有整合包项目支持界面资源')
        const service=await import('./packUiAssets')
        if(input.operation==='ui_asset_inspect')return service.inspectPackUiAsset(boundProject,projectFiles,input.path)
        if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成当前重任务')
        if(input.operation==='ui_asset_replace')return startFileJob('替换界面图片',id,signal=>service.replacePackUiImage(boundProject,projectFiles,input.path,input.source,input.sha256,signal))
        if(input.operation==='ui_asset_restore')return startFileJob('恢复界面图片',id,signal=>service.restorePackUiImage(boundProject,projectFiles,input.path,input.snapshotId,input.sha256,signal))
        return startFileJob('导出界面资源',id,signal=>service.exportPackUiAsset(workspace,boundProject,input.path,input.sha256,signal))
      }
      if(input.operation.startsWith('shaderpack_')){
        if(boundProject.kind!=='modpack')return deny('PROJECT_SCOPE','只有整合包项目支持光影包')
        const service=await import('./packShaders')
        if(input.operation==='shaderpack_inspect')return service.inspectMobileShaderpack(boundProject,input.path,ctx.signal)
        if(workspace.busy||gameBusy())return deny('TASK_BUSY','请先完成当前重任务')
        if(input.operation==='shaderpack_import')return startFileJob('导入光影包',id,signal=>service.importMobileShaderpack(workspace,boundProject,input.path,signal))
        if(input.operation==='shaderpack_remove')return startFileJob('移除光影包',id,signal=>service.removeMobileShaderpack(workspace,boundProject,input.path,input.sha256,signal))
        return startFileJob('导出光影包',id,signal=>service.exportMobileShaderpack(workspace,boundProject,input.path,input.sha256,signal))
      }
      if(input.operation.startsWith('pack_world_')){
        if(boundProject.kind!=='modpack')return deny('PROJECT_SCOPE','只有整合包可管理世界副本')
        const service=await import('./packWorlds')
        if(input.operation==='pack_world_preview')return service.previewPackWorld(boundProject,input.path,ctx.signal)
        if(input.operation==='pack_world_inspect')return service.inspectPackWorld(boundProject,input.path,ctx.signal)
        if(workspace.busy||assets.busy||reservingBuild)return deny('TASK_BUSY','请先完成当前重任务')
        if(input.operation==='pack_world_import')return startFileJob('导入世界副本',id,signal=>service.importPackWorld(boundProject,input.path,input.revision,signal))
        return startFileJob('导出世界 ZIP',id,signal=>service.exportPackWorld(workspace,boundProject,input.path,input.revision,signal))
      }
      const lockOperation=modpackLockOperations.find(operation=>operation===input.operation)
      if(lockOperation||input.operation==='modpack_mods_refresh'){
        if(boundProject.kind!=='modpack')return deny('PERMISSION','只有整合包可以对账模组')
        if(workspace.busy||reservingBuild||assets.busy||ctx.ui&&(ai.busy||childAi?.busy))return deny('TASK_BUSY','请先结束当前任务再对账模组')
        if(lockOperation)return startFileJob(modpackLockTitles[lockOperation],id,(signal,phase)=>{
          phase('正在核验来源锁和关联文件')
          return mobilePackLock(boundProject,{operation:lockOperation,revision:input.revision,repairId:input.repairId},signal,jobId=>jobs.read(jobId,id))
        })
        return startFileJob(modpackModsRefreshTitle,id,(signal,phase)=>{
          phase('正在核验磁盘上的 JAR')
          return reconcileModpackModFiles(boundProject,signal)
        })
      }
      if(input.operation==='module_create')return workspace.addModule(id,{name:input.name,namespace:input.namespace,side:input.side})
      if(input.operation==='module_import'){
        if(!ctx.ui)return deny('PROJECT_SCOPE','从其他项目复制源码须在安卓界面选择并确认')
        return startFileJob('导入自制模组',id,(signal,phase)=>projectFiles.copyModule(id,input.sourceProjectId,input.side,signal,phase))
      }
      if(input.operation==='module_side')return workspace.setModuleSide(id,input.namespace,input.side)
      if(['module_remove_preview','module_restore_preview','module_remove','module_restore','module_forget'].includes(input.operation)){
        if(boundProject.kind!=='modpack')return deny('PROJECT_SCOPE','只有整合包支持模块关联')
        const {mobileModuleAssociation}=await import('./moduleAssociations')
        if(input.operation==='module_remove_preview')return mobileModuleAssociation(workspace,serverPack,boundProject,{operation:'remove_preview',namespace:input.namespace},ctx.signal)
        if(input.operation==='module_restore_preview')return mobileModuleAssociation(workspace,serverPack,boundProject,{operation:'restore_preview'},ctx.signal)
        if(workspace.busy||gameBusy()||reservingBuild||reservingServerWork)return deny('TASK_BUSY','请先完成当前重任务')
        if(input.operation==='module_forget'){
          return mobileModuleAssociation(workspace,serverPack,boundProject,{operation:'forget',namespace:input.namespace},ctx.signal)
        }
        const operation=input.operation==='module_restore'?'restore':'remove'
        return startFileJob(operation==='restore'?'恢复模块关联':'移除模块关联',id,signal=>
          mobileModuleAssociation(workspace,serverPack,boundProject,{operation,namespace:input.namespace,revision:input.revision},signal))
      }
      if(['mkdir','move_directory','remove_directory','restore_recycled','purge_recycled'].includes(input.operation)){
        if(workspace.busy||jobs.busy||assets.busy||ctx.ui&&(ai.busy||childAi?.busy))return deny('TASK_BUSY','请先结束当前任务再管理文件')
        if(['restore_recycled','purge_recycled'].includes(input.operation)){
          const entry=await workspace.recycle.read(input.entryId,id);if(entry.kind==='project')return deny('PERMISSION','请在项目回收站管理此记录')
          if(input.operation==='restore_recycled'&&entry.shaderpack)return (await import('./packShaders')).restoreMobileShaderpack(workspace,boundProject,entry.id,input.to)
          return input.operation==='restore_recycled'?projectFiles.restoreRecycled(id,input.entryId,input.to):workspace.recycle.purge(input.entryId,id)
        }
        return projectFiles.directoryOperation(id,input.operation,input.path,input.to,input.revision,ctx.signal)
      }
      if(input.operation==='recycle')return workspace.recycle.info(id)
      if(input.operation==='fabric_migration_preview')return fabricMigration.preview(id,input.target,ctx.signal)
      if(input.operation==='fabric_migration_apply'){
        if(workspace.busy||reservingBuild)return deny('TASK_BUSY','请先结束构建再迁移版本')
        return startFileJob('创建版本迁移副本',id,(signal,phase)=>fabricMigration.apply(id,input.target,input.revision,signal,phase))
      }
      if(input.operation==='directory_info')return projectFiles.directoryInfo(id,input.path,ctx.signal)
      if (input.operation === 'addon_check' || input.operation === 'addon_package') {
        const operation = input.operation === 'addon_check' ? 'check' : 'package'
        return startFileJob(operation === 'check' ? '检查 Add-On' : '打包 Add-On', id, async (signal, phase) =>
          (await import('./addonDelivery')).addonDelivery(workspace, projectFiles, id, operation, signal, phase))
      }
      if(input.operation==='check')return startFileJob('检查项目',id,(signal,phase)=>verification.inspect(id,signal,phase))
      if(input.operation==='scan'){const value=await projectFiles.scan(id);return {files:value.files.length,bytes:value.bytes,scope:'source',excludes:['构建缓存','游戏运行时','会话与账号']}}
      if(input.operation==='archive')return startFileJob('导出项目源码',id,(signal,phase)=>projectFiles.export(id,signal,phase))
      if(input.operation==='link_identity')return {projectId:(await projectFiles.linkOrigin(id))?.projectId??id}
      if(input.operation==='link_archive'){
        if(!ctx.ui)return deny('PERMISSION','请在安卓设备联动中选择要交接的工程和对话')
        return startFileJob('导出工程交接包',id,async(signal,phase)=>projectFiles.exportLink(id,await ai.linkConversations(id,input.conversationIds??[],signal),signal,phase))
      }
      if(input.operation==='link_archive_discard'){
        if(!ctx.ui)return deny('PERMISSION','工程交接暂存由安卓界面管理')
        return workspace.discardLinkArchive(id,input.artifactId)
      }
      if(input.operation==='snapshots')return projectFiles.recoveryInfo(id)
      if(input.operation==='snapshot_compare')return projectFiles.compareSnapshot(id,input.snapshotId,input.offset??0,input.change,input.revision,ctx.signal)
      if(input.operation==='snapshot_compare_file')return projectFiles.compareSnapshotFile(id,input.snapshotId,input.revision,input.path,input.segment??0)
      if(input.operation==='snapshot')return startFileJob('创建恢复点',id,signal=>projectFiles.snapshot(id,input.label||'恢复点',signal))
      if(input.operation==='restore_snapshot')return startFileJob('恢复编辑文件',id,signal=>projectFiles.restore(id,input.snapshotId,signal,input.revision))
      if(input.operation==='remove_snapshot')return projectFiles.removeSnapshot(id,input.snapshotId)
      if(input.operation==='remove_snapshots')return startFileJob('移除恢复点',id,signal=>projectFiles.removeSnapshots(id,input.snapshotIds,signal))
      if(input.operation==='search')return projectFiles.search(id,input.query,input.content)
      if(input.operation==='move')return projectFiles.move(id,input.path,input.to,input.revision)
      if(input.operation==='remove_file')return projectFiles.removeFile(id,input.path,input.revision)
      if(input.operation==='rename')return workspace.rename(id,input.name)
      if(input.operation==='delete'){if(!ctx.ui)return deny('PERMISSION','请在安卓界面确认删除项目');if((ai.busy||childAi?.busy)||assets.busy||jobs.busy||workspace.busy||gameBusy())return deny('TASK_BUSY','请先结束当前操作');return workspace.delete(id)}
      if(input.operation==='recovery_settings'){if(!ctx.ui)return deny('PERMISSION','恢复设置仅可由用户修改');return projectFiles.setAutomatic(id,input.automatic)}
    }
    if(ctx.projectId&&!ctx.readOnly&&!ctx.checkpoint&&action==='write'&&['save','restore','remove_mod'].includes(input.operation)){
      await projectFiles.ensureAutomatic(id);ctx.checkpoint=true
    }
    if(action==='ai'){
      if(importingSkill&&['send','review_interrupted'].includes(input.operation))return deny('TASK_BUSY','请等待 Skill 导入完成')
      return (delegations.owns(id)?childAi!:ai).operate({...input,projectId:id})
    }
    if(action==='images'){
      if(ctx.readOnly&&!['list','read','status','info','provider'].includes(input.operation))return deny('READ_ONLY','灵感台只可读取图片记录')
      return assets.images({...input,projectId:id},Boolean(ctx.ui))
    }
    if(action==='models')return capacity.run('decode',id,ctx.signal,()=>assets.models({...input,projectId:id}))
    if(action==='studio') {
      if(ctx.readOnly && ['note_save','model_create','image_apply'].includes(input.operation)) return deny('READ_ONLY','灵感台会话不能修改项目或笔记')
      const value={...input,projectId:id}
      if(input.operation==='image_draft')return {type:'image-request',prompt:input.prompt,...(input.title?{title:input.title}:{}),requiresConfirmation:true}
      if(input.operation==='notes'&&ctx.readNotes)return {notes:await ctx.readNotes()};if(input.operation==='notes'||input.operation==='note_save')return ai.operate(value)
      if(input.operation==='models'||input.operation==='model_preview'||input.operation==='model_create')return capacity.run('decode',id,ctx.signal,()=>assets.models({...value,operation:input.operation==='models'?'list':input.operation==='model_preview'?'preview':'create'}))
      return assets.images({...value,operation:input.operation==='images'?'list':input.operation==='image'?'read':'apply'},false)
    }
    if (action === 'query') {
      if(input.operation==='work_ledger')return readWorkLedger(workspace,id)
      if(input.operation==='maven_dependency_preview')return previewMavenDependency(workspace,id,input)
      if (input.operation === 'game_server') return gameServer.state(id)
      if (input.operation === 'server_observe') return gameServer.observeWorld(id, input, ctx.signal)
      if (input.operation === 'server_build_artifacts') return gameServer.buildCandidates(id, ctx.signal)
      if (input.operation === 'server_profiles') return { profiles: await gameServer.profiles(id) }
      if (input.operation === 'server_scenario_draft') return { scenario: await gameServer.scenarioDraft(id) }
      if (input.operation === 'server_gametest') return { ...(await gameServer.gameTestPreparation(id)), state: await gameServer.gameTestState(id) }
      if (input.operation === 'server_protocol') return gameServer.protocolState(id)
      if (input.operation === 'server_paper') return gameServer.paperState(id, ctx.signal)
      if (input.operation === 'server_plugin') {
        const project = await workspace.project(id)
        if (project.kind !== 'server-plugin') return deny('PROJECT_SCOPE', '当前项目不是服务端插件')
        return readMobilePluginDescriptor(project)
      }
      if (input.operation === 'project') return workspace.project(id)
      if (input.operation === 'files') return workspace.files(id, input.path, input.offset)
      if (input.operation === 'read') return workspace.read(id, input.path, input.segment)
      if (input.operation === 'asset') {
        const { file: _file, ...asset } = await projectAssets.inspect(id, input.path)
        return asset
      }
      if (input.operation === 'pack') return workspace.pack(id)
      if (input.operation === 'pack_exports') return workspace.packExports(id)
      if (input.operation === 'test_matrix') return testMatrix.state(id)
      if (input.operation === 'ci_workflow') return testMatrix.workflow(id, ctx.signal)
      if (input.operation === 'gitee_preflight') return (await import('./giteePreflight')).giteePreflight(workspace,git,id,ctx.signal)
      if (input.operation === 'modules') return workspace.modules(id)
      if (input.operation === 'item_catalog') return mobileItemCatalog({ ...input, version: input.version ?? boundProject.minecraftVersion })
      if (input.operation === 'item_reference') return (await import('./itemReference')).mobileItemReference(boundProject,input,ctx.signal)
      if (input.operation === 'minecraft_version_sources') {
        const {minecraftVersion, loader} = boundProject
        return {minecraftVersion,loader,mappings:mappingIndexSource(minecraftVersion) ?? null,
          loaderDocs:mappingLoaderDocs(loader,minecraftVersion) ?? null}
      }
      if (input.operation === 'mapping_search' || input.operation === 'mapping_members') {
        const service = await mappingService()
        return input.operation === 'mapping_search' ? service.search(boundProject, input as Parameters<typeof service.search>[1], ctx.signal)
          : service.members(boundProject, input as Parameters<typeof service.members>[1], ctx.signal)
      }
      if (input.operation === 'tasks') return workspace.taskList(id)
      if (input.operation === 'build_preparation') return workspace.buildPreparation(id, input.module)
      if (input.operation === 'java_roles') return mobileJavaRoles(workspace,gameServer,id,()=>projectFiles.freeBytes())
      if (input.operation === 'task_log') return workspace.taskLog(id, input.taskId, input.page ?? 0)
      if (input.operation === 'uploaded_log') return uploadedLogPage(boundProject.path, input, ctx.signal)
      if (input.operation === 'uploaded_jar') return capacity.run('decode',id,ctx.signal,async()=>uploadedJarPage(boundProject.path, input, ctx.signal))
      if (input.operation === 'compare_jars') return capacity.run('decode',id,ctx.signal,async()=>compareUploadedJars(boundProject.path, input, ctx.signal))
      if (input.operation === 'jar_compatibility') return capacity.run('decode',id,ctx.signal,async()=>(await import('./jarCompatibility')).checkJarCompatibility(boundProject.path,input,ctx.signal))
      if (input.operation === 'jar_sources') return capacity.run('decode',id,ctx.signal,async()=>jarDecompile.query(boundProject, input, ctx.signal))
      if (input.operation === 'diagnostics') {
        const { events, ...scope } = taskDiagnostics(workspace, jobs, { ...input, projectId: id })
        const page = input.page ?? 0, offset = page * 20
        return { ...scope, events: events.slice(offset, offset + 20), page, nextPage: offset + 20 < events.length ? page + 1 : null }
      }
      if (input.operation === 'text_reference') {
        const { path, segment, revision, from, to } = input
        return (await workspace.textReference(id, { path, segment, revision, from, to })).reference
      }
    }
    if (action === 'write') {
      if(input.operation==='work_ledger_save')return saveWorkLedger(workspace,id,input.revision,input.entry)
      if(input.operation==='maven_dependency_add')return addMavenDependency(workspace,id,input)
      if (input.operation === 'save') {
        const { path, content, revision, segment } = input
        return segment === undefined ? workspace.save(id, { path, content, revision })
          : workspace.saveSegment(id, { path, content, revision, segment }, ctx.signal)
      }
      if (input.operation === 'restore') return workspace.restore(id, input.path, input.revision)
      if (input.operation === 'export') {
        if (gameBusy()) return deny('TASK_BUSY', '请先结束本地服务端任务')
        return workspace.exportPack(id,{version:input.version,summary:input.summary,requestId:input.requestId,mode:input.mode})
      }
      if (input.operation === 'remove_mod') return workspace.removeMod(id, input.fileName)
    }
    if (action === 'task') {
      if(input.operation==='check')return startFileJob('检查项目',id,(signal,phase)=>verification.inspect(id,signal,phase))
      if(input.operation==='cancel')return workspace.cancel(id,input.taskId)
      if (adoptsJarSources) {
        if (reservingBuild || workspace.busy || researchingJar) return deny('TASK_BUSY', '请先结束当前重任务')
        return startFileJob(jarAdoptionTitle(input.path), id, (signal, phase) =>
          jarDecompile.adopt(workspace, boundProject, input, signal, ctx.ui ? 'user-workspace' : 'ai-action', phase))
      }
      if (decompilesJar) {
        if (reservingBuild || workspace.busy || researchingJar) return deny('TASK_BUSY', '请先结束当前重任务')
        researchingJar = true
        try {
          return await startFileJob(jarDecompileTitle(input.path), id, async (signal, phase) => {
            try { return await jarDecompile.run(id, boundProject.path, input, signal, phase) }
            finally { researchingJar = false }
          })
        } catch (error) { researchingJar = false; throw error }
      }
      if (researchingJar) return deny('TASK_BUSY', '请先结束 JAR 反编译任务')
      if (gameBusy() || reservingBuild) return deny('TASK_BUSY', '请先停止本地服务端或等待准备完成')
      reservingBuild = true
      try {
        if (input.operation === 'preflight') return await workspace.build(id, true, 'preflight', input.module)
        return input.operation === 'test' ? await workspace.build(id,input.offline,'test')
          : await workspace.build(id, input.offline, 'build', input.module)
      } finally { reservingBuild = false }
    }
    return deny('ACTION', '未实现的操作')
  }
  const json = (response: http.ServerResponse, status: number, body: unknown) => {
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(body))
  }
  const body = async (request: http.IncomingMessage, max: number) => {
    const chunks: Buffer[] = []; let size = 0
    for await (const chunk of request) { size += chunk.length; if (size > max) deny('BODY_LIMIT', '文件或请求超过容量限制'); chunks.push(chunk) }
    return Buffer.concat(chunks)
  }
  const server = http.createServer(async (request, response) => {
    try {
      if (request.headers.origin) return deny('ORIGIN', '不接受网页跨域访问')
      const requestAbort=new AbortController();response.once('close',()=>{if(!response.writableEnded)requestAbort.abort(Error('调用已断开'))})
      const auth = await context(request)
      const ctx = { ...auth, signal: auth.signal ? AbortSignal.any([auth.signal, requestAbort.signal]) : requestAbort.signal }
      const url = new URL(request.url || '/', 'http://127.0.0.1')
      if(request.method==='POST'&&url.pathname==='/internal/provider-credentials'){
        if(!ctx.ui||!nativeProvider)return deny('PERMISSION','来源凭据需要本机管理')
        const value=JSON.parse((await body(request,32*1024)).toString('utf8'))
        if(typeof value.key!=='string'||value.key.length>4096||value.invalid!==undefined&&typeof value.invalid!=='boolean')return deny('INVALID_INPUT','来源凭据格式无效')
        modDownloads.syncNativeProvider({key:value.key,invalid:value.invalid===true});dependencies.clearProviderCache()
        return json(response,200,{updated:true})
      }
      if (request.method === 'GET' && url.pathname === '/health') return json(response, 200, {
        version: MOBILE_VERSION, node: process.version, platform: process.platform, java: Boolean(process.env.PREFIX), connected: true,
        ...(ctx.ui ? { activity: { build: workspace.busy || reservingBuild, job: jobs.busy, server: gameBusy(), ai: (ai.busy||childAi?.busy), assets: assets.busy } } : {})
      })
      if (request.method === 'POST' && url.pathname === '/server-core') {
        if (!ctx.ui) return deny('PERMISSION', '服务端核心导入只接受安卓界面请求')
        if (gameBusy() || reservingBuild || workspace.busy || jobs.busy) return deny('TASK_BUSY', '请先结束当前重任务')
        reservingServerWork = true
        try {
          const id = url.searchParams.get('projectId') || ''
          const name = url.searchParams.get('name') || 'server.jar'
          return json(response, 200, await gameServer.importCore(id, { name, stream: request }, ctx.signal))
        } finally { reservingServerWork = false }
      }
      if (request.method === 'GET' && url.pathname.startsWith('/artifact/')) {
        if (clearingCache === 'exports') return deny('TASK_BUSY','正在清理导出缓存')
        readingArtifacts++
        response.once('close', () => { readingArtifacts-- })
        const { artifact, file } = await workspace.artifactFile(url.pathname.slice('/artifact/'.length), ctx.projectId)
        if(url.searchParams.get('metadata')==='1')return json(response,200,artifact)
        response.writeHead(200, { 'Content-Type': artifact.name.endsWith('.mrpack') ? 'application/x-modrinth-modpack+zip' : artifact.name.endsWith('.zip')?'application/zip':artifact.name.endsWith('.json')?'application/json':artifact.name.endsWith('.png')?'image/png':artifact.name.endsWith('.jar')?'application/java-archive':'application/octet-stream', 'Content-Length': artifact.size, 'X-Artifact-Name': artifact.name, 'Cache-Control': 'no-store' })
        createReadStream(file).on('error', () => response.destroy()).pipe(response); return
      }
      if (request.method === 'POST' && url.pathname === '/upload') {
        if (ctx.readOnly) return deny('READ_ONLY', '当前会话只读')
        if(!allowsTurnTool(ctx.capabilities,'write','save'))return deny('PERMISSION','用户未为本轮开放文件写入')
        const id = url.searchParams.get('projectId') || ''
        if (ctx.projectId && ctx.projectId !== id) return deny('PROJECT_SCOPE', '不能导入到其他项目')
        const name=url.searchParams.get('name')||'',expected=url.searchParams.get('sha256'),bytes=await body(request,64*1024*1024)
        if(expected===null)return json(response,200,await workspace.importMod(id,name,bytes))
        const snapshot=await transactions.scan(id,ctx.signal)
        const applied=await transactions.apply(id,'核对并导入手动下载的模组',snapshot.revision,ctx.signal,()=>workspace.importMod(id,name,bytes,expected))
        return json(response,200,applied.result)
      }
      if(request.method==='POST'&&url.pathname==='/import-project'){
        if(!ctx.ui)return deny('PERMISSION','完整项目导入只接受安卓界面请求')
        if(clearingCache==='transfers')return deny('TASK_BUSY','正在清理导入暂存')
        incomingArchives++
        try{return json(response,200,await projectFiles.receive(request,url.searchParams.get('name')||'project.zip'))}
        finally{incomingArchives--}
      }
      if(request.method==='POST'&&url.pathname==='/skill-import'){
        if(!ctx.ui)return deny('PERMISSION','Skill 导入只接受安卓设置请求')
        if((ai.busy||childAi?.busy)||importingSkill)return deny('TASK_BUSY','请先结束当前 AI 或 Skill 导入')
        importingSkill=true
        try{
          if(await projectFiles.freeBytes()<64*1024*1024)return deny('FILE_LIMIT','可用空间不足以安全导入 Skill')
          const bytes=await body(request,skillImportTransportBytes)
          return json(response,200,await importMobileSkill(skills.users,options.root,bytes,url.searchParams.get('name')||'',url.searchParams.get('kind')||'',ctx.signal))
        }finally{importingSkill=false}
      }
      if(request.method==='POST'&&url.pathname==='/sound-folder'){
        if(!ctx.ui)return deny('PERMISSION','声音文件夹导入需要从手机选择目录')
        const id=url.searchParams.get('projectId')||''
        return json(response,200,await capacity.run('decode',id,ctx.signal,async()=>sounds.importFolder(id,url.searchParams.get('name')||'',await body(request,17*1024*1024),ctx.signal)))
      }
      if (url.pathname === '/project-asset') {
        if (!ctx.ui) return deny('PERMISSION', '文件导入和图片预览仅接受安卓界面请求')
        const id = url.searchParams.get('projectId') || ''
        if (request.method === 'GET') {
          const asset = await projectAssets.inspect(id, url.searchParams.get('path') || '')
          if (!asset.previewable) return deny('FILE_LIMIT', '此文件超出图片预览范围')
          response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': asset.size, 'Cache-Control': 'no-store' })
          const stream = createReadStream(asset.file, { end: asset.size - 1 })
          response.once('close', () => stream.destroy())
          stream.on('error', () => response.destroy()).pipe(response)
          return
        }
        if (request.method === 'POST') {
          const ticket = url.searchParams.get('ticket')
          if (ticket) {
            const bytes = url.searchParams.get('bytes') || ''
            if (!/^\d{1,8}$/.test(bytes)) return deny('VALIDATION', '文件大小无效')
            return json(response, 200, await projectAssets.finish(ticket, Number(bytes), ctx.signal))
          }
          return json(response, 200, await projectAssets.stage(request, id, url.searchParams.get('directory') || '', url.searchParams.get('name') || '', ctx.signal, url.searchParams.get('dataPack') === '1', url.searchParams.get('resourcePack') === '1', url.searchParams.get('resourceAsset') || undefined, url.searchParams.get('shaderPack') === '1'))
        }
      }
      if (request.method !== 'POST' || !['/rpc', '/tool'].includes(url.pathname)) return json(response, 404, { error: { code: 'NOT_FOUND', message: '接口不存在' } })
      const value = JSON.parse((await body(request, 8 * 1024 * 1024)).toString('utf8'))
      if (url.pathname === '/tool') {
        const canUseExtension=Boolean(ctx.projectId)&&allowsTurnTool(ctx.capabilities,'project','extension_inspect')&&allowsAnalysis(ctx.features,'project','extension_inspect')
        const surface=ctx.readOnly?'inspiration':'workbench'
        if (value.action === 'feature_plugin_availability'){
          const extra=canUseExtension?await extensionStore.discover(surface):[]
          return json(response,200,{tools:[...sessionTools(ctx),...extra],ownedTools:[...mobileTools,...extra].map(t=>t.name),imageStudio:false})
        }
        if (value.action === 'mcp_probe') return json(response, 200, { ok:true, marker:'modmind-mcp-ready-v1', ready: true, platform: 'android', projectId: ctx.projectId, readOnly: ctx.readOnly, version: MOBILE_VERSION })
        if (value.action === 'project_info') return json(response, 200, ctx.projectId ? await workspace.project(ctx.projectId) : { projects: (await workspace.list()).projects })
        if (value.action !== 'feature_tool_call') return deny('ACTION', '工具尚未迁移到安卓')
        const tool = value.input?.tool as string
        if(typeof tool==='string'&&tool.startsWith('modmind_ext_')){
          if(!canUseExtension)return deny('PERMISSION','本次会话未开放独立扩展工具')
          return json(response,200,await capacity.run('decode',ctx.projectId!,ctx.signal,()=>extensionStore.invoke(ctx.projectId!,surface,tool,value.input.input??{},ctx.signal)))
        }
        if (!Object.hasOwn(mobileToolAction,tool)) return deny('ACTION', '未知的安卓工具')
        const action=mobileToolAction[tool]
        return json(response, 200, await dispatch(action, value.input.input || {}, ctx))
      }
      return json(response, 200, await dispatch(value.action, value.input || {}, ctx))
    } catch (error) {
      const failure = error as Error & { code?: string }
      const code = failure.code || 'FAILED'
      json(response, code === 'AUTH' ? 401 : ['READ_ONLY', 'PROJECT_SCOPE', 'PERMISSION', 'ORIGIN'].includes(code) ? 403 : code === 'CONFLICT' ? 409 : 400, { error: { code, message: failure.message } })
    }
  })
  server.requestTimeout = 120000; server.headersTimeout = 15000
  const closeRuntime = () => {
    ai.cancelTitleRequests()
    return Promise.allSettled([assets.close(),delegations.close(),ai.close(),jobs.close(),gameServer.dispose(), workspace.shutdownBuilds(), jarDecompile.dispose(),downloads.close()]).then(results => {
      if (results.some(result => result.status === 'rejected')) throw Error('本地进程清理未完成')
    })
  }
  server.once('close', () => { void closeRuntime().catch(error => console.error(error.message)) })
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port || 19084, '127.0.0.1', resolve) })
  return { server, workspace, dispatch,projectFiles,jobs,settings,skills,gameServer,closeRuntime }
}

if (process.env.MODMIND_MOBILE_BOOT === '1') {
  const root = process.env.MODMIND_MOBILE_HOME || path.join(process.env.HOME!, '.modmind-mobile')
  const config = JSON.parse(await fs.readFile(path.join(root, 'runtime.json'), 'utf8'))
  let nativeProvider:import('./modDownloads').NativeProvider|undefined
  let documentSecret:Buffer|undefined=process.platform==='android'?Buffer.alloc(0):undefined
  if(process.env.MODMIND_PROVIDER_PIPE==='1'){
    const chunks:Buffer[]=[];let size=0
    for await(const chunk of process.stdin){size+=chunk.length;if(size>32768)throw Error('来源凭据超出容量');chunks.push(Buffer.from(chunk))}
    const value=JSON.parse(Buffer.concat(chunks).toString('utf8'))
    if(typeof value.key!=='string'||value.key.length>4096)throw Error('来源凭据格式无效')
    nativeProvider={key:value.key,invalid:value.invalid===true}
    documentSecret=Buffer.from(typeof value.documents==='string'?value.documents:'','base64')
    chunks.forEach(bytes=>bytes.fill(0))
  }
  const { server, closeRuntime } = await startMobileServer({ root, runtime: path.join(root, 'runtime'), gradleHome: config.gradleHome, token: config.token, port: config.port || 19086 },nativeProvider,documentSecret)
  const shutdown = () => {
    server.close()
    void closeRuntime().then(() => process.exit(), error => {
      console.error(error.message)
      process.exit(1)
    })
  }
  process.once('SIGTERM', shutdown)
  process.once('SIGINT', shutdown)
  console.log('ModMind 安卓本地服务已就绪 ' + MOBILE_VERSION)
}
