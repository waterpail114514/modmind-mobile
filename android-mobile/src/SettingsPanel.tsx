import {BackdropSettings} from './Backdrop'
import ContributionPreview from './ContributionPreview'
import AppUpdatePanel from './AppUpdatePanel'
import {motion,useIsPresent} from 'motion/react'
import {useMobileMotion,mobileEase} from './motion'
import {lazy,Suspense,useEffect,useLayoutEffect,useRef,useState} from 'react'
import {ArrowLeft,ChevronRight,Plus,Search,X,UserRound,Palette,MessageSquare,BookOpen,Wrench,HardDrive,Cloud,Info,Laptop,Monitor,Trash2} from 'lucide-react'
import {rpc,native} from './bridge'
import {themePresets} from '../../src/shared/appTheme'
import {aboutCredits} from '../../src/shared/aboutCredits'
import type {ToolLayoutEntry, WorkspaceMode} from './toolLayout'
import {mobileSettingBoundaries,type MobilePreferences} from '../shared/settings'
import {size} from './jobs'
import {useConfirmDialog} from '../../src/renderer/src/components/InteractionDialogs'
const AccountPanel=lazy(()=>import('./AccountPanel'))
const LinkStorage=lazy(()=>import('./LinkStorage'))
const ToolLayoutSettings=lazy(()=>import('./ToolLayoutSettings'))
const LicenseReader=lazy(()=>import('./LicenseReader'))
const icons:Record<string,typeof UserRound>={account:UserRound,appearance:Palette,prompts:MessageSquare,skills:BookOpen,build:Wrench,storage:HardDrive,cloud:Cloud,about:Info,tools:Monitor,boundaries:Monitor,devices:Laptop,recycle:Trash2,guide:BookOpen}
const errorText=(e:unknown)=>e instanceof Error?e.message:String(e)
const cacheLabels={gradle:'Gradle 与依赖缓存',maven:'Maven 与依赖缓存',exports:'导出产物',transfers:'导入暂存',gameServer:'本地服务端核心',jarSources:'JAR 反编译组件与源码缓存'}
const cacheDescriptions={
  gradle:'下次构建可能需要重新下载依赖。',
  maven:'下次 Maven 构建需要重新准备组件和依赖，已生成的 JAR 会保留。',
  exports:'应用内已生成的导出产物将移除，已另存的文件会保留。',
  transfers:'未完成的导入暂存将移除，已导入项目会保留。',
  gameServer:'下次运行需要重新准备服务端核心。',
  jarSources:'下次反编译需要重新准备 Vineflower，原始 JAR 会保留。'
}
export type SettingsShortcut='devices'|'recycle'|'guide'
const isShortcut=(id:string):id is SettingsShortcut=>id==='devices'||id==='recycle'||id==='guide'
type CacheTarget=keyof typeof cacheLabels
type StorageOverview={availableBytes:number;entries:{id:CacheTarget;bytes:number}[]}
export default function SettingsPanel({initial='root',surface='workspace',toolLayout,onToolLayout,workspaceMode,onWorkspaceMode,onSaved,onOpenShortcut,close}:{initial?:string;surface?:'workspace'|'inspiration';toolLayout:ToolLayoutEntry[];workspaceMode:WorkspaceMode;onWorkspaceMode(value:WorkspaceMode):void;onToolLayout(value:ToolLayoutEntry[]):void;onSaved(value:MobilePreferences):void;onOpenShortcut(value:SettingsShortcut):void;close():void}){
  const confirm=useConfirmDialog()
  const scroll=useRef<HTMLDivElement>(null),positions=useRef<Record<string,number>>({})
  const [screen,setScreen]=useState(initial),[settings,setSettings]=useState<any>(),[error,setError]=useState(''),[feedback,setFeedback]=useState(''),[busy,setBusy]=useState(false),[query,setQuery]=useState('')
  const [account,setAccount]=useState<any>()
  const [showAllSkills,setShowAllSkills]=useState(false)
  const [diagnosticHours,setDiagnosticHours]=useState(24)
  const [skills,setSkills]=useState<any[]>([]),[skill,setSkill]=useState<any>(),[content,setContent]=useState(''),[defaults,setDefaults]=useState<any>(),[storage,setStorage]=useState<StorageOverview>()
  const [skillImport,setSkillImport]=useState<{name:string;sha256:string;files:number}>()
  const load=async()=>{const value=await rpc<any>('settings',{operation:'read'});setSettings(value);return value}
  useEffect(()=>{void rpc('account',{operation:'status'}).then(setAccount).catch(()=>{});void load().catch(e=>setError(errorText(e)))},[screen==='root'])
  const act=async(fn:()=>Promise<void>)=>{setError('');setFeedback('');setBusy(true);try{await fn()}catch(e){setError(errorText(e))}finally{setBusy(false)}}
  const save=(patch:Partial<MobilePreferences>)=>act(async()=>{const value=await rpc<any>('settings',{operation:'save',patch,revision:settings.revision});setSettings(value);onSaved(value);setFeedback('已保存')})
  const loadSkills=async()=>{const value=await rpc<any>('skills',{operation:'list'});setSkills(value.skills)}
  useEffect(()=>{setError('');setFeedback('');void load().catch(e=>setError(errorText(e)));if(screen==='skills')void loadSkills().catch(e=>setError(errorText(e)));if(screen==='prompts')void rpc('settings',{operation:'defaults'}).then(setDefaults).catch(e=>setError(errorText(e)));if(screen==='storage')void rpc<StorageOverview>('settings',{operation:'storage'}).then(setStorage).catch(e=>setError(errorText(e)))},[screen])
  const openSkill=async(name:string)=>act(async()=>{const value=await rpc<any>('skills',{operation:'read',name});setSkillImport(undefined);setSkill(value);setContent(value.content);setScreen('skill')})
  const importSkill=(method:'pickSkillFile'|'pickSkillFolder')=>act(async()=>{
    const result=await native<{skill?:{name:string};source?:{name:string;sha256:string};files:number}>(method)
    if(!result.skill||!result.source)return
    const value=await rpc<any>('skills',{operation:'read',name:result.skill.name})
    setSkill(value);setContent(value.content);setSkillImport({...result.source,files:result.files});setScreen('skill')
  })
  const groups=[['account','账号、额度与模型','模型 思考 fast 上下文 线路 API'],['cloud','云空间','云盘 充值 钱包 续期 扩容 下载 私有空间 托管备份'],['appearance','外观与使用','深色 主题 字体 通知'],['tools','项目工具布局','排序 隐藏 分组 项目工具 工作区模式 简洁 专业'],['prompts','系统提示词','工作台 灵感台 指令 规则'],['skills','Skills','技能 自定义 领域'],['build','开发与构建','JDK Gradle 内存 离线 下载 代理 审批 Minecraft EULA 许可'],['storage','存储与缓存','大小 清理 Gradle'],['about','关于与诊断','版本 许可证 日志 作者 制作人 贡献者'],['boundaries','桌面设置对照','远程 插件 托盘 java 功能'],['devices','设备联动','电脑 连接 配对 工程交接'],['recycle','项目回收站','恢复 删除'],['guide','制作指南','新建 模组 整合包 插件']]
  const title=screen==='skill'?(skill?.name||'新建 Skill'):screen==='licenses'?'开源许可':groups.find(g=>g[0]===screen)?.[1]||'设置'
  useEffect(()=>{window.__modmindSettingsBack=()=>{if(screen==='root')return false;goBack();return true};return()=>{delete window.__modmindSettingsBack}},[screen,content,skill])
  useLayoutEffect(()=>{if(scroll.current)scroll.current.scrollTop=positions.current[screen]||0},[screen])
  const goBack=()=>{void(async()=>{if(document.querySelector('[data-settings-dirty="true"]')&&!await confirm.confirm({title:'放弃尚未保存的修改？',message:'已保存的设置会保留。',confirmLabel:'放弃修改'}))return;setScreen(screen==='licenses'?'about':'root')})()}
  const renderLink=([id,label]:string[])=>{const Icon=icons[id];return <button key={id} aria-label={label} className={'settings-link settings-home-link '+(id==='account'?'settings-account-link':'')} onClick={()=>isShortcut(id)?onOpenShortcut(id):setScreen(id)}><span className="settings-nav-icon"><Icon size={20} strokeWidth={1.7}/></span><span className="settings-nav-copy"><span>{label}</span>{id==='account'?<small>{account?.connected?(account.username+' · '+account.preferences.model):'登录账号或连接自己的 API'}</small>:null}</span><ChevronRight size={17}/></button>}
  return <section className={'settings-page settings-screen-'+screen}><header className="settings-title">{screen!=='root'?<button className="icon-button" aria-label="返回设置" onClick={goBack}><ArrowLeft size={21}/></button>:null}<h2>{title}</h2><span className="save-feedback" role="status">{feedback}</span><button className="icon-button" aria-label="关闭设置" onClick={close}><X size={21}/></button></header><div className="panel-scroll" ref={scroll} onScroll={e=>{positions.current[screen]=e.currentTarget.scrollTop}}>
    <SettingsMotion key={screen}>
    {error?<p className="inline-error" role="alert">{error}</p>:null}
    {!settings?<p>正在读取设置</p>:screen==='root'?<><label className="drawer-search settings-search"><Search size={17}/><input aria-label="搜索设置" placeholder="搜索设置" value={query} onChange={e=>setQuery(e.target.value)}/></label>{query?<div className="settings-group">{groups.filter(g=>g.join(' ').toLowerCase().includes(query.toLowerCase())).map(renderLink)}{!groups.some(g=>g.join(' ').toLowerCase().includes(query.toLowerCase()))?<p className="settings-empty">没有匹配的设置</p>:null}</div>:<><div className="settings-group">{groups.filter(g=>['account','cloud','devices'].includes(g[0])).map(renderLink)}</div>{[['通用',['appearance']],['项目',['tools','recycle','guide']],['AI 创作',['prompts','skills']],['开发与维护',['build','storage']],['其他',['about','boundaries']]].map(([label,ids])=><section className="settings-home-group" key={label as string}><h3>{label}</h3><div className="settings-group">{groups.filter(g=>(ids as string[]).includes(g[0])).map(renderLink)}</div></section>)}</>}</>:
    screen==='account'?<Suspense fallback={<p>正在读取模型</p>}><AccountPanel close={()=>{}} initialScope={initial==='account'?surface:'settings'}/></Suspense>:
    screen==='cloud'?<Suspense fallback={<p>正在读取云空间</p>}><LinkStorage onConnect={()=>onOpenShortcut('devices')}/></Suspense>:
    screen==='appearance'?<><BackdropSettings/><label className="field">主题<select aria-label="主题模式" value={settings.theme} onChange={e=>void save({theme:e.target.value as any})}><option value="system">跟随系统</option><option value="light">浅色</option><option value="dark">深色</option></select></label><label className="field">配色<select aria-label="主题配色" value={settings.themePreset} onChange={e=>void save({themePreset:e.target.value})}>{themePresets.map(t=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label><label className="field">字号 · {settings.fontScale}%<input aria-label="字号" type="range" min={80} max={125} step={5} value={settings.fontScale} onChange={e=>setSettings({...settings,fontScale:Number(e.target.value)})} onPointerUp={()=>void save({fontScale:settings.fontScale})} onKeyUp={()=>void save({fontScale:settings.fontScale})}/></label>{(['light','dark'] as const).map(mode=><div className="setting-row" key={mode}><label>{mode==='light'?'浅色':'深色'}强调色<input type="color" aria-label={mode+'强调色'} value={settings.customThemeColors?.[mode]?.accent||'#1e5a60'} onChange={e=>{void save({customThemeColors:{...settings.customThemeColors,[mode]:{canvas:settings.customThemeColors?.[mode]?.canvas||(mode==='light'?'#eceef0':'#282d32'),accent:e.target.value}}})}}/></label></div>)}<label className="setting-row"><span>执行时展开思考概要</span><input type="checkbox" checked={settings.reasoningExpanded} onChange={e=>void save({reasoningExpanded:e.target.checked})}/></label><label className="setting-row"><span>任务结果通知</span><input type="checkbox" checked={settings.notificationsEnabled} onChange={e=>{const enabled=e.target.checked;void act(async()=>{if(enabled){const permission=await native<any>('notificationPermission');if(!permission.allowed)throw Error('通知权限未开启，可稍后在系统设置允许');}await save({notificationsEnabled:enabled})})}}/></label></>:
    screen==='prompts'?<><p className="muted">桌面规则随应用同步。补充提示词从下一轮生效。</p>{(['workspace','inspiration'] as const).map(surface=><PromptEditor key={surface} title={surface==='workspace'?'工作台':'灵感台'} value={settings[surface+'Prompt']} busy={busy} save={text=>save({[surface+'Prompt']:text})}/>)}{defaults?<details><summary>查看桌面原始规则</summary><p className="muted">{defaults.source} · 格式 {defaults.sourceFormat}</p><code className="settings-source">SHA-256 {defaults.sourceHash}</code><pre className="settings-source">{Object.entries(defaults.prompts).filter(([k])=>k!=='routes').map(([k,v])=>k+'\n'+v).join('\n\n')}</pre></details>:null}</>:
    screen==='skills'?<><div className="settings-group"><button className="settings-link" disabled={busy} onClick={()=>void importSkill('pickSkillFile')}>导入 Skill ZIP 或 SKILL.md</button><button className="settings-link" disabled={busy} onClick={()=>void importSkill('pickSkillFolder')}>导入 Skill 文件夹</button></div><button className="settings-link" onClick={()=>{setSkillImport(undefined);setSkill({builtin:false,content:''});setContent('---\nname: my-skill\ndescription: 描述适用的任务\n---\n\n');setScreen('skill')}}><span><Plus size={17}/>新建或粘贴 Skill</span></button>{skills.filter(s=>showAllSkills||s.available).map(s=><div className="skill-setting" key={s.name}><button onClick={()=>void openSkill(s.name)}><strong>{s.name}</strong><span>{s.description}</span>{!s.available?<small>{s.reason}</small>:null}</button>{s.builtin?<span className="muted">{s.available?'内置':'待支持'}</span>:<input aria-label={'启用 '+s.name} type="checkbox" checked={s.enabled} disabled={busy} onChange={e=>void act(async()=>{await rpc('skills',{operation:'enable',name:s.name,enabled:e.target.checked});await loadSkills()})}/>}</div>)}{skills.some(s=>!s.available)?<button className="text-button" onClick={()=>setShowAllSkills(!showAllSkills)}>{showAllSkills?'收起暂未支持的技能':'其余桌面技能 · '+skills.filter(s=>!s.available).length}</button>:null}</>:
    screen==='skill'?<>{skillImport?<details><summary>导入来源</summary><p>{skillImport.name} · {skillImport.files} 个文件</p><code className="settings-source">SHA-256 {skillImport.sha256}</code><p>Skill 已导入并保持停用，可在列表中启用。</p></details>:null}<textarea className="skill-editor" aria-label="Skill 正文" data-settings-dirty={!skill?.builtin&&content!==(skill?.content||'')} value={content} readOnly={skill?.builtin} onChange={e=>setContent(e.target.value)} maxLength={262144}/>{skill?.builtin?<p className="muted">内置原文随桌面同步，实际执行受手机能力和权限限制。</p>:<><button className="primary-button" disabled={busy||!content.trim()} onClick={()=>void act(async()=>{const value=await rpc('skills',{operation:'save',...(skill?.revision?{name:skill.name,revision:skill.revision}:{}),content});setSkill(value);setFeedback('已保存');await loadSkills()})}>保存 Skill</button>{skill?.revision?<button className="text-button danger" disabled={busy} onClick={()=>{void confirm.confirm({title:'移除 '+skill.name+'？',message:'此 Skill 会从手机移除。',confirmLabel:'移除 Skill',tone:'danger'}).then(ok=>{if(ok)void act(async()=>{await rpc('skills',{operation:'remove',name:skill.name,revision:skill.revision});setScreen('skills')})})}}>移除 Skill</button>:null}</>}</>:
    screen==='build'?<>
      <label className="field">执行审批<select aria-label="执行审批" value={settings.approvalMode} onChange={e=>void save({approvalMode:e.target.value as any})}><option value="managed">已授权范围内直接执行</option><option value="manual">每次写入与构建前确认</option></select></label>
      <label className="setting-row"><span>运行本地服务端时接受 Minecraft EULA</span><input type="checkbox" checked={settings.acceptMinecraftEula} onChange={e=>void save({acceptMinecraftEula:e.target.checked})}/></label>
      <label className="setting-row"><span>优先离线构建</span><input type="checkbox" checked={settings.offlineBuild} onChange={e=>void save({offlineBuild:e.target.checked})}/></label>
      <label className="field">构建内存<select aria-label="构建内存" value={settings.buildMemoryMb} onChange={e=>void save({buildMemoryMb:Number(e.target.value)})}>{[512,768,1024,1536,2048,3072,4096].map(n=><option key={n} value={n}>{n} MiB</option>)}</select></label>
      <label className="field">Gradle 依赖仓库<select aria-label="Gradle 依赖仓库" disabled={busy} value={settings.gradleDownloadSource} onChange={e=>void save({gradleDownloadSource:e.target.value as MobilePreferences['gradleDownloadSource']})}><option value="auto">自动切换</option><option value="china">优先镜像</option><option value="official">仅项目仓库</option></select></label>
      <ProxyEditor value={settings.networkProxyUrl} busy={busy} save={networkProxyUrl=>save({networkProxyUrl})}/>
      <p className="muted">Gradle 构建使用内置 JDK 21、项目 Wrapper 和 HTTP 代理。</p>
    </>:
    screen==='storage'?<>
      {storage?<p role="status">可用空间 {size(storage.availableBytes)}</p>:<p className="muted">正在读取存储</p>}
      {storage?.entries.filter(entry=>entry.id!=='maven'||entry.bytes>0).map((entry:{id:CacheTarget;bytes:number})=><div className="setting-row" key={entry.id}>
        <span>{cacheLabels[entry.id]}</span><strong>{size(entry.bytes)}</strong>
        <button className="text-button" disabled={busy||entry.bytes===0} onClick={()=>void confirm.confirm({
          title:'清理'+cacheLabels[entry.id]+'？',message:cacheDescriptions[entry.id],confirmLabel:'清理缓存'
        }).then(ok=>{if(ok)void act(async()=>{
          const result=await rpc<{bytesRemaining:number}>('settings',{operation:'clear_cache',target:entry.id,confirmed:true})
          setStorage(await rpc<StorageOverview>('settings',{operation:'storage'}))
          setFeedback(result.bytesRemaining===0?'缓存已清理':'请查看剩余缓存')
        })})}>清理</button>
      </div>)}
      <details>
        <summary>覆盖安装与数据保留</summary>
        <p>使用同一签名的 ModMind APK 覆盖安装。安装前确认可用空间，必要时在项目管理中导出源码。</p>
        <p>项目、恢复点、设置和账号保存在应用数据内。Android 系统设置中的清除数据和卸载会移除这些内容。</p>
      </details>
    </>:
    screen==='tools'?<><label className="field">工作区模式<select value={workspaceMode} onChange={event=>{try{onWorkspaceMode(event.target.value==='beginner'?'beginner':'advanced')}catch(e){setError(errorText(e))}}}><option value="beginner">简洁模式</option><option value="advanced">专业模式</option></select></label><Suspense fallback={<p>正在读取布局</p>}><ToolLayoutSettings layout={toolLayout} onChange={value=>{try{onToolLayout(value)}catch(e){setError(errorText(e))}}}/></Suspense></>:
    screen==='boundaries'?<>{mobileSettingBoundaries.map(([name,reason])=><div className="settings-boundary" key={name}><strong>{name}</strong><p>{reason}</p></div>)}</>:
    screen==='licenses'?<Suspense fallback={<p className="muted">正在读取许可</p>}><LicenseReader/></Suspense>:
    screen==='about'?<>
      <ContributionPreview/>
      <AppUpdatePanel />
      <label className="field">诊断时间范围
        <select value={diagnosticHours} disabled={busy} onChange={event=>setDiagnosticHours(Number(event.target.value))}>
          <option value={1}>最近 1 小时</option>
          <option value={24}>最近 24 小时</option>
          <option value={168}>最近 7 天</option>
        </select>
      </label>
      <button className="settings-link" disabled={busy} onClick={()=>void act(async()=>{
        const result=await rpc<{id:string}>('settings',{operation:'diagnostics',hours:diagnosticHours})
        await native('export',{artifactId:result.id})
        setFeedback('已导出诊断')
      })}>导出诊断</button>
      <button className="settings-link" onClick={()=>setScreen('licenses')}>开源许可</button>
      <button className="settings-link" onClick={()=>void native('openUrl',{url:'https://github.com/waterpail114514/modmind'}).catch(e=>setError(errorText(e)))}>项目源码</button>
      <details>
        <summary>作者与贡献者</summary>
        {aboutCredits.map(group=><div key={group.title}>
          <h3>{group.title}</h3>
          <ul>{group.people.map(person=><li key={person.id}>{person.name}{'role' in person?' · '+person.role:''}</li>)}</ul>
        </div>)}
        <p className="muted">名单来自 ModMind 桌面版作者页</p>
      </details>
    </>:null}
  </SettingsMotion></div>{confirm.dialog}</section>
}
function PromptEditor({title,value,busy,save}:{title:string;value:string;busy:boolean;save(value:string):Promise<void>}){const[text,setText]=useState(value);useEffect(()=>setText(value),[value]);return <details><summary>{title}补充提示词</summary><textarea aria-label={title+'补充提示词'} value={text} data-settings-dirty={text!==value} maxLength={32768} onChange={e=>setText(e.target.value)}/><button className="secondary-button" disabled={busy||text===value} onClick={()=>void save(text)}>保存{title}提示词</button></details>}
function ProxyEditor({value,busy,save}:{value:string;busy:boolean;save(value:string):Promise<void>}){const[text,setText]=useState(value);return <form onSubmit={e=>{e.preventDefault();void save(text)}}><label className="field">网络代理<input aria-label="网络代理" data-settings-dirty={text!==value} value={text} placeholder="http://127.0.0.1:端口" onChange={e=>setText(e.target.value)}/></label><button className="secondary-button" disabled={busy||text===value}>保存代理</button></form>}

function SettingsMotion({children}:{children:React.ReactNode}){const {reduce,keyboard}=useMobileMotion();return <motion.div className="settings-content" initial={{opacity:keyboard?1:.65,transform:reduce||keyboard?'none':'translateX(10px)'}} animate={{opacity:1,transform:'none'}} transition={{duration:keyboard?0:.18,ease:mobileEase}}>{children}</motion.div>}
