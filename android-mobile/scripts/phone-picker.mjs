import assert from 'node:assert/strict'
import {command} from './b00-device.mjs'

export function phonePicker(xml){
  const focus=async pattern=>{
    for(let tries=0;tries<24;tries++){
      const info=await command(['shell','dumpsys','window'])
      if(pattern.test(info.split(/\r?\n/).find(line=>line.includes('mCurrentFocus='))??''))return
      await new Promise(resolve=>setTimeout(resolve,250))
    }
    throw Error('Expected Android window did not open')
  }
  const nodes=async()=>{
    try{await command(['shell','uiautomator','dump',xml],15000)}
    catch(error){if(error.code!==137||!error.stdout?.includes(xml))throw error}
    return (await command(['shell','cat',xml])).match(/<node\b[^>]*>/g)??[]
  }
  const find=(items,...labels)=>items.find(node=>labels.some(value=>node.includes('text="'+value+'"')||node.includes('content-desc="'+value+'"')))
  const tap=async node=>{
    const bounds=node?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
    assert.ok(bounds,'Android picker control missing')
    await command(['shell','input','tap',String(Math.round((bounds[0]+bounds[2])/2)),String(Math.round((bounds[1]+bounds[3])/2))])
  }
  const scrollTo=async(items,...labels)=>{
    const bounds=items.find(node=>node.includes('scrollable="true"'))?.match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/)?.slice(1).map(Number)
    let selected=find(items,...labels)
    for(let attempt=0;!selected&&bounds&&attempt<14;attempt++){
      const [left,top,right,bottom]=bounds,x=Math.round((left+right)/2),height=bottom-top
      await command(['shell','input','swipe',String(x),String(Math.round(top+height*.82)),String(x),String(Math.round(top+height*.28)),'400'])
      selected=find(await nodes(),...labels)
    }
    return selected
  }
  const selectDownload=async name=>{
    let items=await nodes(),selected=find(items,name)
    if(selected)return tap(selected)
    const volume=find(items,'全部文件','All files')
    if(volume){
      await tap(volume)
      items=await nodes()
      const downloads=await scrollTo(items,'Download','Downloads','下载')
      if(downloads){await tap(downloads);items=await nodes();return tap(await scrollTo(items,name))}
    }
    const menu=find(items,'Show roots','显示根目录','打开导航抽屉','显示存储位置','文件')
    if(menu){
      await tap(menu)
      items=await nodes()
      const downloads=find(items,'Downloads','Download','下载')
      if(downloads){await tap(downloads);items=await nodes()}
    }
    selected=find(items,name)
    if(!selected){
      const search=items.find(node=>/actionbar_search|action_menu_search|搜索|Search/.test(node))
      if(search){
        await tap(search)
        const field=(await nodes()).find(node=>node.includes('class="android.widget.EditText"'))
        if(field&&!field.includes('focused="true"'))await tap(field)
        await command(['shell','input','text',name])
        for(let retry=0;retry<3&&!selected;retry++)selected=find(await nodes(),name)
      }
    }
    if(!selected)throw Error('Android 文件选择器未找到测试素材 '+name)
    return tap(selected)
  }
  async function confirmFolder(){
    const use=await nodes()
    const useFolder=find(use,'使用此文件夹','Use this folder','使用此資料夾','使用这个文件夹','选择此文件夹','选择当前文件夹','选择','确定')??use.find(node=>/button1|pick_confirm|action_confirm/.test(node))
    await tap(useFolder)
    const grant=await nodes()
    const allow=find(grant,'允许','Allow','允許')
    if(allow)await tap(allow)
  }
  return {focus,selectDownload,confirmFolder}
}
