import assert from 'node:assert/strict'
import path from 'node:path'

export const originalOptions=['version:3955','key_key.inventory:key.keyboard.e','key_example.open:key.keyboard.j','key_forge.action:key.keyboard.k:SHIFT','key_example.one:key.keyboard.unknown','key_example.two:key.keyboard.unknown','renderDistance:8','',''].join('\r\n')

export async function verifyKeybindUi(page,{readOptions,output}){
  const button=name=>page.getByRole('button',{name,exact:true}),field=name=>page.getByLabel(name,{exact:true})
  await button('添加项目内容').click()
  await page.locator('summary').getByText('更多工具',{exact:true}).click()
  await button('玩家预设').click()
  await page.getByText('1.21.1 · overrides/options.txt',{exact:true}).waitFor()
  await field('搜索动作或按键').fill('example')
  await field('动作').selectOption('key_example.open')
  await field('按键').selectOption('key.keyboard.e')
  await page.locator('summary').getByText('1 组键位冲突',{exact:true}).waitFor()
  await button('保存键位').click()
  await button('继续编辑').click()
  assert.equal(await field('按键').inputValue(),'key.keyboard.e')
  assert.equal(await readOptions(),originalOptions)
  await field('按键').selectOption('key.keyboard.k')
  await button('保存键位').click()
  await page.getByText('已保存并回读 1 个动作',{exact:true}).waitFor()
  assert.equal(await readOptions(),originalOptions.replace('key_example.open:key.keyboard.j','key_example.open:key.keyboard.k'))
  await page.locator('summary').getByText('1 个原格式动作保留',{exact:true}).click()
  await page.getByText('第 4 行 · key_forge.action',{exact:true}).waitFor()
  await page.screenshot({path:path.join(output,'keybinds.png')})
  await button('关闭玩家预设').click()
  await button('添加项目内容').click()
  await page.locator('summary').getByText('更多工具',{exact:true}).click()
  await button('玩家预设').click()
  await field('动作').selectOption('key_example.open')
  assert.equal(await field('按键').inputValue(),'key.keyboard.k')
}
