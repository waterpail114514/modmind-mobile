package dev.modmind.mobile;

import android.content.Context;
import android.content.SharedPreferences;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.media.MediaExtractor;
import android.media.MediaFormat;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import org.json.JSONObject;
import java.io.*;
import java.util.HashMap;
import java.util.Locale;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class MobileWallpaper {
    private final File directory;
    private final Context app;
    private final SharedPreferences prefs;
    private static final long LIMIT=8L*1024*1024;
    private static final Pattern NAME=Pattern.compile("[a-f0-9-]{36}\\.(?:jpg|mp4)");
    MobileWallpaper(Context context){
        app=context.getApplicationContext();
        directory=new File(app.getFilesDir(),"appearance");
        prefs=app.getSharedPreferences("mobile-wallpaper",Context.MODE_PRIVATE);
        String active=prefs.getString("file","");
        File[] stale=directory.listFiles();
        if(stale!=null)for(File file:stale){
            String name=file.getName();
            if(!name.equals(active)&&(NAME.matcher(name).matches()||name.matches("selection-[0-9]+\\.part"))&&System.currentTimeMillis()-file.lastModified()>3600000)file.delete();
        }
    }
    synchronized JSONObject state() throws Exception {
        String name=prefs.getString("file",""),kind=prefs.getString("kind","default");
        JSONObject value=new JSONObject().put("kind",kind).put("color",prefs.getString("color","#608080"));
        if(NAME.matcher(name).matches()&&new File(directory,name).isFile())value.put("url","/wallpaper/"+name);
        else if(kind.equals("video")||kind.equals("image"))value.put("kind","default");
        return value;
    }
    private void select(String kind,String name,String color)throws IOException{
        String old=prefs.getString("file","");
        if(!prefs.edit().putString("kind",kind).putString("file",name).putString("color",color).commit())
            throw new IOException("背景设置保存失败");
        if(!old.equals(name)&&NAME.matcher(old).matches())new File(directory,old).delete();
    }
    synchronized JSONObject plain(String color) throws Exception {
        if(color!=null&&!color.matches("#[a-fA-F0-9]{6}"))throw new IOException("背景色无效");
        select(color==null?"default":"color","",color==null?prefs.getString("color","#608080"):color);
        return state();
    }
    private void checkVideo(File file)throws IOException{
        // Accept MP4 containers with a single bounded video track that WebView can play.
        byte[] header=new byte[12];
        try(DataInputStream input=new DataInputStream(new FileInputStream(file))){input.readFully(header);}
        if(header[4]!='f'||header[5]!='t'||header[6]!='y'||header[7]!='p')throw new IOException("请选择 MP4 视频");
        MediaExtractor media=new MediaExtractor();
        try{
            media.setDataSource(file.getPath());
            int track=-1;
            for(int i=0;i<media.getTrackCount();i++){
                MediaFormat format=media.getTrackFormat(i);
                String mime=format.getString(MediaFormat.KEY_MIME);
                if(mime==null||!mime.startsWith("video/"))continue;
                if(track>=0||!mime.equals("video/avc"))throw new IOException("请选择单视频轨 H.264 MP4");
                long duration=format.containsKey(MediaFormat.KEY_DURATION)?format.getLong(MediaFormat.KEY_DURATION):0;
                int width=format.getInteger(MediaFormat.KEY_WIDTH),height=format.getInteger(MediaFormat.KEY_HEIGHT);
                if(width<1||height<1||Math.max(width,height)>1280||(long)width*height>1280*720||duration<1||duration>15000000)
                    throw new IOException("背景视频上限为 720p、15 秒");
                track=i;
            }
            if(track<0)throw new IOException("文件缺少视频轨");
            media.selectTrack(track);
            int frames=0;
            while(media.getSampleTime()>=0){
                if(++frames>450||media.getSampleTime()>15000000)throw new IOException("背景视频最多 450 帧和 15 秒");
                if(!media.advance())break;
            }
            if(frames==0)throw new IOException("视频没有可播放画面");
        }finally{media.release();}
    }
    synchronized JSONObject install(Uri source,String kind)throws Exception{
        if(!"content".equals(source.getScheme())||!kind.matches("image|video"))throw new IOException("请选择系统文件");
        if(!directory.isDirectory()&&!directory.mkdirs())throw new IOException("背景目录不可用");
        File input=File.createTempFile("selection-",".part",directory);
        File result=new File(directory,UUID.randomUUID().toString()+(kind.equals("image")?".jpg":".mp4"));
        boolean installed=false;
        try{
            try(InputStream in=app.getContentResolver().openInputStream(source);OutputStream out=new FileOutputStream(input)){
                if(in==null)throw new IOException("系统无法读取该文件");
                long size=0;int count;byte[] buf=new byte[32768];
                while((count=in.read(buf))!=-1){size+=count;if(size>LIMIT)throw new IOException("背景文件最大 8 MiB");out.write(buf,0,count);}
            }
            if(kind.equals("image")){
                BitmapFactory.Options bounds=new BitmapFactory.Options();bounds.inJustDecodeBounds=true;
                BitmapFactory.decodeFile(input.getPath(),bounds);
                if(bounds.outWidth<1||bounds.outHeight<1||Math.max(bounds.outWidth,bounds.outHeight)>4096||(long)bounds.outWidth*bounds.outHeight>8*1024*1024)
                    throw new IOException("背景图片最多 800 万像素、单边 4096");
                BitmapFactory.Options options=new BitmapFactory.Options();options.inSampleSize=1;
                while(Math.max(bounds.outWidth,bounds.outHeight)/options.inSampleSize>1600)options.inSampleSize*=2;
                Bitmap bitmap=BitmapFactory.decodeFile(input.getPath(),options);
                if(bitmap==null)throw new IOException("图片解码失败");
                try(OutputStream out=new FileOutputStream(result)){if(!bitmap.compress(Bitmap.CompressFormat.JPEG,88,out))throw new IOException("无法保存背景图片");}
                finally{bitmap.recycle();}
            }else{checkVideo(input);if(!input.renameTo(result))throw new IOException("无法保存背景视频");}
            select(kind,result.getName(),prefs.getString("color","#608080"));installed=true;
            return state();
        }finally{input.delete();if(!installed)result.delete();}
    }
    synchronized WebResourceResponse open(String name,String range) {
        if(!NAME.matcher(name).matches()||!name.equals(prefs.getString("file","")))return StudioResources.missing();
        File file=new File(directory,name);long length=file.length(),start=0,end=length-1;
        if(length<=0||length>LIMIT)return StudioResources.missing();
        boolean partial=range!=null;
        try {
            if(partial){
                Matcher m=Pattern.compile("bytes=(\\d+)-(\\d*)").matcher(range);
                if(!m.matches())return StudioResources.missing();
                start=Long.parseLong(m.group(1));
                if(!m.group(2).isEmpty())end=Math.min(end,Long.parseLong(m.group(2)));
                if(start>end)return StudioResources.missing();
            }
            FileInputStream input=new FileInputStream(file);
            try{input.getChannel().position(start);}catch(Exception e){input.close();throw e;}
            final long count=end-start+1;
            InputStream slice=new FilterInputStream(input){
                long remaining=count;
                @Override public int read(byte[] bytes,int off,int len)throws IOException{
                    if(remaining==0)return -1;
                    int n=super.read(bytes,off,(int)Math.min(len,remaining));if(n>0)remaining-=n;return n;
                }
                @Override public int read()throws IOException{if(remaining==0)return -1;int n=super.read();if(n>=0)remaining--;return n;}
            };
            HashMap<String,String> headers=new HashMap<>();
            headers.put("Cache-Control","no-store");headers.put("Content-Length",Long.toString(count));headers.put("Accept-Ranges","bytes");
            headers.put("Cross-Origin-Resource-Policy","same-origin");headers.put("X-Content-Type-Options","nosniff");
            if(partial)headers.put("Content-Range",String.format(Locale.ROOT,"bytes %d-%d/%d",start,end,length));
            return new WebResourceResponse(name.endsWith(".mp4")?"video/mp4":"image/jpeg",null,partial?206:200,partial?"Partial Content":"OK",headers,slice);
        }catch(Exception e){return StudioResources.missing();}
    }
}
