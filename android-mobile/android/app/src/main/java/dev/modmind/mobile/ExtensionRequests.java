package dev.modmind.mobile;

import android.content.Context;
import android.util.AtomicFile;
import org.json.JSONObject;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.nio.charset.StandardCharsets;
import java.util.UUID;

/** A single user-reviewed draft per project. Both Android processes lock the
 * same file. No package code has a handle to this directory or channel. */
final class ExtensionRequests {
    static synchronized JSONObject access(Context context,String project,String operation,String reference,String text) throws Exception {
        if(project==null||!project.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}"))throw new IOException("工作台项目无效");
        File root=new File(context.getFilesDir().getCanonicalFile(),"home/.modmind-mobile/projects/"+project);
        if(!root.isDirectory()||!root.getCanonicalFile().equals(root.getAbsoluteFile()))throw new IOException("工作台项目已关闭");
        File directory=new File(root,".modmind/extension-inbox");
        if(!directory.getCanonicalFile().equals(directory.getAbsoluteFile()))throw new IOException("扩展请求目录无效");
        if(!directory.isDirectory()&&!"save".equals(operation))return new JSONObject();
        if(!directory.isDirectory()&&!directory.mkdirs())throw new IOException("无法保存扩展请求");
        File guard=new File(directory,"lock"),record=new File(directory,"draft.json");
        if(!guard.getCanonicalFile().equals(guard)||!record.getCanonicalFile().equals(record))throw new IOException("扩展请求文件无效");
        try(RandomAccessFile handle=new RandomAccessFile(guard,"rw");FileLock lock=handle.getChannel().lock()){
            AtomicFile file=new AtomicFile(record);
            JSONObject existing=new JSONObject();
            if(record.isFile()||new File(record+".bak").isFile()){
                if(record.length()>32768)throw new IOException("扩展请求超出容量");
                existing=new JSONObject(new String(file.readFully(),StandardCharsets.UTF_8));
            }
            if("read".equals(operation))return existing;
            if("remove".equals(operation)){
                if(!existing.optString("id").equals(reference))throw new IOException("扩展请求已变化");
                file.delete();return new JSONObject();
            }
            if(!"save".equals(operation)||reference==null||!reference.matches("[a-z][a-z0-9-]{0,63}")||
                text==null||text.trim().isEmpty()||text.length()>4000||text.matches("(?s).*[\\p{Cntrl}&&[^\\n\\r\\t]].*"))throw new IOException("扩展草稿无效");
            if(existing.has("id"))throw new IOException("请先处理上一份工作台草稿");
            JSONObject next=new JSONObject().put("id",UUID.randomUUID().toString()).put("extension",reference).put("text",text);
            FileOutputStream out=file.startWrite();
            try{out.write(next.toString().getBytes(StandardCharsets.UTF_8));file.finishWrite(out);}
            catch(IOException e){file.failWrite(out);throw e;}
            return next;
        }
    }
}
