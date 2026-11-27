import fs from 'node:fs/promises'
import path from 'node:path'
import {createHash} from 'node:crypto'
import {execFileSync} from 'node:child_process'
const mobile=path.resolve(import.meta.dirname,'..'),vendor=path.join(mobile,'vendor/git'),out=path.join(mobile,'dist/runtime/git')
await fs.mkdir(vendor,{recursive:true});await fs.mkdir(out,{recursive:true})
const lockFile=path.join(vendor,'manifest.json'),lock=await fs.readFile(lockFile,'utf8').then(JSON.parse).catch(e=>{if(e.code==='ENOENT')return {artifacts:[]};throw e})
const coordinates=[['org.eclipse.jgit','org.eclipse.jgit','7.3.0.202506031305-r'],['com.googlecode.javaewah','JavaEWAH','1.2.3'],['org.slf4j','slf4j-api','1.7.36'],['commons-codec','commons-codec','1.18.0'],['com.google.code.gson','gson','2.13.1']]
const hash=bytes=>createHash('sha256').update(bytes).digest('hex')
for(const [group,name,version]of coordinates){const file=name+'-'+version+'.jar',url='https://repo.maven.apache.org/maven2/'+group.replaceAll('.','/')+'/'+name+'/'+version+'/'+file;let bytes=await fs.readFile(path.join(vendor,file)).catch(e=>{if(e.code==='ENOENT')return null;throw e});if(!bytes){const response=await fetch(url,{signal:AbortSignal.timeout(60000)});if(!response.ok)throw Error('Git dependency '+response.status);bytes=Buffer.from(await response.arrayBuffer());if(bytes.length>8*1024*1024)throw Error('Git dependency budget');await fs.writeFile(path.join(vendor,file),bytes)}const sha256=hash(bytes),previous=lock.artifacts.find(v=>v.file===file);if(previous&&previous.sha256!==sha256)throw Error('Git dependency hash mismatch: '+file);if(!previous)lock.artifacts.push({file,url,sha256,bytes:bytes.length});await fs.writeFile(path.join(out,file),bytes)}
await fs.writeFile(lockFile,JSON.stringify(lock,null,2)+'\n')
const javaHome=process.env.JAVA_HOME||'C:/Program Files/Java/jdk-22',source=path.join(mobile,'java/MobileGit.java'),sourceHash=hash(await fs.readFile(source)),meta=await fs.readFile(path.join(vendor,'helper.json'),'utf8').then(JSON.parse).catch(()=>null)
if(meta?.sourceHash!==sourceHash||!await fs.stat(path.join(vendor,'MobileGit.jar')).catch(()=>null)){
 const classes=path.join(vendor,'classes');await fs.mkdir(classes,{recursive:true});const jars=lock.artifacts.map(v=>path.join(vendor,v.file)).join(path.delimiter)
 execFileSync(path.join(javaHome,'bin/javac'),['-encoding','UTF-8','--release','17','-cp',jars,'-d',classes,source],{stdio:'inherit'})
 execFileSync(path.join(javaHome,'bin/jar'),['--create','--file',path.join(vendor,'MobileGit.jar'),'-C',classes,'.'],{stdio:'inherit'})
 await fs.writeFile(path.join(vendor,'helper.json'),JSON.stringify({sourceHash,release:17}))
}
await fs.copyFile(path.join(vendor,'MobileGit.jar'),path.join(out,'MobileGit.jar'))
