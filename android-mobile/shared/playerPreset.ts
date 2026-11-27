export const playerPresetVersions=['1.20.1','1.21.1'] as const
export const playerPresetPaths=['options.txt','overrides/options.txt'] as const

export const playerPresetFields={
  renderDistance:{label:'渲染距离',min:2,max:32},
  simulationDistance:{label:'模拟距离',min:5,max:32},
  guiScale:{label:'界面缩放',min:0,max:2147483646},
  fullscreen:{label:'全屏'},
  enableVsync:{label:'垂直同步'},
  maxFps:{label:'最大帧率',min:10,max:260}
} as const

export type PlayerPresetKey=keyof typeof playerPresetFields
export type PlayerPresetChanges=Partial<{[Key in PlayerPresetKey]: 'min' extends keyof typeof playerPresetFields[Key] ? number : boolean}>
export type PlayerPresetIssue={key:PlayerPresetKey;type:'duplicate'|'format'|'range';lines:number[];count:number}
export type PlayerPreset={path:string;version:string;supported:boolean;exists:boolean;revision:string|null;
  values:PlayerPresetChanges;issues:PlayerPresetIssue[]}

export const playerPresetKeys=Object.keys(playerPresetFields) as PlayerPresetKey[]
export const isPlayerPresetPath=(path:string)=>playerPresetPaths.some(candidate=>candidate===path)

export function isPlayerPresetValue(key:PlayerPresetKey,value:unknown) {
  const field=playerPresetFields[key]
  return 'min' in field?typeof value==='number'&&Number.isInteger(value)&&value>=field.min&&value<=field.max:typeof value==='boolean'
}
