import {phonePicker} from './phone-picker.mjs'
// Isolated ZIP and SAF tree on an unlocked, matching dev.modmind debug APK.
import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
import path from 'node:path'
import {buffer} from 'node:stream/consumers'
import {createHash} from 'node:crypto'
import {ZipFile} from 'yazl'
import {command} from './b00-device.mjs'
import {phonePage} from './phone-page.mjs'
import {phoneRpc as rpc} from './phone-rpc.mjs'

process.env.MODMIND_PACKAGE='dev.modmind'
process.env.MODMIND_PHONE_PORT='19087'
const stamp=Date.now(),key=stamp.toString(36),zipName='mm-skill-'+key+'.zip',directoryName='mm-skill-tree-'+key
const output=path.resolve(import.meta.dirname,'../test-results/skill-import-phone',String(stamp))
await fs.mkdir(output,{recursive:true})
const names=['phone-zip-'+key,'phone-folder-'+key]
const contents=names.map(name=>'---\nname: '+name+'\ndescription: Android import fixture\n---\n\nRead references/notes.md.')
const reference='本机导入参考资料 '+key
const zip=new ZipFile()
zip.addBuffer(Buffer.from(contents[0]),'fixture/SKILL.md')
zip.addBuffer(Buffer.from(reference),'fixture/references/notes.md')
zip.end()
const zipBytes=await buffer(zip.outputStream)
await fs.writeFile(path.join(output,zipName),zipBytes)
await fs.writeFile(path.join(output,'SKILL.md'),contents[1])
await fs.writeFile(path.join(output,'notes.md'),reference)
const download='/sdcard/Download/',tree=download+directoryName,xml='/data/local/tmp/mm-skill-'+key+'.xml'
const nativeFiles=[download+zipName,tree+'/SKILL.md',tree+'/references/notes.md']
const installed=(await command(['shell','pm','path','dev.modmind'])).trim().match(/^package:(\/data\/app\/[A-Za-z0-9_.~=/+-]+\/base\.apk)$/)?.[1]
assert.ok(installed)
const apkSha256=(await command(['shell','sha256sum',installed],20000)).split(/\s+/)[0]
const {page,close}=await phonePage()
const button=name=>page.getByRole('button',{name,exact:true}),checks=[],errors=[]
const app=/dev\.modmind\.mobile\.MainActivity/
const picker=/PickerActivity|documentsui/i
page.on('pageerror',error=>errors.push(error.message))
const {focus,selectDownload,confirmFolder}=phonePicker(xml)
const read=(name,file)=>rpc('skills',{operation:'read',name,...(file?{path:file}:{})})
const openSkills=async()=>{
  await button('切换项目').click()
  await button('设置').click()
  await button('Skills').click()
}
const reopenSkills=async()=>{
  await button('返回设置').click()
  await button('Skills').click()
}
let failure
try{
  assert.ok(!(await rpc('skills',{operation:'list'})).skills.some(skill=>names.includes(skill.name)))
  await page.reload({waitUntil:'domcontentloaded'})
  await command(['shell','mkdir','-p',tree+'/references'])
  for(const [index,name] of [zipName,'SKILL.md','notes.md'].entries()){
    await command(['push',path.join(output,name),nativeFiles[index]])
    await command(['shell','am','broadcast','-a','android.intent.action.MEDIA_SCANNER_SCAN_FILE','-d','file://'+nativeFiles[index]])
  }
  await openSkills()
  const zipButton=button('导入 Skill ZIP 或 SKILL.md'),folderButton=button('导入 Skill 文件夹')
  await zipButton.click()
  await focus(picker)
  await command(['shell','input','keyevent','4'])
  await focus(app)
  assert.ok(!(await rpc('skills',{operation:'list'})).skills.some(skill=>names.includes(skill.name)))
  await zipButton.click()
  await focus(picker)
  await selectDownload(zipName)
  await focus(app)
  await page.getByLabel('Skill 正文').waitFor()
  assert.equal(await page.getByLabel('Skill 正文').inputValue(),contents[0])
  await page.getByText('导入来源',{exact:true}).click()
  const expected=createHash('sha256').update(zipBytes).digest('hex')
  await page.getByText('SHA-256 '+expected,{exact:true}).waitFor()
  assert.equal((await read(names[0])).enabled,false)
  assert.equal((await read(names[0],'references/notes.md')).content,reference)
  await page.screenshot({path:path.join(output,'zip-source.png')})
  checks.push('实际 ZIP 选择器取消、导入、来源 SHA-256 与引用文件回读通过')
  await reopenSkills()
  await page.getByLabel('启用 '+names[0],{exact:true}).click()
  await page.waitForFunction(name=>document.querySelector('input[aria-label="启用 '+name+'"]')?.checked,names[0])
  assert.equal((await read(names[0])).enabled,true)
  await folderButton.click()
  await focus(picker)
  await selectDownload(directoryName)
  await confirmFolder()
  await focus(app)
  await page.getByLabel('Skill 正文').waitFor()
  assert.equal(await page.getByLabel('Skill 正文').inputValue(),contents[1])
  assert.equal((await read(names[1])).enabled,false)
  assert.equal((await read(names[1],'references/notes.md')).content,reference)
  await page.getByText('导入来源',{exact:true}).click()
  await page.getByText(directoryName+' · 2 个文件',{exact:true}).waitFor()
  await page.screenshot({path:path.join(output,'folder-source.png')})
  checks.push('实际 Android SAF 授权文件夹，导入后默认停用，参考资料逐字节回读')
  assert.deepEqual(errors,[])
  await button('关闭设置').click()
}catch(error){
  failure=error.message
  throw error
}finally{
  for(const name of names){
    const existing=await read(name).catch(()=>undefined)
    if(existing?.revision&&existing.content===contents[names.indexOf(name)])await rpc('skills',{operation:'remove',name,revision:existing.revision})
  }
  await command(['shell','rm','-f',...nativeFiles,xml]).catch(()=>{})
  await command(['shell','rmdir',tree+'/references',tree]).catch(()=>{})
  await close().catch(()=>{})
  await fs.writeFile(path.join(output,'result.json'),JSON.stringify({apkSha256,checks,errors,failure},null,2))
}
