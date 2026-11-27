import {PNG} from 'pngjs'

export function decodeResourcePng(bytes:Buffer,budget={side:2048,pixels:1048576}) {
  if(bytes.length<33||bytes.subarray(0,8).toString('hex')!=='89504e470d0a1a0a'||bytes.readUInt32BE(8)!==13||bytes.toString('ascii',12,16)!=='IHDR') throw Error('请选择有效的 PNG 图片')
  const width=bytes.readUInt32BE(16),height=bytes.readUInt32BE(20)
  if(!width||!height||width>budget.side||height>budget.side||width*height>budget.pixels) throw Error(`PNG 图片宽高须在 ${budget.side} 以内，且总像素不超过 ${budget.pixels}`)
  // pngjs does not cap the synchronous inflate for interlaced PNGs.
  if(bytes[28]!==0) throw Error('请使用非交错 PNG 图片')
  try{return PNG.sync.read(bytes,{checkCRC:true})}
  catch{throw Error('PNG 文件损坏，无法读取像素')}
}

export function resourcePngPreview(image:PNG,maximumSide:number,frame={left:0,top:0,width:image.width,height:image.height}) {
  const scale=Math.min(1,maximumSide/Math.max(frame.width,frame.height))
  const width=Math.max(1,Math.round(frame.width*scale)),height=Math.max(1,Math.round(frame.height*scale))
  const preview=new PNG({width,height})
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const sourceX=frame.left+Math.min(frame.width-1,Math.floor((x+.5)*frame.width/width))
    const sourceY=frame.top+Math.min(frame.height-1,Math.floor((y+.5)*frame.height/height))
    const source=(sourceY*image.width+sourceX)*4
    image.data.copy(preview.data,(y*width+x)*4,source,source+4)
  }
  return {width,height,dataUrl:'data:image/png;base64,'+PNG.sync.write(preview).toString('base64')}
}
