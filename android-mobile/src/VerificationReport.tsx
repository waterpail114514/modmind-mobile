import { EDITABLE_TEXT } from '../backend/filePolicy'

export default function VerificationReport({report,onFile}:{report:any;onFile?:(path:string)=>void}){
  return <div className="verification-report"><p className="verification-summary">{report.failed?'发现 '+report.failed+' 项问题':'已完成静态检查'}{report.warnings?' · '+report.warnings+' 项提示':''}</p><p className="muted">尚未进游戏验证</p><details open={report.failed>0}><summary>检查详情</summary>{report.checks.map((check:any,i:number)=><div className={'verification-check '+check.status} key={check.id+':'+i}><span className="check-state">{({passed:'通过',failed:'未通过',warning:'需核对',not_run:'未验证'} as Record<string,string>)[check.status]}</span><div><strong>{check.label}</strong><p>{check.detail}</p>{check.path?onFile&&EDITABLE_TEXT.test(check.path)?<button className="text-button" onClick={()=>onFile(check.path)}>{check.path}</button>:<small>{check.path}</small>:null}</div></div>)}</details></div>
}
