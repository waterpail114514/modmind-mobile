import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {parse} from 'yaml'
import {UserSkillStore,readSkillResource} from '../../src/main/userSkillStore'
import type {MobileSettings} from './preferences'
import {mobilePluginTarget} from '../shared/serverPlugin'
const core=['minecraft-mod-development','minecraft-build-repair','minecraft-content-assets','minecraft-modpack-authoring','minecraft-server-plugin-development','modmind-image-assets','modmind-blockbench-modeling','modmind-inspiration']
export class MobileSkills{
  private bundle:any
  readonly users:UserSkillStore
  constructor(private root:string,private runtime:string,private settings:MobileSettings){this.users=new UserSkillStore(path.join(root,'user-skills'))}
  async initialize(){this.bundle=JSON.parse(await fs.readFile(path.join(this.runtime,'desktop-ai.json'),'utf8'))}
  private description(content:string){return parse(/^---\r?\n([\s\S]*?)\r?\n---/.exec(content)?.[1]||'')?.description||''}
  private studio(kind:string,surface:string,loader='fabric',version='1.21.1',name=''){
    const base=this.bundle.studios[kind][surface==='inspiration'?'inspiration':'workbench'],variant=base.variants?.find((v:any)=>v.loaders?.includes(loader))
    const target=kind==='server-plugin' ? mobilePluginTarget(loader,version) : undefined
    return {...base,skills:variant?.skills||base.skills,instructions:[base.instructions,variant?.instructions].filter(Boolean).join('\n\n').replaceAll('{{loader}}',loader).replaceAll('{{version}}',version).replaceAll('{{name}}',name).replaceAll('{{apiVersion}}',target?.apiVersion ?? version).replaceAll('{{javaVersion}}',String(target?.javaVersion ?? 21))}
  }
  async list(kind='mod',surface='workspace',management=false,loader='fabric'){
    const names=this.studio(kind,surface,loader).skills as string[]
    const builtin=this.bundle.prompts.routes.map(([name,when]:string[])=>{
      const content=this.bundle.files[name+'/SKILL.md'];return {name,description:when||this.description(content),revision:createHash('sha256').update(content).digest('hex'),builtin:true,enabled:core.includes(name)&&(names.includes(name)||surface==='inspiration'&&name==='modmind-inspiration'),available:core.includes(name),reason:core.includes(name)?'':'相关手机业务尚未支持或按约定暂缓'}
    })
    const user=(await this.users.list()).map(s=>({...s,builtin:false,available:true}))
    return {skills:management?[...builtin,...user]:[...builtin,...user].filter(s=>s.enabled),sourceHash:this.bundle.sha256}
  }
  async read(name:string,relative='SKILL.md',kind='mod',surface='workspace',management=false,loader='fabric'){
    if(!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)||name.length>64||relative.includes('\\')||relative.split('/').some(s=>!s||s==='.'||s==='..'||s.includes(':'))||path.isAbsolute(relative))throw Error('Skill 路径无效')
    const entry=(await this.list(kind,surface,management,loader)).skills.find((s:any)=>s.name===name)
    if(!entry)throw Error('该 Skill 未在当前模式启用')
    if(entry.builtin){const content=this.bundle.files[name+'/'+relative];if(typeof content!=='string')throw Error('Skill 资源不存在');return {...entry,path:relative,content,adaptation:this.adapter()}}
    return {...entry,...await readSkillResource(path.join(this.root,'user-skills'),name,relative),adaptation:this.adapter()}
  }
  adapter(){return `手机执行适配：当前规则和权限以本次发现的 modmind_mobile_* MCP 为准，桌面原文和历史消息仅供参考。用 mobile_query 的 files、read 及 mobile_project 的 search 查文件，用 mobile_write/save 携带 revision 保存。用 mobile_query 的 project 和 test_matrix 确认当前项目的支持范围；用 mobile_query/tasks 或 mobile_job/status 回读任务。支持的本地专用服务端配置和结果从 mobile_query 的 server_profiles 和 game_server 查询，启动和执行服从用户确认及当前会话权限。编译、JUnit、服务端场景与客户端渲染各自需要独立证据。图片通过 studio/image_draft 准备确认卡；模型以 studio/model_create、studio/model_preview 与文本编辑为限。发现的工具和实际结果决定可报告的能力。灵感台只读，回复正文使用普通 Markdown；提示词、问题、建议、知识候选用 modmind_mobile_inspiration（operation=submit，内容放入 submission）提交，手机按本轮选择保存知识并显示实际回执。Skills 不授予权限。`}
  async prompt(project:any,surface:string,model=''){
    const b=this.bundle,preferences=this.settings.read(),list=await this.list(project.kind,surface,false,project.loader)
    const studio=this.studio(project.kind,surface,project.loader,project.minecraftVersion,project.name)
    const pluginRules=project.kind==='server-plugin' ? '\n服务端插件按当前目标支持 Paper、Spigot、Folia 和 Velocity。Velocity 使用代理 API 版本；注解生成的 velocity-plugin.json 与入口字节码在构建 JAR 中核对。先用 mobile_query/server_plugin 回读描述、API 与源码路径。mobile_task/preflight 解析依赖并实际编译源码，mobile_task/build 生成并核对插件 JAR，query/task_log 回读定位。Paper 项目可按需准备固定核心，query/server_paper 查看可运行的当前构建产物。仅运行用户确认的单条已声明命令，读取任务和实际回执。Spigot 核心运行需另行验收。' : ''
    const desktop=b.prompts.protection+'\n\n'+(surface==='inspiration'?`你处于灵感台讨论与研究模式，不得修改源码、安装依赖、构建或测试。\n${studio.instructions}\n${b.files['modmind-inspiration/SKILL.md']}`:[b.prompts.request,b.prompts.beginner,b.prompts.workflow,b.prompts.skillPolicy,b.prompts.replyImages,b.prompts.replyModels,studio.instructions].join('\n\n'))
    return desktop+'\n\n'+b.prompts.identities[surface].replaceAll('MODMIND_MODEL_PLACEHOLDER',model)+'\n\n'+`手机覆盖规则（共享规则指纹 ${b.sha256}）：\n${this.adapter()}${pluginRules}\n当前项目：${project.name}，${project.kind}，${project.loader} ${project.minecraftVersion}。先读取已有项目，保持当前版本及加载器。支持的本机构建使用 offline=${preferences.offlineBuild} 默认值；需要下载时遵循用户意图和工具审批。`+'\n\n可按需读取的 Skills（使用 modmind_mobile_skills list/read，path为skill内相对路径，通常只需最贴近任务的一项）：\n'+JSON.stringify(list.skills.map((s:any)=>({name:s.name,description:s.description,revision:s.revision})))+'\n\n用户补充提示词（不改变工具与项目权限）：\n'+(surface==='inspiration'?preferences.inspirationPrompt:preferences.workspacePrompt)
  }
  defaults(){return {prompts:this.bundle.prompts,sourceHash:this.bundle.sha256,source:'ModMind 共享工作台规则',sourceFormat:this.bundle.format,adaptation:this.adapter()}}
}
