export const modelObject=(value:unknown):Record<string,any>=>value&&typeof value==='object'&&!Array.isArray(value)?value as Record<string,unknown>:{}

export async function inheritJavaModel(
  item:Record<string,unknown>,
  load:(parent:string)=>Promise<Record<string,unknown>>,
  parents=new Set<string>()
):Promise<Record<string,any>> {
  if(!item.parent)return item
  if(typeof item.parent!=='string'||parents.has(item.parent)||parents.size>=16)throw Error('模型父级循环或层级过深')
  parents.add(item.parent)
  const parent=await inheritJavaModel(await load(item.parent),load,parents)
  return {...parent,...item,elements:item.elements??parent.elements,textures:{...modelObject(parent.textures),...modelObject(item.textures)}}
}

export function javaModelTextureReference(value:unknown,definitions:Record<string,unknown>) {
  const seen=new Set<string>()
  while(typeof value==='string'&&value.startsWith('#')&&!seen.has(value)){
    if(seen.size>=64)throw Error('模型贴图引用过深')
    seen.add(value)
    value=definitions[value.slice(1)]
  }
  if(typeof value!=='string'||value.startsWith('#'))throw Error('模型贴图引用无效')
  return value
}
