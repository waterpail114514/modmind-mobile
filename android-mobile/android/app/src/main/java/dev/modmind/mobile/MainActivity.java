package dev.modmind.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.ContentValues;
import android.content.Intent;
import android.content.ClipData;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.graphics.Color;
import android.net.Uri;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.OpenableColumns;
import android.util.Base64;
import android.view.View;
import android.view.WindowInsets;
import android.view.WindowInsetsController;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import androidx.webkit.WebViewAssetLoader;
import androidx.webkit.WebViewCompat;
import androidx.webkit.WebViewFeature;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.zip.ZipOutputStream;

public final class MainActivity extends Activity {
    private GameInstanceBinding gameInstances;
    private String notificationRequest;
    private RemoteJobNotifications remoteNotices;
    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] results) {
        super.onRequestPermissionsResult(requestCode, permissions, results);
        if (requestCode == 57 && notificationRequest != null) { String id = notificationRequest; notificationRequest = null; try { reply(id, new JSONObject().put("allowed", results.length > 0 && results[0] == PackageManager.PERMISSION_GRANTED), null); } catch (Exception ignored) { } }
    }
    private static final String ORIGIN = "https://appassets.androidplatform.net";
    private final ExecutorService workers = Executors.newFixedThreadPool(3);
    private WebView web;
    private boolean activityPaused;
    private FrameLayout root;
    private String token;
    private MobileWallpaper wallpaper;
    private String wallpaperRequest,wallpaperKind;
    private String importRequest;
    private String importProject;
    private String importKind;
    private String importPackId;
    private String importSha256;
    private String importDirectory;
    private String permissionRequest;
    private MobileLink mobileLink;

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        remoteNotices = new RemoteJobNotifications(this);
        remoteNotices.receiveTap(getIntent());
        gameInstances=new GameInstanceBinding(this);
        mobileLink = new MobileLink(getApplicationContext(), new MobileLinkExchange.LocalFiles() {
            @Override public File artifact(String id) throws Exception { return linkArtifact(id); }
            @Override public JSONObject preview(File file, String name) throws Exception { return linkPreview(file, name); }
            @Override public JSONObject saveArtifact(File file, String name) throws Exception {
                try (InputStream input = new FileInputStream(file)) { return saveDownload(input, name, "application/octet-stream"); }
            }
        });
        token = getPreferences(MODE_PRIVATE).getString("runtimeToken", null);
        if (token == null) {
            byte[] bytes = new byte[32]; new SecureRandom().nextBytes(bytes);
            StringBuilder value = new StringBuilder(); for (byte b : bytes) value.append(String.format("%02x", b));
            token = value.toString(); getPreferences(MODE_PRIVATE).edit().putString("runtimeToken", token).apply();
        }
        getWindow().setStatusBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarColor(Color.TRANSPARENT);
        getWindow().setNavigationBarContrastEnforced(false);
        if (android.os.Build.VERSION.SDK_INT >= 30) getWindow().setDecorFitsSystemWindows(false);
        root = new FrameLayout(this);
        web = new WebView(this); root.addView(web, new FrameLayout.LayoutParams(-1, -1)); setContentView(root);
        root.setOnApplyWindowInsetsListener((view, insets) -> {
            if (android.os.Build.VERSION.SDK_INT >= 30) {
                android.graphics.Insets bars = insets.getInsets(WindowInsets.Type.systemBars() | WindowInsets.Type.displayCutout());
                android.graphics.Insets ime = insets.getInsets(WindowInsets.Type.ime());
                view.setPadding(bars.left, bars.top, bars.right, Math.max(bars.bottom, ime.bottom));
            } else view.setPadding(insets.getSystemWindowInsetLeft(), insets.getSystemWindowInsetTop(), insets.getSystemWindowInsetRight(), insets.getSystemWindowInsetBottom());
            return insets;
        });
        web.getSettings().setJavaScriptEnabled(true); web.getSettings().setDomStorageEnabled(true);
        web.getSettings().setAllowFileAccess(false); web.getSettings().setAllowContentAccess(false);
        web.getSettings().setMixedContentMode(android.webkit.WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        WebViewAssetLoader loader = new WebViewAssetLoader.Builder().addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();
        boolean scopedBridge = WebViewFeature.isFeatureSupported(WebViewFeature.WEB_MESSAGE_LISTENER);
        StudioResources studios = new StudioResources(this);
        wallpaper = new MobileWallpaper(this);
        web.setWebViewClient(new WebViewClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if ("https".equals(uri.getScheme()) && "appassets.androidplatform.net".equals(uri.getHost()) && uri.getPath()!=null && uri.getPath().startsWith("/wallpaper/"))
                    {
                        String range=null;
                        for(java.util.Map.Entry<String,String> header:request.getRequestHeaders().entrySet())
                            if(header.getKey().equalsIgnoreCase("Range"))range=header.getValue();
                        return wallpaper.open(uri.getPath().substring("/wallpaper/".length()),range);
                    }
                if (StudioResources.HOST.equals(uri.getHost())) return scopedBridge ? studios.open(uri) : StudioResources.missing();
                if (!"https".equals(uri.getScheme()) || !"appassets.androidplatform.net".equals(uri.getHost())
                        || uri.getPath() == null || !uri.getPath().startsWith("/assets/web/")) return StudioResources.missing();
                WebResourceResponse response = loader.shouldInterceptRequest(uri);
                return response != null ? response : StudioResources.missing();
            }
            @Override public void onPageFinished(WebView view,String url) {
                if(url.startsWith(ORIGIN+"/assets/web/"))notifyActivityVisibility();
            }
            @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (!request.isForMainFrame()) return !(scopedBridge && StudioResources.isEntry(uri));
                return !(ORIGIN + "/assets/web/index.html").equals(uri.toString());
            }
        });
        web.setWebChromeClient(new WebChromeClient());
        Bridge bridge = new Bridge();
        if (scopedBridge) {
            WebViewCompat.addWebMessageListener(web, "ModMindTransport", java.util.Collections.singleton(ORIGIN),
                (view, message, sourceOrigin, mainFrame, replyProxy) -> {
                    if (!mainFrame || !ORIGIN.equals(sourceOrigin.toString())) return;
                    String data = message.getData();
                    if (data == null || data.length() > 2 * 1048576 + 256) return;
                    try {
                        JSONObject envelope = new JSONObject(data);
                        bridge.invoke(envelope.getString("id"), envelope.getString("method"), envelope.getString("input"));
                    } catch (org.json.JSONException ignored) { }
                });
        } else web.addJavascriptInterface(bridge, "ModMindNative");
        web.loadUrl(ORIGIN + "/assets/web/index.html");
        receiveLogin(getIntent());
    }
    private void notifyActivityVisibility(){
        if(web!=null && web.getUrl()!=null && web.getUrl().startsWith(ORIGIN+"/assets/web/")){
            web.evaluateJavascript("window.__modmindActivityPaused="+activityPaused+";window.dispatchEvent(new Event('modmind:visibility'))",null);
        }
    }
    @Override protected void onPause(){
        RemoteJobNotifications.activityVisible=false;
        activityPaused=true;notifyActivityVisibility();if(web!=null)web.onPause();super.onPause();
    }
    @Override protected void onResume(){
        RemoteJobNotifications.activityVisible=true;
        super.onResume();if(gameInstances!=null)workers.execute(gameInstances::prune);activityPaused=false;if(web!=null)web.onResume();notifyActivityVisibility();
    }
    @Override protected void onNewIntent(Intent intent) {
        super.onNewIntent(intent); setIntent(intent); receiveLogin(intent); remoteNotices.receiveTap(intent);
        if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('modmind-remote-tap'))", null);
    }
    private void receiveLogin(Intent intent) {
        Uri callback = intent == null ? null : intent.getData();
        if (callback == null || !"top.ether-studio.modmind".equals(callback.getScheme())) return;
        workers.execute(() -> {
            mobileLink.completeLogin(callback);
            runOnUiThread(() -> { if (web != null) web.evaluateJavascript("window.dispatchEvent(new Event('modmind-link-change'))", null); });
        });
        intent.setData(null);
    }
    @Override public void onBackPressed() {
        web.evaluateJavascript("Boolean(window.__modmindBack && window.__modmindBack())", handled -> { if (!"true".equals(handled)) moveTaskToBack(true); });
    }
    private void reply(String id, Object value, Throwable error) {
        try {
            JSONObject packet = new JSONObject(); packet.put("ok", error == null);
            if (error == null) packet.put("value", value == null ? JSONObject.NULL : value);
            else { JSONObject failure = new JSONObject(); failure.put("message", error instanceof java.net.SocketTimeoutException ? "本地环境没有响应，请重新连接" : error.getMessage() == null ? "本地操作未完成" : error.getMessage()); packet.put("error", failure); }
            runOnUiThread(() -> web.evaluateJavascript("window.__modmindReply && window.__modmindReply(" + JSONObject.quote(id) + "," + packet + ")", null));
        } catch (Exception ignored) { }
    }
    private HttpURLConnection connection(String endpoint, String method) throws Exception {
        HttpURLConnection request = (HttpURLConnection) new URL("http://127.0.0.1:19086" + endpoint).openConnection();
        request.setRequestMethod(method); request.setConnectTimeout(1500); request.setReadTimeout(15000); request.setRequestProperty("x-modmind-token", token); return request;
    }
    private String responseText(HttpURLConnection request) throws Exception {
        InputStream input = request.getResponseCode() < 400 ? request.getInputStream() : request.getErrorStream();
        if (input == null) throw new IOException("本地服务未返回结果");
        try (input; ByteArrayOutputStream bytes = new ByteArrayOutputStream()) {
            copy(input, bytes); String value = bytes.toString("UTF-8");
            if (request.getResponseCode() >= 400) {
                JSONObject body = new JSONObject(value); throw new IOException(body.optJSONObject("error") != null ? body.getJSONObject("error").optString("message", value) : value);
            }
            return value;
        } finally { request.disconnect(); }
    }
    private static void copy(InputStream input, OutputStream output) throws IOException {
        byte[] buffer = new byte[65536]; int count;
        while ((count = input.read(buffer)) != -1) output.write(buffer, 0, count);
    }
    private File linkArtifact(String id) throws Exception {
        if (!id.matches("[a-f0-9-]{36}")) throw new IOException("产物标识无效");
        JSONObject artifact = new JSONObject(responseText(connection("/artifact/" + id + "?metadata=1", "GET")));
        return localArtifact(id,artifact);
    }
    private File localArtifact(String id, JSONObject artifact) throws Exception {
        String name = artifact.getString("name");
        if (!id.equals(artifact.getString("id")) || !name.matches("[A-Za-z0-9_.-]{1,180}")) throw new IOException("交接包文件无效");
        File directory = new File(getFilesDir(), "home/.modmind-mobile/artifacts/" + id).getCanonicalFile();
        File file = new File(directory, name).getCanonicalFile();
        if (!file.getParentFile().equals(directory) || !file.isFile() || file.length() != artifact.getLong("size"))
            throw new IOException("工程交接包已移除，请重新生成");
        return file;
    }
    private JSONObject linkPreview(File file, String name) throws Exception {
        HttpURLConnection request = connection("/import-project?name=" + Uri.encode(name), "POST");
        request.setReadTimeout(90000);
        request.setDoOutput(true);
        request.setFixedLengthStreamingMode(file.length());
        try {
            try (InputStream input = new FileInputStream(file); OutputStream output = request.getOutputStream()) { copy(input, output); }
            return new JSONObject(responseText(request));
        } finally { request.disconnect(); }
    }
    private JSONObject environment() throws Exception {
        JSONObject state = new JSONObject(); state.put("bundled", true);
        try {
            HttpURLConnection request = connection("/health", "GET"); request.setReadTimeout(2000);
            JSONObject value = new JSONObject(responseText(request));
            state.put("connected", true); state.put("version", value.optString("version")); state.put("node", value.optString("node")); state.put("java", value.optBoolean("java"));
        } catch (Exception failure) { state.put("connected", false); state.put("message", RuntimeService.error == null ? "本地环境尚未启动" : RuntimeService.error); }
        return state;
    }
    private void prepareEnvironment() {
        startForegroundService(new Intent(this, RuntimeService.class).putExtra("token", token));
    }
    final class Bridge {
        @JavascriptInterface public void invoke(String id, String method, String json) {
            if (id.length() > 80 || json.length() > 1048576) { reply(id, null, new IOException("请求超过容量限制")); return; }
            workers.execute(() -> {
                try {
                    JSONObject input = new JSONObject(json);
                    switch (method) {
                        case "installAppUpdate": {
                            JSONObject installed = AppUpdateInstaller.install(MainActivity.this);
                            reply(id, installed, null); break;
                        }
                        case "environment": reply(id, environment(), null); break;
                        case "link": reply(id, mobileLink.execute(input), null); break;
                        case "bundledLicenses": reply(id, BundledLicenses.read(MainActivity.this, input), null); break;
                        case "appearance": { int scale = Math.max(80, Math.min(125, input.optInt("fontScale", 100))); runOnUiThread(() -> web.getSettings().setTextZoom(scale)); reply(id, new JSONObject(), null); break; }
                        case "remoteNoticeSettings": remoteNotices.configure(input.optBoolean("enabled")); reply(id,new JSONObject(),null); break;
                        case "viewRemoteTask": RemoteJobNotifications.visibleJob=input.optString("jobId"); reply(id,new JSONObject(),null); break;
                        case "remoteNoticeTap": reply(id,remoteNotices.pendingTap(input.optString("consumed")),null); break;
                        case "notificationPermission": {
                            if (android.os.Build.VERSION.SDK_INT < 33 || checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) == PackageManager.PERMISSION_GRANTED) reply(id, new JSONObject().put("allowed", true), null);
                            else { notificationRequest = id; runOnUiThread(() -> requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 57)); } break;
                        }
                        case "connect": if (!environment().optBoolean("connected")) prepareEnvironment(); reply(id, environment(), null); break;
                        case "rpc": {
                            HttpURLConnection request = connection("/rpc", "POST"); request.setDoOutput(true); request.setRequestProperty("Content-Type", "application/json");
                            String action = input.optString("action");
                            JSONObject arguments = input.optJSONObject("input");
                            String operation = arguments == null ? "" : arguments.optString("operation");
                            if ("account".equals(action) || "write".equals(action) && "export".equals(operation)) request.setReadTimeout(120000);
                            if ("project".equals(action) && operation.startsWith("server_pack")) request.setReadTimeout(45000);
                            if ("project".equals(action) && "developer_export".equals(operation)) request.setReadTimeout(125000);
                            if ("project".equals(action) && operation.startsWith("pack_world_")) request.setReadTimeout(60000);
                            try (OutputStream output = request.getOutputStream()) { output.write(input.toString().getBytes(StandardCharsets.UTF_8)); }
                            reply(id, new JSONObject(responseText(request)), null); break;
                        }
                        case "export": reply(id, exportArtifact(input.getString("artifactId")), null); break;
                        case "share": shareArtifact(id, input.getString("artifactId")); break;
                        case "extensionDraft": {
                            String action=input.getString("operation");
                            if(!action.equals("read")&&!action.equals("remove"))throw new IOException("扩展请求操作无效");
                            reply(id,ExtensionRequests.access(MainActivity.this,input.getString("projectId"),action,input.optString("id"),null),null);
                            break;
                        }
                        case "extensionPreview": {
                            String artifactId=input.getString("artifactId");
                            if(!artifactId.matches("[a-f0-9-]{36}"))throw new IOException("扩展产物标识无效");
                            JSONObject meta=new JSONObject(responseText(connection("/artifact/"+artifactId+"?metadata=1","GET")));
                            if(!meta.getString("projectId").equals(input.getString("projectId")))throw new IOException("请选择当前工程的构建产物");
                            File file=localArtifact(artifactId,meta);
                            if(!file.getName().matches(".+\\.mm(feature|studio)"))throw new IOException("请选择构建后的扩展包");
                            Intent preview=new Intent(MainActivity.this,ExtensionPreviewActivity.class)
                                .putExtra("file",file.getPath()).putExtra("sha256",meta.getString("sha256"))
                                .putExtra("dark",input.optBoolean("dark")).putExtra("narrow",input.optBoolean("narrow"))
                                .putExtra("page",input.optString("page")).putExtra("extension",input.optString("extension")).putExtra("project",input.getString("projectId"));
                            runOnUiThread(()->{try{startActivity(preview);reply(id,new JSONObject(),null);}catch(Exception ex){reply(id,null,ex);}});
                            break;
                        }
                        case "wallpaper": {
                            String operation=input.optString("operation","read");
                            if("read".equals(operation)){reply(id,wallpaper.state(),null);break;}
                            if("reset".equals(operation)||"color".equals(operation)){reply(id,wallpaper.plain("reset".equals(operation)?null:input.getString("color")),null);break;}
                            if(!operation.matches("image|video"))throw new IOException("背景类型无效");
                            runOnUiThread(()->{
                                try{
                                    if(wallpaperRequest!=null)throw new IOException("正在选择背景");
                                    Intent picker=new Intent(Intent.ACTION_OPEN_DOCUMENT).addCategory(Intent.CATEGORY_OPENABLE);
                                    picker.setType(operation.equals("image")?"image/*":"video/mp4");
                                    wallpaperRequest=id;wallpaperKind=operation;
                                    try{startActivityForResult(picker,64);}catch(RuntimeException failure){wallpaperRequest=null;throw failure;}
                                }catch(Exception error){reply(id,null,error);}
                            });
                            break;
                        }
                        case "publishingAccount": {
                            PublishingAccounts accounts = new PublishingAccounts(MainActivity.this,input);
                            if (!input.optBoolean("edit")) { reply(id,accounts.status(),null); break; }
                            runOnUiThread(()->{
                                try {accounts.edit(MainActivity.this,(result,error)->reply(id,result,error));}
                                catch(Exception error){reply(id,null,error);}
                            });
                            break;
                        }
                        case "providerAccount":{
                            PublishingAccounts provider=new PublishingAccounts(MainActivity.this);
                            if(!input.optBoolean("edit")){reply(id,provider.status(),null);break;}
                            runOnUiThread(()->{
                                try{provider.edit(MainActivity.this,(status,failure)->{
                                    if(failure!=null){reply(id,null,failure);return;}
                                    workers.execute(()->{
                                        try{
                                            HttpURLConnection sync=connection("/internal/provider-credentials","POST");
                                            try{
                                                sync.setDoOutput(true);
                                                try(OutputStream out=sync.getOutputStream()){out.write(provider.runtimeProvider().toString().getBytes(StandardCharsets.UTF_8));}
                                                responseText(sync);
                                            }finally{sync.disconnect();}
                                            reply(id,status,null);
                                        }catch(Exception ex){reply(id,null,new IOException("凭据已保存到本机，重新连接环境后生效"));}
                                    });
                                });}catch(Exception ex){reply(id,null,ex);}
                            });
                            break;
                        }
                        case "pickMod":
                        case "pickVerifiedMod":
                        case "pickProject":
                        case "pickProjectFolder":
                        case "pickAsset":
                        case "pickGameInstance":
                        case "pickSoundFolder":
                        case "pickDataPack":
                        case "pickResourcePack":
                        case "pickShaderPack":
                        case "pickResourceAsset":
                        case "pickServerCore":
                        case "pickSkillFile":
                        case "pickSkillFolder":
                            runOnUiThread(() -> pickDocument(id, method, input)); break;
                        case "refreshGameInstance": reply(id,gameInstances.bind(input.getString("projectId"),null),null);break;
                        case "forgetGameInstance": gameInstances.forget(input.getString("projectId"));reply(id,new JSONObject(),null);break;
                        case "previewAsset": reply(id, previewAsset(input), null); break;
                        case "openUrl": {
                            Uri uri = Uri.parse(input.getString("url"));
                            if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getUserInfo() != null) throw new IOException("链接无效");
                            runOnUiThread(() -> {
                                try {
                                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                                    reply(id, new JSONObject(), null);
                                } catch (ActivityNotFoundException | SecurityException error) {
                                    reply(id, null, new IOException("无法打开外部链接", error));
                                }
                            });
                            break;
                        }
                        case "theme": runOnUiThread(() -> setBarTheme(input.optBoolean("dark"), input.optString("canvas"))); reply(id, new JSONObject(), null); break;
                        default: throw new IOException("未开放的安卓操作");
                    }
                } catch (Throwable error) { reply(id, null, error); }
            });
        }
    }
    private void pickDocument(String id, String method, JSONObject input) {
        if (importRequest != null) {
            reply(id, null, new IOException("已有文件选择正在进行"));
            return;
        }
        try {
            importProject = method.startsWith("pickProject") || method.startsWith("pickSkill") ? null : input.getString("projectId");
            importRequest = id;
            importKind = method;
            importDirectory = input.optString("directory");
            importPackId = input.optString("packId");
            importSha256=null;
            if("pickVerifiedMod".equals(method)){
                importSha256=input.getString("sha256");
                if(!importSha256.matches("[a-fA-F0-9]{64}"))throw new IOException("请填写发布者的 SHA-256");
            }
            boolean folder = "pickGameInstance".equals(method) || "pickSkillFolder".equals(method) || "pickProjectFolder".equals(method) || "pickSoundFolder".equals(method);
            Intent picker = new Intent(folder ? Intent.ACTION_OPEN_DOCUMENT_TREE : Intent.ACTION_OPEN_DOCUMENT);
            if (!folder) {
                picker.addCategory(Intent.CATEGORY_OPENABLE);
                picker.setType("*/*");
            }
            picker.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
            if("pickGameInstance".equals(method))picker.addFlags(Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION);
            startActivityForResult(picker, 42);
        } catch (Exception failure) {
            importRequest = null;
            reply(id, null, failure);
        }
    }
    private JSONObject importSkill(Uri uri, boolean folder) throws Exception {
        File staged = null;
        try {
            String name;
            InputStream bytes;
            if (folder) {
                SkillFolderZip archive = new SkillFolderZip(getContentResolver(), uri);
                name = archive.name();
                staged = File.createTempFile("skill-tree-", ".zip", getCacheDir());
                try (ZipOutputStream zip = new ZipOutputStream(new FileOutputStream(staged))) { archive.write(zip); }
                bytes = new FileInputStream(staged);
            } else {
                try (Cursor row = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                    if (row == null || !row.moveToFirst() || row.isNull(0)) throw new IOException("无法读取 Skill 文件名称");
                    name = row.getString(0);
                    if (!name.equals("SKILL.md") && !name.toLowerCase(java.util.Locale.ROOT).endsWith(".zip")) throw new IOException("请选择 Skill ZIP 或 SKILL.md");
                    if (!row.isNull(1) && row.getLong(1) > SkillFolderZip.MAX_BYTES) throw new IOException("Skill 文件超过 16 MiB");
                }
                bytes = getContentResolver().openInputStream(uri);
            }
            try (InputStream input = bytes) {
                if (input == null) throw new IOException("无法读取所选 Skill");
                HttpURLConnection request = connection("/skill-import?kind=" + (folder ? "folder" : "file") + "&name=" + Uri.encode(name), "POST");
                request.setDoOutput(true);
                request.setReadTimeout(120000);
                request.setChunkedStreamingMode(64 * 1024);
                int limit = SkillFolderZip.MAX_BYTES + (folder ? 512 * 1024 : 0);
                try {
                    try (OutputStream output = request.getOutputStream()) {
                        byte[] buffer = new byte[64 * 1024]; int count, total = 0;
                        while ((count = input.read(buffer)) != -1) {
                            total += count;
                            if (total > limit) throw new IOException("Skill 文件超过导入容量限制");
                            output.write(buffer, 0, count);
                        }
                    }
                    return new JSONObject(responseText(request));
                } finally { request.disconnect(); }
            }
        } finally { if (staged != null) staged.delete(); }
    }
    private JSONObject previewAsset(JSONObject input) throws Exception {
        HttpURLConnection request = connection("/project-asset?projectId=" + Uri.encode(input.getString("projectId"))
                + "&path=" + Uri.encode(input.getString("path")), "GET");
        byte[] bytes;
        try {
            if (request.getResponseCode() >= 400) responseText(request);
            int length = request.getContentLength();
            if (length <= 0 || length > 8 * 1024 * 1024) throw new IOException("图片超过预览范围");
            bytes = new byte[length];
            try (DataInputStream data = new DataInputStream(request.getInputStream())) { data.readFully(bytes); }
        } finally { request.disconnect(); }
        BitmapFactory.Options options = new BitmapFactory.Options();
        options.inJustDecodeBounds = true;
        BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        int width = options.outWidth, height = options.outHeight;
        if (width < 1 || height < 1) throw new IOException("无法读取这张图片");
        if ((long) width * height > 16_777_216) throw new IOException("图片像素超过预览范围");
        options.inJustDecodeBounds = false;
        options.inSampleSize = 1;
        while (Math.max(width, height) > 512 * options.inSampleSize) options.inSampleSize *= 2;
        Bitmap bitmap = BitmapFactory.decodeByteArray(bytes, 0, bytes.length, options);
        if (bitmap == null) throw new IOException("无法读取这张图片");
        try (ByteArrayOutputStream preview = new ByteArrayOutputStream()) {
            if (!bitmap.compress(Bitmap.CompressFormat.PNG, 100, preview)) throw new IOException("无法生成预览");
            return new JSONObject().put("width", width).put("height", height)
                    .put("dataUrl", "data:image/png;base64," + Base64.encodeToString(preview.toByteArray(), Base64.NO_WRAP));
        } finally { bitmap.recycle(); }
    }
    private void setBarTheme(boolean dark, String canvas) {
        if (android.os.Build.VERSION.SDK_INT >= 30 && getWindow().getInsetsController() != null) getWindow().getInsetsController().setSystemBarsAppearance(dark ? 0 : WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS, WindowInsetsController.APPEARANCE_LIGHT_STATUS_BARS | WindowInsetsController.APPEARANCE_LIGHT_NAVIGATION_BARS);
        int surface = canvas.matches("#[a-fA-F0-9]{6}") ? Color.parseColor(canvas) : dark ? Color.rgb(35,39,43) : Color.rgb(245,246,247);
        root.setBackgroundColor(surface); web.setBackgroundColor(surface);
    }
    private void shareArtifact(String requestId, String artifactId) throws Exception {
        if (!artifactId.matches("[a-f0-9-]{36}")) throw new IOException("产物标识无效");
        // Reuse the authenticated artifact service and its project/path checks. Share the immutable
        // snapshot directly, avoiding another full copy of a potentially large modpack.
        JSONObject artifact = new JSONObject(responseText(connection("/artifact/" + artifactId + "?metadata=1", "GET")));
        String name = artifact.getString("name");
        if (!artifactId.equals(artifact.getString("id")) || !name.matches("[A-Za-z0-9_.-]{1,180}")) throw new IOException("分享文件无效");
        File directory = new File(getFilesDir(), "home/.modmind-mobile/artifacts/" + artifactId).getCanonicalFile();
        File file = new File(directory, name).getCanonicalFile();
        if (!file.getParentFile().equals(directory) || !file.isFile() || file.length() != artifact.getLong("size")) throw new IOException("成品已移除，请重新构建或导出");
        Uri uri = FileProvider.getUriForFile(this, getPackageName() + ".files", file);
        String mime = name.endsWith(".zip") ? "application/zip" : name.endsWith(".json") ? "application/json" : "application/octet-stream";
        Intent send = new Intent(Intent.ACTION_SEND).setType(mime).putExtra(Intent.EXTRA_STREAM, uri).putExtra(Intent.EXTRA_TITLE, name);
        send.setClipData(ClipData.newRawUri(name, uri)); send.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        runOnUiThread(() -> {
            try { startActivity(Intent.createChooser(send, "分享成品")); reply(requestId, new JSONObject().put("opened", true).put("name", name), null); }
            catch (Exception failure) { reply(requestId, null, new IOException("无法打开系统分享，请先导出文件后重试", failure)); }
        });
    }
    private JSONObject exportArtifact(String artifactId) throws Exception {
        if (!artifactId.matches("[a-f0-9-]{36}")) throw new IOException("产物标识无效");
        HttpURLConnection request = connection("/artifact/" + artifactId, "GET");
        try {
            if (request.getResponseCode() >= 400) { responseText(request); throw new IOException("读取产物失败"); }
            try (InputStream input = request.getInputStream()) {
                return saveDownload(input, request.getHeaderField("X-Artifact-Name"), request.getContentType());
            }
        } finally { request.disconnect(); }
    }
    private JSONObject saveDownload(InputStream input, String name, String mime) throws Exception {
        if (name == null || !name.matches("[A-Za-z0-9_.-]{1,180}")) throw new IOException("导出文件名无效");
        Uri destination = null;
        try {
            ContentValues values = new ContentValues();
            values.put(MediaStore.Downloads.DISPLAY_NAME, name);
            values.put(MediaStore.Downloads.RELATIVE_PATH, "Download/ModMind");
            values.put(MediaStore.Downloads.MIME_TYPE, mime);
            values.put(MediaStore.Downloads.IS_PENDING, 1);
            destination = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, values);
            if (destination == null) throw new IOException("无法创建下载文件");
            try (OutputStream output = getContentResolver().openOutputStream(destination)) {
                if (output == null) throw new IOException("无法保存下载文件");
                copy(input, output);
            }
            values.clear();
            values.put(MediaStore.Downloads.IS_PENDING, 0);
            if (getContentResolver().update(destination, values, null, null) != 1) throw new IOException("无法完成下载文件");
            return new JSONObject().put("name", name).put("uri", destination.toString()).put("location", "下载/ModMind");
        } catch (Exception failure) {
            if (destination != null) {
                try { getContentResolver().delete(destination, null, null); }
                catch (Exception cleanupFailure) { failure.addSuppressed(cleanupFailure); }
            }
            throw failure;
        }
    }
    @Override protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if(code==64&&wallpaperRequest!=null){
            String id=wallpaperRequest, kind=wallpaperKind;wallpaperRequest=null;wallpaperKind=null;
            workers.execute(()->{
                try{reply(id,result==RESULT_OK && data!=null && data.getData()!=null ? wallpaper.install(data.getData(),kind) : wallpaper.state(),null);}
                catch(Exception error){reply(id,null,new IOException("背景未更换："+(error instanceof IOException?error.getMessage():"媒体文件无法解析")));}
            });
            return;
        }
        if (code != 42 || importRequest == null) return;
        String id = importRequest, projectId = importProject, directory = importDirectory, packId = importPackId;
        boolean projectFolder = "pickProjectFolder".equals(importKind);
        String expectedSha256=importSha256;importSha256=null;
        boolean gameInstance = "pickGameInstance".equals(importKind);
        boolean soundFolder = "pickSoundFolder".equals(importKind);
        boolean projectArchive = "pickProject".equals(importKind), dataPack = "pickDataPack".equals(importKind);
        boolean resourcePack = "pickResourcePack".equals(importKind);
        boolean shaderPack = "pickShaderPack".equals(importKind);
        boolean resourceAsset = "pickResourceAsset".equals(importKind);
        boolean serverCore = "pickServerCore".equals(importKind);
        boolean skillFolder = "pickSkillFolder".equals(importKind);
        boolean skill = skillFolder || "pickSkillFile".equals(importKind);
        boolean asset = "pickAsset".equals(importKind) || dataPack || resourcePack || shaderPack || resourceAsset;
        importRequest = null; importProject = null; importKind = null; importDirectory = null; importPackId = null;
        if (result != RESULT_OK || data == null || data.getData() == null) { reply(id, new JSONObject(), null); return; }
        Uri uri = data.getData();
        workers.execute(() -> { try {
            if (skill) { reply(id, importSkill(uri, skillFolder), null); return; }
            if(gameInstance){reply(id,gameInstances.bind(projectId,uri),null);return;}
            if(soundFolder){
                SkillFolderZip source=new SkillFolderZip(getContentResolver(),uri,false,true);
                HttpURLConnection request=connection("/sound-folder?projectId="+Uri.encode(projectId)+"&name="+Uri.encode(source.name()),"POST");
                request.setReadTimeout(120000);request.setDoOutput(true);request.setChunkedStreamingMode(65536);
                // Stage and finish the entire SAF read before sending a potentially partial selection.
                File staged=File.createTempFile("sound-tree-",".zip",getCacheDir());
                try{
                    try(ZipOutputStream zip=new ZipOutputStream(new FileOutputStream(staged))){source.write(zip);}
                    try(InputStream stream=new FileInputStream(staged);OutputStream output=request.getOutputStream()){
                        byte[] buffer=new byte[65536];int n;while((n=stream.read(buffer))!=-1)output.write(buffer,0,n);
                    }
                    reply(id,new JSONObject(responseText(request)),null);return;
                }finally{request.disconnect();if(!staged.delete())staged.deleteOnExit();}
            }
            if(projectFolder){
                File staged=File.createTempFile("project-tree-", ".zip", getCacheDir());
                try{SkillFolderZip archive=new SkillFolderZip(getContentResolver(),uri,true);
                    try(ZipOutputStream zip=new ZipOutputStream(new FileOutputStream(staged))){archive.write(zip);}
                    JSONObject preview=linkPreview(staged,archive.name().replaceAll("[\\\\/:*?\"<>|]","_")+".zip");
                    preview.put("importMode","copy");preview.getJSONArray("warnings").put("已复制授权目录。导入后的副本独立使用；原目录保持原状，系统授权撤销后副本仍可用。");reply(id,preview,null);return;
                }finally{if(!staged.delete())staged.deleteOnExit();}
            }
            String name = asset ? "导入文件" : "import.jar"; long size = -1;
            try (Cursor cursor = getContentResolver().query(uri, new String[]{OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE}, null, null, null)) {
                if (cursor != null && cursor.moveToFirst()) {
                    if (!cursor.isNull(0)) name = cursor.getString(0);
                    if (!cursor.isNull(1)) size = cursor.getLong(1);
                }
            }
            long limit = (projectArchive ? 1024L : dataPack || resourceAsset ? 16L : 64L) * 1024 * 1024;
            String lowerName = name.toLowerCase(java.util.Locale.ROOT);
            if (dataPack && (size > limit || !lowerName.endsWith(".zip"))) throw new IOException("请选择不超过 16 MiB 的数据包 ZIP");
            if (resourcePack && (size > limit || !lowerName.endsWith(".zip"))) throw new IOException("请选择不超过 64 MiB 的资源包 ZIP");
            if (shaderPack && (size > limit || !lowerName.endsWith(".zip"))) throw new IOException("请选择不超过 64 MiB 的光影包 ZIP");
            if (resourceAsset && (size > limit || packId == null || packId.isEmpty())) throw new IOException("请选择不超过 16 MiB 的资源素材");
            if (size > limit || projectArchive && !(lowerName.endsWith(".zip") || lowerName.endsWith(".mrpack"))
                    || !asset && !projectArchive && !lowerName.endsWith(".jar")) {
                throw new IOException(asset ? "单个文件最多可导入 64 MiB" : projectArchive ? "请选择不超过 1 GiB 的 ZIP 项目或 mrpack" : "请选择不超过 64 MiB 的 JAR 文件");
            }
            String endpoint = projectArchive ? "/import-project?name=" + Uri.encode(name)
                    : serverCore ? "/server-core?projectId=" + Uri.encode(projectId) + "&name=" + Uri.encode(name)
                    : (asset ? "/project-asset?" + (dataPack ? "dataPack=1&" : resourcePack ? "resourcePack=1&" : shaderPack ? "shaderPack=1&" : "directory=" + Uri.encode(directory) + "&")
                        + (resourceAsset ? "resourceAsset=" + Uri.encode(packId) + "&" : "") : "/upload?")
                    + "projectId=" + Uri.encode(projectId) + "&name=" + Uri.encode(name);
            if(expectedSha256!=null)endpoint+="&sha256="+Uri.encode(expectedSha256);
            HttpURLConnection request = connection(endpoint, "POST");
            request.setReadTimeout(120000);
            request.setDoOutput(true);
            request.setChunkedStreamingMode(64 * 1024);
            request.setRequestProperty("Content-Type", "application/octet-stream");
            long total = 0;
            JSONObject resultJson;
            try {
                try (InputStream input = getContentResolver().openInputStream(uri); OutputStream output = request.getOutputStream()) {
                    if (input == null) throw new IOException("无法读取选择的文件");
                    byte[] buffer = new byte[65536]; int count;
                    while ((count = input.read(buffer)) != -1) {
                        total += count;
                        if (total > limit) throw new IOException("文件超过导入容量限制");
                        output.write(buffer, 0, count);
                    }
                }
                if (asset && size >= 0 && total != size) throw new IOException("文件读取不完整，请重新选择");
                resultJson = new JSONObject(responseText(request));
            } finally { request.disconnect(); }
            if (asset) {
                String ticket = resultJson.getString("ticket");
                HttpURLConnection finish = connection("/project-asset?ticket=" + Uri.encode(ticket) + "&bytes=" + total, "POST");
                if (resourcePack || shaderPack) finish.setReadTimeout(120000);
                try { resultJson = new JSONObject(responseText(finish)); }
                finally { finish.disconnect(); }
            }
            reply(id, resultJson, null);
        } catch (Throwable failure) { reply(id, null, failure); } });
    }
}
