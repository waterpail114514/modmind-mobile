import sharp from 'sharp'
import {readEditableYsm} from './editableYsm'

export function readYsmSource(source:string) {
  return readEditableYsm(source,{texture:bytes=>sharp(bytes,{limitInputPixels:16_777_216}).png().toBuffer()})
}
