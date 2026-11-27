type ResourceKind = 'models'|'textures'|'sounds'
type Asset = {id:string;kind:ResourceKind;layer:string}
type ObjectValue = Record<string,unknown>
const object = (value:unknown):ObjectValue|null => value !== null && typeof value==='object' && !Array.isArray(value) ? value as ObjectValue : null
const list = (value:unknown):unknown[] => Array.isArray(value) ? value : []

export function resourceAsset(path:string):Asset|null {
  const match=/^(?:([a-z0-9_.-]+)\/)?assets\/([a-z0-9_.-]+)\/(models|textures|sounds)\/(.+)\.(json|png|ogg)$/.exec(path)
  if(!match||({models:'json',textures:'png',sounds:'ogg'} as const)[match[3] as ResourceKind]!==match[5])return null
  return {id:`${match[2]}:${match[4]}`,kind:match[3] as ResourceKind,layer:match[1]??''}
}

// Match only fields that Minecraft interprets as resource identifiers.
export function rewriteResourceReference(owner:string,document:unknown,source:Asset,target:Asset) {
  const root=object(document)
  if(!root)return 0
  let changed=0
  const replacement=(value:unknown,suffix='')=>{
    if(typeof value!=='string')return value
    const canonical=value.includes(':')?value:`minecraft:${value}`
    if(canonical!==source.id+suffix)return value
    changed++
    return value.includes(':')||!target.id.startsWith('minecraft:')?target.id+suffix:target.id.slice('minecraft:'.length)+suffix
  }
  const field=(value:unknown,key:string,suffix?:string)=>{
    const record=object(value)
    if(record&&Object.hasOwn(record,key))record[key]=replacement(record[key],suffix)
  }
  if(source.kind==='models'){
    if(/\/models\/.+\.json$/.test(owner)){
      field(root,'parent')
      for(const override of list(root.overrides))field(override,'model')
    }else if(/\/blockstates\/.+\.json$/.test(owner)){
      const applies=[...Object.values(object(root.variants)??{}),...list(root.multipart).map(value=>object(value)?.apply)]
      for(const value of applies.flat())field(value,'model')
    }else if(/\/items\/.+\.json$/.test(owner)){
      const pending=[root.model]
      while(pending.length){
        const current=pending.pop(),record=object(current)
        if(Array.isArray(current))pending.push(...current)
        else if(record){
          if(record.type==='minecraft:model'||record.type==='model')field(record,'model')
          for(const value of Object.values(record))if(value&&typeof value==='object')pending.push(value)
        }
      }
    }
  }
  if(source.kind==='textures'){
    if(/\/models\/.+\.json$/.test(owner)){
      const textures=object(root.textures)
      if(textures)for(const key of Object.keys(textures))field(textures,key)
    }else if(/\/font\/.+\.json$/.test(owner)){
      for(const provider of list(root.providers))if(object(provider)?.type==='bitmap'||object(provider)?.type==='minecraft:bitmap')field(provider,'file','.png')
    }else if(owner.endsWith('/equipment.json')||/\/equipment\/.+\.json$/.test(owner)){
      for(const layer of Object.values(object(root.layers)??{}).flat())field(layer,'texture')
    }
  }
  if(source.kind==='sounds'&&owner.endsWith('/sounds.json'))for(const event of Object.values(root)){
    const value=object(event)
    if(!value||!Array.isArray(value.sounds))continue
    value.sounds=value.sounds.map(sound=>{
      if(typeof sound==='string')return replacement(sound)
      if(object(sound)?.type!=='event')field(sound,'name')
      return sound
    })
  }
  return changed
}
