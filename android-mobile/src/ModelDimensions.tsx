import {useState} from 'react'
import type {CuboidDimensions} from '../../src/shared/modelCuboid'

export default function ModelDimensions({initial,busy,maximum=1024,onSave}:{initial:CuboidDimensions;busy:boolean;maximum?:number;onSave(dimensions:CuboidDimensions):void}){
  const [values,setValues]=useState(initial.map(String))
  const dimensions:CuboidDimensions=[Number(values[0]),Number(values[1]),Number(values[2])]
  return <form onSubmit={event=>{event.preventDefault();onSave(dimensions)}}>
    <div className="dimension-fields">{['宽','高','深'].map((label,index)=><label key={label}>{label}<input aria-label={'模型'+label} type="number" inputMode="decimal" step="any" min="0.01" max={maximum} required disabled={busy} value={values[index]} onChange={event=>setValues(old=>old.map((value,axis)=>axis===index?event.target.value:value))}/></label>)}</div>
    <button className="primary-button" disabled={busy||dimensions.every((value,index)=>value===initial[index])}>保存尺寸</button>
  </form>
}
