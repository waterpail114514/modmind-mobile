import assert from 'node:assert/strict'
import {createHash} from 'node:crypto'
import path from 'node:path'
import {PNG} from 'pngjs'

const sha=bytes=>createHash('sha256').update(bytes).digest('hex')
export const sourcePath='drafts/coin.png'
const picture=new PNG({width:16,height:16})
for(let index=0;index<picture.data.length;index+=4){picture.data[index]=227;picture.data[index+1]=119;picture.data[index+3]=255}
export const png=PNG.sync.write(picture)
export const assetRoot=project=>'src/main/resources/assets/'+project.namespace

export async function verifyItemAssetsUi(page,{read,output,selectAsset}){
  const button=name=>page.getByRole('button',{name,exact:true}),field=name=>page.getByLabel(name,{exact:true})
  await button('添加项目内容').click()
  await page.locator('summary').getByText('更多工具',{exact:true}).click()
  await button('物品资源').click()
  await button('新建物品').click()
  await field('物品标识').fill('browser_coin')
  await field('中文名称').fill('手机铜币')
  await field('英文名称').fill('Phone Copper Coin')
  await field('项目贴图路径').fill('drafts/missing.png')
  await button('保存物品资源').click()
  await page.getByRole('alert').filter({hasText:'drafts/missing.png'}).waitFor()
  if(selectAsset)await selectAsset(button('导入 PNG'),field('项目贴图路径'))
  else await field('项目贴图路径').fill(sourcePath)
  assert.equal(await field('英文名称').inputValue(),'Phone Copper Coin')
  await button('返回物品').click()
  await button('继续编辑').click()
  assert.equal(await field('中文名称').inputValue(),'手机铜币')
  await button('保存物品资源').click()
  await page.getByText('已保存并回读中英文名称与物品资源',{exact:true}).waitFor()
  await page.locator('summary').getByText('实际资源',{exact:true}).click()
  await page.getByText('zh_cn · 手机铜币',{exact:true}).waitFor()
  await page.getByText('en_us · Phone Copper Coin',{exact:true}).waitFor()
  await button('物品参照').click()
  const icon=page.getByRole('img',{name:'手机铜币',exact:true})
  await icon.waitFor()
  assert.equal(await icon.evaluate(async value=>{await value.decode();return value.naturalWidth}),16)
  await icon.scrollIntoViewIfNeeded()
  await page.screenshot({path:path.join(output,'item-assets-320.png')})
  await button('返回物品').click()
  await page.getByRole('button',{name:/手机铜币\s*browser_coin/}).click()
  assert.equal(await field('中文名称').inputValue(),'手机铜币')
  assert.equal(await field('英文名称').inputValue(),'Phone Copper Coin')
  const evidence=(await read('browser_coin')).evidence
  assert.equal(evidence.names.en_us.value,'Phone Copper Coin')
  assert.equal(evidence.texture.sha256,sha(png))
  return evidence
}
