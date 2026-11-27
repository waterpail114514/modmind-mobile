import {PNG} from 'pngjs'

export const pixelFixtureColors=[[30,200,40,255],[208,35,12,128],[20,68,232,255],[30,200,40,255]]
const image=new PNG({width:8,height:8})
export const solidFixturePixels=Buffer.alloc(8*8*4)
for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
  const index=(y*image.width+x)*4
  const cell=Math.floor(y/4)*2+Math.floor(x/4)
  const color=pixelFixtureColors[cell]
  image.data.set(color,index)
  solidFixturePixels.set(cell===0||cell===3?[...color.slice(0,3),0]:color,index)
}
export const resourceImageFixture=PNG.sync.write(image)

export const modelPreviewPaths={
  parent:'assets/demo/models/block/preview-parent.json',
  child:'assets/demo/models/block/preview-child.json',
  cycle:'assets/demo/models/block/preview-cycle.json',
  texture:'assets/demo/textures/block/preview-pixel.png',
  generated:'assets/demo/models/item/preview-generated.json'
}
const material=new PNG({width:64,height:32})
for(let y=0;y<material.height;y++)for(let x=0;x<material.width;x++){
  material.data.set(x<32?[241,63,28,255]:[24,113,230,255],(y*material.width+x)*4)
}
export const modelPreviewTexture=PNG.sync.write(material)
export const modelPreviewDocuments={
  [modelPreviewPaths.parent]:{
    textures:{body:'demo:block/preview-pixel',alias:'#body'},
    elements:[{from:[0,0,0],to:[16,16,16],faces:Object.fromEntries(['north','south','east','west','up','down'].map(face=>[face,{texture:'#alias'}]))}]
  },
  [modelPreviewPaths.child]:{parent:'demo:block/preview-parent'},
  [modelPreviewPaths.cycle]:{parent:'demo:block/preview-cycle'},
  [modelPreviewPaths.generated]:{parent:'minecraft:item/generated',textures:{layer0:'demo:block/preview-pixel'}}
}
