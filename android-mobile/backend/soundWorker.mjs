import {parentPort,workerData} from 'node:worker_threads'
import WavDecoder from 'wav-decoder'
import WavEncoder from 'wav-encoder'
import {createOggEncoder} from 'wasm-media-encoders'
import {renderEffectWav} from '../../src/shared/soundStudio'

const rate=44100,maxSeconds=30
function decode(bytes) {
  const wav=Buffer.from(bytes)
  if(wav.toString('ascii',0,4)!=='RIFF'||wav.toString('ascii',8,12)!=='WAVE'||wav.length>4*1024*1024)throw Error('请选择不超过 4 MiB 的 PCM WAV 素材')
  let format=false,data=false
  for(let i=12;i+8<=wav.length;){
    const chunk=wav.toString('ascii',i,i+4),size=wav.readUInt32LE(i+4),body=i+8
    if(body+size>wav.length)throw Error('WAV 区块不完整')
    if(chunk==='fmt '){
      if(format||size<16)throw Error('WAV 格式块无效')
      const type=wav.readUInt16LE(body),channels=wav.readUInt16LE(body+2),freq=wav.readUInt32LE(body+4),bits=wav.readUInt16LE(body+14)
      if(![1,2].includes(channels)||freq<8000||freq>96000||![8,16,24,32].includes(bits)||![1,3].includes(type)||type===3&&bits!==32||wav.readUInt16LE(body+12)!==channels*bits/8)throw Error('需要单声道或双声道的标准 PCM WAV')
      format=true
    }
    if(chunk==='data'){if(!format||!size)throw Error('WAV 缺少有效音轨');data=true;break}
    i=body+size+(size%2)
  }
  if(!data)throw Error('WAV 缺少采样数据')
  const sound=WavDecoder.decode.sync(wav)
  if(sound.channelData[0].length>sound.sampleRate*maxSeconds)throw Error('单轨最多 30 秒')
  return sound
}
async function render({settings,inputs,gain,format,reverse}) {
  const sources=[]
  if(settings)sources.push({audio:decode(await renderEffectWav(settings)),offset:0,rate:1,gain:1})
  for(const item of inputs)sources.push({...item,audio:decode(item.bytes)})
  if(!sources.length)throw Error('请选择音频来源')
  const duration=Math.max(...sources.map(s=>s.offset+s.audio.channelData[0].length/(s.audio.sampleRate*s.rate)))
  if(!Number.isFinite(duration)||duration>maxSeconds)throw Error('混音最多 30 秒，请缩短偏移或音轨')
  const samples=new Float32Array(Math.ceil(duration*rate))
  for(const track of sources){
    const {sampleRate,channelData}=track.audio, start=Math.round(track.offset*rate),ratio=sampleRate*track.rate/rate
    for(let i=start;i<samples.length;i++){
      const at=(i-start)*ratio,index=Math.floor(at)
      if(index>=channelData[0].length)break
      for(const channel of channelData){
        const left=channel[index],right=channel[Math.min(index+1,channel.length-1)]
        samples[i]+=(left+(right-left)*(at-index))*track.gain/channelData.length
      }
    }
  }
  for(let i=0;i<samples.length;i++)samples[i]=Math.max(-1,Math.min(1,samples[i]*gain))||0
  if(reverse)samples.reverse()
  if(format==='wav')return new Uint8Array(WavEncoder.encode.sync({sampleRate:rate,channelData:[samples]}))
  const encoder=await createOggEncoder()
  encoder.configure({channels:1,sampleRate:rate,vbrQuality:4})
  const chunks=[]
  for(let i=0;i<samples.length;i+=4096)chunks.push(Buffer.from(encoder.encode([samples.subarray(i,i+4096)])))
  chunks.push(Buffer.from(encoder.finalize()))
  return Uint8Array.from(Buffer.concat(chunks))
}
try {
  const bytes=await render(workerData)
  parentPort.postMessage({bytes},[bytes.buffer])
} catch(error) {parentPort.postMessage({error:String(error.message||error).slice(0,300)})}
