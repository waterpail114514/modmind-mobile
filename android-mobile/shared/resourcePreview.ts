import type {ProjectModelPreview} from '../../src/shared/projectModels'

export type ResourceThumbnailPreview={width:number;height:number;sourceWidth:number;sourceHeight:number;sha256:string;dataUrl:string}
export type ResourceModelPreview={
  model?:ProjectModelPreview
  layers:string[]
  references:string[]
  textures:{path:string;sha256:string;width:number;height:number}[]
  warnings:string[]
}
