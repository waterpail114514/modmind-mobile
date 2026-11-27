package dev.modmind.mobile;

import android.content.Context;
import android.content.ContentResolver;
import android.content.Intent;
import android.content.SharedPreferences;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Iterator;
import java.util.Set;

final class GameInstanceBinding {
    private static final int READ = Intent.FLAG_GRANT_READ_URI_PERMISSION;
    private final Context context;
    private final ContentResolver resolver;
    private final File home, bindings;
    private final SharedPreferences grants;

    GameInstanceBinding(Context context) {
        this.context = context.getApplicationContext();
        resolver = this.context.getContentResolver();
        home = new File(context.getFilesDir(), "home/.modmind-mobile");
        bindings = new File(home, "instance-bindings");
        grants = context.getSharedPreferences("game-instance-grants", Context.MODE_PRIVATE);
    }
    private File record(String id) throws IOException {
        if (!id.matches("[a-f0-9-]{36}")) throw new IOException("项目标识无效");
        return new File(new File(bindings, id), "binding.json");
    }
    private String target(String id) throws Exception {
        record(id);
        File index = new File(new File(new File(home,"projects"), id), "mobile.project.json");
        if (!index.isFile() || index.length() > 262144) throw new IOException("请重新选择项目");
        String version = new JSONObject(new String(Files.readAllBytes(index.toPath()),StandardCharsets.UTF_8)).getString("minecraftVersion");
        if (!version.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}")) throw new IOException("不支持的游戏版本");
        return version;
    }
    private JSONObject read(File file) throws Exception {
        if (!file.isFile() || file.length() > 32768) throw new IOException("尚未绑定本地实例");
        return new JSONObject(new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8));
    }
    private Uri child(Uri tree, String parent, String name) throws IOException {
        Uri listing = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        String result = null;
        try (Cursor rows = resolver.query(listing,new String[]{Document.COLUMN_DOCUMENT_ID,Document.COLUMN_DISPLAY_NAME},null,null,null)) {
            if (rows == null) throw new IOException("无法读取所选目录");
            int count = 0;
            while (rows.moveToNext()) {
                if (++count > 4096) throw new IOException("目录条目超过 4096");
                if (name.equals(rows.getString(1))) {
                    if (result != null) throw new IOException("目录中有重名文件：" + name);
                    result = rows.getString(0);
                }
            }
        }
        if (result == null) throw new IOException("实例缺少 " + name);
        return DocumentsContract.buildDocumentUriUsingTree(tree, result);
    }
    private Uri locate(Uri tree, String... parts) throws IOException {
        String id = DocumentsContract.getTreeDocumentId(tree);
        Uri value = tree;
        for (String part : parts) {
            value = child(tree, id, part);
            id = DocumentsContract.getDocumentId(value);
        }
        return value;
    }
    private String stream(Uri uri, long limit, long expected, ByteArrayOutputStream copy, long deadline) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-1");
        long total = 0;
        try (InputStream input = resolver.openInputStream(uri)) {
            if (input == null) throw new IOException("无法打开实例文件");
            byte[] buffer = new byte[65536];
            for (int n; (n = input.read(buffer)) != -1;) {
                if (android.os.SystemClock.elapsedRealtime() > deadline) throw new IOException("实例核对超时");
                if ((total += n) > limit) throw new IOException("实例文件超过容量");
                digest.update(buffer,0,n);
                if (copy != null) copy.write(buffer,0,n);
            }
        }
        if (expected >= 0 && total != expected) throw new IOException("实例文件长度与版本清单不一致");
        StringBuilder hash = new StringBuilder(40);
        for (byte b : digest.digest()) hash.append(Character.forDigit((b & 255) >>> 4,16)).append(Character.forDigit(b & 15,16));
        return hash.toString();
    }
    private static void match(JSONObject declaration,String hash) throws Exception {
        if (!hash.equalsIgnoreCase(declaration.getString("sha1"))) throw new IOException("文件 SHA-1 与版本清单不一致");
    }
    private JSONObject inspect(Uri tree,String version) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime()+90000;
        ByteArrayOutputStream json = new ByteArrayOutputStream();
        String versionHash = stream(locate(tree,"versions",version,version+".json"),2*1048576,-1,json,deadline);
        JSONObject manifest = new JSONObject(json.toString("UTF-8"));
        if (!version.equals(manifest.getString("id"))) throw new IOException("选择的实例与项目目标版本不符");
        JSONObject client = manifest.getJSONObject("downloads").getJSONObject("client"), assets = manifest.getJSONObject("assetIndex");
        String index = assets.getString("id");
        if (!index.matches("[A-Za-z0-9][A-Za-z0-9._-]{0,63}")) throw new IOException("资源索引标识无效");
        long clientBytes = client.getLong("size"), indexBytes = assets.getLong("size");
        if (clientBytes<=0 || clientBytes>96L*1048576 || indexBytes<=0 || indexBytes>4L*1048576) throw new IOException("实例文件大小超出核对范围");
        String clientHash=stream(locate(tree,"versions",version,version+".jar"),clientBytes,clientBytes,null,deadline);
        match(client,clientHash);
        json.reset();
        String indexHash=stream(locate(tree,"assets","indexes",index+".json"),indexBytes,indexBytes,json,deadline);
        match(assets,indexHash);
        JSONObject objects = new JSONObject(json.toString("UTF-8")).getJSONObject("objects");
        if(objects.length()>40000)throw new IOException("资源索引超过 40000 条");
        String sample=null;
        for(Iterator<String> names=objects.keys();names.hasNext();){
            String name=names.next();
            JSONObject object=objects.getJSONObject(name);
            if(!object.getString("hash").matches("[a-f0-9]{40}")||object.getLong("size")<0)throw new IOException("资源索引条目无效");
            if(name.length()<=240 && object.getLong("size")>0 && object.getLong("size")<=1048576 && (sample==null||name.compareTo(sample)<0))sample=name;
        }
        if(sample==null)throw new IOException("索引中缺少可核对的资源");
        JSONObject item=objects.getJSONObject(sample);
        String objectHash=item.getString("hash");
        String actual=stream(locate(tree,"assets","objects",objectHash.substring(0,2),objectHash),1048576,item.getLong("size"),null,deadline);
        if(!objectHash.equals(actual))throw new IOException("资源对象与索引摘要不符");
        return new JSONObject().put("version",version).put("versionSha1",versionHash).put("clientSha1",clientHash).put("clientBytes",clientBytes)
                .put("assetIndex",index).put("assetIndexSha1",indexHash).put("assetCount",objects.length()).put("sample",sample)
                .put("sampleSha1",objectHash).put("checkedAt",System.currentTimeMillis());
    }
    synchronized JSONObject bind(String id, Uri picked) throws Exception {
        File file=record(id);
        String version=target(id);
        Uri tree=picked!=null?picked:Uri.parse(read(file).getString("tree"));
        if(!"content".equals(tree.getScheme())||!DocumentsContract.isTreeUri(tree))throw new IOException("请选择实例根目录");
        JSONObject report=inspect(tree,version);
        if(!version.equals(target(id)))throw new IOException("核对期间项目版本已变化");
        if(picked!=null)resolver.takePersistableUriPermission(tree,READ);
        Set<String> saved=new HashSet<>(grants.getStringSet("uris",java.util.Collections.emptySet()));
        saved.add(tree.toString());
        grants.edit().putStringSet("uris",saved).apply();
        try{
            File directory=file.getParentFile();
            if(!directory.isDirectory()&&!directory.mkdirs())throw new IOException("无法保存实例绑定");
            java.nio.file.Path temp=Files.createTempFile(directory.toPath(),"binding-",".tmp");
            try{
                Files.write(temp,new JSONObject().put("tree",tree.toString()).put("report",report).toString().getBytes(StandardCharsets.UTF_8));
                Files.move(temp,file.toPath(),StandardCopyOption.ATOMIC_MOVE,StandardCopyOption.REPLACE_EXISTING);
            }finally{Files.deleteIfExists(temp);}
            return report;
        }finally{prune();}
    }
    synchronized void forget(String id) throws Exception {
        Files.deleteIfExists(record(id).toPath());
        prune();
    }
    synchronized void prune(){
        Set<String> saved=new HashSet<>(grants.getStringSet("uris",java.util.Collections.emptySet()));
        if(saved.isEmpty())return;
        Set<String> active=new HashSet<>();
        File[] directories=bindings.listFiles();
        if(bindings.exists()&&directories==null)return;
        if(directories!=null)for(File dir:directories){
            File file=new File(dir,"binding.json");
            if(file.isFile())try{active.add(read(file).getString("tree"));}catch(Exception e){return;}
        }
        for(String item:new HashSet<>(saved))if(!active.contains(item)){
            try{resolver.releasePersistableUriPermission(Uri.parse(item),READ);}catch(SecurityException ignored){}
            saved.remove(item);
        }
        grants.edit().putStringSet("uris",saved).apply();
    }
}
