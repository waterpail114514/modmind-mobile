import fs from 'node:fs/promises'
import path from 'node:path'
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes,randomUUID} from 'node:crypto'
import {withProjectMutation} from '../../src/main/projectMutation'

/** Each private document has its own key and authenticated name. The Android
 * runtime receives key material from Keystore through its private stdin. */
export class PrivateDocuments{
  constructor(private root:string,private deviceSecret?:Buffer){}
  async migrateLegacyProviders(){
    if(!this.deviceSecret)return
    const names=new Set((await fs.readdir(this.root)).map(name=>name.replace(/\.pending$/,'')).filter(name=>/^(image-studio\.private\.json|git-credentials-[a-zA-Z0-9_-]{1,128}\.private\.json)$/.test(name)))
    for(const name of names){
      // A damaged provider remains intact. Its own settings report the error
      // on access while other accounts and local projects remain usable.
      try{await this.read(name,{})}catch{}
    }
  }
  private file(name:string){
    if(!/^(account\.json|image-studio\.private\.json|git-credentials-[a-zA-Z0-9_-]{1,128}\.private\.json)$/.test(name))throw Error('无效的私有数据范围')
    return path.join(this.root,name)
  }
  private crypto(name:string,bytes:Buffer,encrypt:boolean){
    if(this.deviceSecret?.length!==32)throw Error('Android 密钥暂不可用，请解锁设备并重新连接')
    const key=Buffer.from(hkdfSync('sha256',this.deviceSecret!,Buffer.from('modmind.private.v1'),Buffer.from(name),32))
    try{
      if(encrypt){
        const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv)
        cipher.setAAD(Buffer.from(name));const result=Buffer.concat([cipher.update(bytes),cipher.final()])
        return Buffer.concat([iv,cipher.getAuthTag(),result])
      }
      const cipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12))
      cipher.setAAD(Buffer.from(name));cipher.setAuthTag(bytes.subarray(12,28))
      return Buffer.concat([cipher.update(bytes.subarray(28)),cipher.final()])
    }catch{throw Error('本机私有数据未通过密钥或完整性校验')}
    finally{key.fill(0)}
  }
  private async readFile(file:string){
    try{
      const stat=await fs.lstat(file)
      if(!stat.isFile()||stat.nlink!==1||stat.size>16*1048576)throw Error('私有数据超出读取范围')
      return await fs.readFile(file)
    }catch(e){if((e as NodeJS.ErrnoException).code==='ENOENT')return null;throw e}
  }
  private async store(name:string,plain:Buffer){
    const file=this.file(name)+(this.deviceSecret?'.sealed':''),temp=file+'.'+randomUUID()
    try{
      await fs.writeFile(temp,this.deviceSecret?this.crypto(name,plain,true):plain,{mode:0o600,flag:'wx'})
      const saved=await fs.readFile(temp)
      if(!(this.deviceSecret?this.crypto(name,saved,false):saved).equals(plain))throw Error('私有数据写入回读失败')
      await fs.rename(temp,file)
    }finally{await fs.rm(temp,{force:true})}
  }
  read<T>(name:string,fallback:T):Promise<T>{
    const file=this.file(name)
    return withProjectMutation(file,async()=>{
      const sealed=this.deviceSecret?await this.readFile(file+'.sealed'):null
      const legacy=await this.readFile(file)??await this.readFile(file+'.pending')
      if(!sealed&&!legacy)return fallback
      const plain=sealed?this.crypto(name,sealed,false):legacy!
      try{
        let data:T
        try{data=JSON.parse(plain.toString('utf8')) as T}catch{throw Error('本机私有数据格式无效')}
        if(this.deviceSecret&&legacy){
          if(sealed&&!plain.equals(legacy))throw Error('检测到两份不同的私有数据，已保留两个版本')
          if(!sealed)await this.store(name,plain)
          await fs.rm(file,{force:true});await fs.rm(file+'.pending',{force:true})
        }
        return data
      }finally{plain.fill(0);legacy?.fill(0)}
    })
  }
  write(name:string,value:unknown){
    const bytes=Buffer.from(JSON.stringify(value))
    return withProjectMutation(this.file(name),async()=>{
      try{await this.store(name,bytes)}finally{bytes.fill(0)}
    })
  }
  clearAccount(){
    const file=this.file('account.json')
    return withProjectMutation(file,async()=>{
      // Clear the ciphertext last so interrupted resets can never revive legacy credentials.
      for(const suffix of ['.pending','','.sealed'])await fs.rm(file+suffix,{force:true})
    })
  }
}
