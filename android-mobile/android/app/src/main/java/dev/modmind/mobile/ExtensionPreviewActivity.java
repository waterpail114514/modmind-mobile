package dev.modmind.mobile;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.os.FileObserver;
import android.view.Gravity;
import android.webkit.CookieManager;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.TextView;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.Collections;
import java.util.Map;
import java.util.UUID;
import java.util.zip.ZipEntry;
import java.util.zip.ZipInputStream;

public final class ExtensionPreviewActivity extends Activity {
    private static final int LIMIT=16*1024*1024;
    private static final String CSP="default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'none'; frame-src 'none'; worker-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'";
    private static boolean directorySet;
    private final String host="p-"+UUID.randomUUID()+".modmind-preview.invalid";
    private WebView web;
    private FileObserver installedChanges;
    private String instance;
    private String installedInstance(File file,String id,String sha) {
        try{
            if(!id.matches("[a-z][a-z0-9-]{0,63}")||!file.isFile()||file.length()>1024*1024)return null;
            org.json.JSONArray rows=new org.json.JSONArray(new String(java.nio.file.Files.readAllBytes(file.toPath()),StandardCharsets.UTF_8));
            for(int i=0;i<rows.length();i++){
                JSONObject row=rows.getJSONObject(i);
                if(id.equals(row.getString("id"))&&row.getBoolean("enabled")&&sha.equals(row.getString("sha256")))return row.optString("instance",sha);
            }
        }catch(Exception ignored){}
        return null;
    }
    private boolean available(File file,String id,String sha){return instance!=null&&instance.equals(installedInstance(file,id,sha));}

    @Override public void onCreate(Bundle state){
        super.onCreate(state);
        if(!directorySet){WebView.setDataDirectorySuffix("extension-preview");directorySet=true;}
        TextView status=new TextView(this);
        status.setText("正在核对扩展包");status.setGravity(Gravity.CENTER);setContentView(status);
        String id=getIntent().getStringExtra("extension"),sha=getIntent().getStringExtra("sha256");
        File installed=new File(getFilesDir(),"home/.modmind-mobile/extension-store/installed.json");
        boolean needsInstallation=id!=null&&!id.isEmpty();
        if(needsInstallation){
            instance=installedInstance(installed,id,sha);
            installedChanges=new FileObserver(installed.getParent(),FileObserver.MOVED_TO|FileObserver.DELETE|FileObserver.CLOSE_WRITE){
                @Override public void onEvent(int event,String name){
                    if(installed.getName().equals(name)&&!available(installed,id,sha))runOnUiThread(()->finish());
                }
            };
            installedChanges.startWatching();
        }
        new Thread(()->{
            try{
                if(needsInstallation&&!available(installed,id,sha))throw new IOException("扩展已停用或发生变化");
                Map<String,byte[]> files=readArchive(new File(getIntent().getStringExtra("file")),getIntent().getStringExtra("sha256"));
                JSONObject manifest=new JSONObject(new String(files.get("manifest.json"),StandardCharsets.UTF_8));
                JSONObject config=new JSONObject().put("manifest",manifest).put("page",getIntent().getStringExtra("page")).put("dark",getIntent().getBooleanExtra("dark",false));
                config.put("allowDraft",needsInstallation&&id.equals(manifest.getString("id")));
                runOnUiThread(()->{if(!isFinishing()&&!isDestroyed())open(files,config);});
            }catch(Exception error){runOnUiThread(()->status.setText("预览失败 · "+error.getMessage()));}
        },"extension-preview-archive").start();
    }
    private Map<String,byte[]> readArchive(File file,String expected) throws Exception {
        long size=file.length();
        if(size<1||size>LIMIT)throw new IOException("扩展包超过预览容量");
        byte[] archive=java.nio.file.Files.readAllBytes(file.toPath());
        byte[] digest=MessageDigest.getInstance("SHA-256").digest(archive);
        StringBuilder hex=new StringBuilder();
        for(byte value:digest)hex.append(String.format(java.util.Locale.ROOT,"%02x",value));
        if(!hex.toString().equals(expected))throw new IOException("扩展产物摘要已变化");
        Map<String,byte[]> files=new java.util.HashMap<>();
        int count=0,total=0;byte[] buffer=new byte[8192];
        try(ZipInputStream zip=new ZipInputStream(new ByteArrayInputStream(archive))){
            ZipEntry entry;
            while((entry=zip.getNextEntry())!=null){
                if(++count>512)throw new IOException("扩展包含过多文件");
                String name=entry.getName();
                boolean keep=name.equals("manifest.json")||name.equals("renderer.js")||name.equals("renderer.css")||name.startsWith("assets/")&&assetType(name)!=null;
                ByteArrayOutputStream output=keep?new ByteArrayOutputStream():null;
                int n;
                while((n=zip.read(buffer))!=-1){
                    total+=n;if(total>LIMIT)throw new IOException("展开的预览包过大");
                    if(keep)output.write(buffer,0,n);
                }
                if(keep&&files.put(name,output.toByteArray())!=null)throw new IOException("扩展包文件名重复");
            }
        }
        if(!files.containsKey("manifest.json")||!files.containsKey("renderer.js")||!files.containsKey("renderer.css"))throw new IOException("扩展包缺少页面文件");
        return files;
    }
    private static String assetType(String path){
        String suffix=path.substring(path.lastIndexOf('.')+1).toLowerCase(java.util.Locale.ROOT);
        switch(suffix){
            case "png":case "webp":case "gif":return "image/"+suffix;
            case "jpg":case "jpeg":return "image/jpeg";
            case "woff":case "woff2":case "ttf":return "font/"+suffix;
            default:return null;
        }
    }
    private static byte[] utf8(String text){return text.getBytes(StandardCharsets.UTF_8);}
    private static WebResourceResponse reply(String type,InputStream bytes){
        Map<String,String> headers=new java.util.HashMap<>();
        headers.put("Content-Security-Policy",CSP);headers.put("Cache-Control","no-store");headers.put("X-Content-Type-Options","nosniff");
        return new WebResourceResponse(type,type.startsWith("text/")||type.equals("application/javascript")?"UTF-8":null,200,"OK",headers,bytes);
    }
    private void open(Map<String,byte[]> files,JSONObject config){
        web=new WebView(this);
        WebSettings settings=web.getSettings();
        settings.setJavaScriptEnabled(true);settings.setDomStorageEnabled(false);settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);settings.setBlockNetworkLoads(true);settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        if(android.os.Build.VERSION.SDK_INT>=33)settings.setAlgorithmicDarkeningAllowed(false);
        CookieManager.getInstance().setAcceptCookie(false);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        final String prefix="modmind-feature://"+config.optJSONObject("manifest").optString("id")+"/";
        final byte[] html=utf8("<!doctype html><html lang='zh-CN'><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>扩展页面预览</title><style>*{box-sizing:border-box}body{margin:0;font:15px system-ui;background:var(--theme-panel);color:var(--theme-text)}button,select,textarea,input{font:inherit}</style><link rel='stylesheet' href='/renderer.css'><body><main id='root'>当前包未注册界面</main><script src='/config.js'></script><script src='/host.js'></script></body></html>");
        web.setWebViewClient(new WebViewClient(){
            @Override public boolean shouldOverrideUrlLoading(WebView view,WebResourceRequest request){
                Uri url=request.getUrl();
                if(config.optBoolean("allowDraft")&&request.isForMainFrame()&&request.hasGesture()&&"https".equals(url.getScheme())&&host.equals(url.getHost())&&"/workbench-draft".equals(url.getPath())&&url.toString().length()<50000){
                    String text=url.getQueryParameter("text");
                    if(text!=null&&!text.trim().isEmpty()&&text.length()<=4000){
                        new android.app.AlertDialog.Builder(ExtensionPreviewActivity.this)
                            .setTitle("保存扩展的工作台草稿？").setMessage(text).setNegativeButton("取消",null)
                            .setPositiveButton("保留草稿",(dialog,which)->{
                                try{
                                    String extension=getIntent().getStringExtra("extension");
                                    File state=new File(getFilesDir(),"home/.modmind-mobile/extension-store/installed.json");
                                    if(!available(state,extension,getIntent().getStringExtra("sha256")))throw new IOException("扩展已停用");
                                    ExtensionRequests.access(ExtensionPreviewActivity.this,getIntent().getStringExtra("project"),"save",extension,text);
                                    finish();
                                }catch(Exception error){android.widget.Toast.makeText(ExtensionPreviewActivity.this,error.getMessage(),android.widget.Toast.LENGTH_LONG).show();}
                            }).show();
                    }
                }
                return true;
            }
            @Override public WebResourceResponse shouldInterceptRequest(WebView view,WebResourceRequest request){
                Uri uri=request.getUrl();
                if("GET".equals(request.getMethod())&&"https".equals(uri.getScheme())&&host.equals(uri.getEncodedAuthority())){
                    String path=uri.getPath();
                    try{
                        if("/".equals(path))return reply("text/html",new ByteArrayInputStream(html));
                        if("/host.js".equals(path))return reply("application/javascript",getAssets().open("extension-preview.js"));
                        if("/config.js".equals(path))return reply("application/javascript",new ByteArrayInputStream(utf8("window.previewConfig="+config+";")));
                        if("/renderer.css".equals(path)||"/renderer.js".equals(path)){
                            byte[] code=files.get(path.substring(1));
                            String rewritten=new String(code,StandardCharsets.UTF_8).replace(prefix,"/");
                            return reply(path.endsWith(".css")?"text/css":"application/javascript",new ByteArrayInputStream(utf8(rewritten)));
                        }
                        if(path!=null&&path.startsWith("/assets/")&&files.containsKey(path.substring(1))){
                            return reply(assetType(path),new ByteArrayInputStream(files.get(path.substring(1))));
                        }
                    }catch(IOException ignored){}
                }
                return new WebResourceResponse("text/plain","UTF-8",404,"Unavailable",Collections.emptyMap(),new ByteArrayInputStream(new byte[0]));
            }
            @Override public boolean onRenderProcessGone(WebView view,android.webkit.RenderProcessGoneDetail detail){
                finish();return true;
            }
        });
        FrameLayout frame=new FrameLayout(this);frame.setFitsSystemWindows(true);
        frame.setBackgroundColor(config.optBoolean("dark")?Color.BLACK:Color.WHITE);
        int width=getIntent().getBooleanExtra("narrow",false)?Math.min(getResources().getDisplayMetrics().widthPixels,Math.round(320*getResources().getDisplayMetrics().density)):-1;
        frame.addView(web,new FrameLayout.LayoutParams(width,-1,Gravity.CENTER));setContentView(frame);
        web.loadUrl("https://"+host+"/");
    }
    @Override protected void onPause(){if(web!=null)web.onPause();super.onPause();}
    @Override protected void onResume(){super.onResume();if(web!=null)web.onResume();}
    @Override protected void onStop(){super.onStop();if(!isChangingConfigurations())finish();}
    @Override protected void onDestroy(){
        if(installedChanges!=null)installedChanges.stopWatching();
        if(web!=null){((android.view.ViewGroup)web.getParent()).removeView(web);web.destroy();web=null;}
        super.onDestroy();
    }
}
