package dev.modmind.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Context;
import android.util.AtomicFile;
import java.io.File;
import java.io.FileOutputStream;
import android.os.Build;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.text.InputFilter;
import android.text.InputType;

import android.view.View;
import android.view.WindowManager;
import android.widget.EditText;
import android.widget.LinearLayout;
import org.json.JSONObject;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import java.util.Arrays;
import java.util.Locale;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Per-project publishing accounts. Only status and the account label cross into WebView. */
final class PublishingAccounts {
    interface Callback { void done(JSONObject result, Throwable error); }
    private final String keyAlias;
    private final File legacy;
    private final AtomicFile storage;
    private final String identity, platform;
    PublishingAccounts(Context context, JSONObject input) throws Exception {
        keyAlias="modmind.publishing.accounts.v1";legacy=null;
        String project = input.getString("projectId");
        platform = input.getString("target");
        if (!project.matches("[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}") || !platform.matches("modrinth|curseforge|github"))
            throw new IOException("发布账号目标无效");
        identity = project + "." + platform;
        File root = new File(context.getFilesDir(),"home/.modmind-mobile");
        if(!new File(root,"projects/"+project).isDirectory())throw new IOException("请选择现有项目");
        storage = new AtomicFile(new File(root,"publishing-accounts/"+project+"/"+platform+".bin"));
    }
    PublishingAccounts(Context context){
        File root=new File(context.getFilesDir(),"home/.modmind-mobile");
        legacy=new File(root,"mod-providers.private.json");
        keyAlias="modmind.modprovider.curseforge.v1";identity="provider.curseforge";platform="curseforge";
        storage=new AtomicFile(new File(root,"provider-credentials/curseforge.bin"));
    }
    private static synchronized SecretKey key(String alias,boolean create) throws Exception {
        KeyStore keys = KeyStore.getInstance("AndroidKeyStore");
        keys.load(null);
        if (keys.containsAlias(alias)) return (SecretKey)keys.getKey(alias, null);
        if (!create) throw new IOException("请重新录入此平台凭据");
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(alias, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).setKeySize(256).build());
        return generator.generateKey();
    }
    static synchronized String documentSecret() throws Exception {
        String alias="modmind.private.documents.hmac.v1";
        KeyStore store=KeyStore.getInstance("AndroidKeyStore");store.load(null);
        if(!store.containsAlias(alias)){
            KeyGenerator generator=KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_HMAC_SHA256,"AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(alias,KeyProperties.PURPOSE_SIGN)
                .setDigests(KeyProperties.DIGEST_SHA256).setKeySize(256).build());
            generator.generateKey();
        }
        javax.crypto.Mac mac=javax.crypto.Mac.getInstance("HmacSHA256");
        mac.init(store.getKey(alias,null));
        byte[] derived=mac.doFinal("ModMind mobile private documents v1".getBytes(StandardCharsets.UTF_8));
        try{return android.util.Base64.encodeToString(derived,android.util.Base64.NO_WRAP);}
        finally{Arrays.fill(derived,(byte)0);}
    }
    private JSONObject read() throws Exception {
        if (!storage.getBaseFile().exists() && !new File(storage.getBaseFile()+".bak").exists()) return new JSONObject();
        byte[] plaintext = null;
        try {
            if(storage.getBaseFile().length()>32768)throw new IOException("凭据文件无效");
            byte[] sealed = storage.readFully();
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(keyAlias,false), new GCMParameterSpec(128, sealed, 0, 12));
            cipher.updateAAD(identity.getBytes(StandardCharsets.UTF_8));
            plaintext = cipher.doFinal(sealed, 12, sealed.length - 12);
            return new JSONObject(new String(plaintext, StandardCharsets.UTF_8));
        }
        finally { if (plaintext != null) Arrays.fill(plaintext, (byte)0); }
    }
    private void removeLegacy() throws IOException {
        if(legacy==null)return;
        java.nio.file.Files.deleteIfExists(legacy.toPath());
        java.nio.file.Files.deleteIfExists(new File(legacy+".pending").toPath());
    }
    private void migrate() throws Exception {
        if(legacy==null)return;
        synchronized(PublishingAccounts.class){
            File source=legacy.isFile()?legacy:new File(legacy+".pending");
            if(!source.isFile())return;
            JSONObject sealed=read();
            if(!sealed.has("token")){
                if(source.length()>32768)throw new IOException("旧来源配置无法读取");
                String value=new JSONObject(new String(java.nio.file.Files.readAllBytes(source.toPath()),StandardCharsets.UTF_8)).getString("curseForgeApiKey").trim();
                if(!value.isEmpty()){
                    save("CurseForge",value);
                    if(!value.equals(read().getString("token")))throw new IOException("来源凭据迁移校验失败");
                }
            }
            removeLegacy();
        }
    }
    JSONObject status() throws Exception {
        JSONObject result=new JSONObject().put("saved",false).put("platform",platform);
        try{
            migrate();JSONObject data=read();
            return data.has("token")?result.put("saved",true).put("account",data.getString("account")):result;
        }catch(Exception ex){return result.put("invalid",true);}
    }
    JSONObject runtimeProvider() throws Exception {
        if(legacy==null)throw new IOException("无效的来源凭据");
        try{migrate();return new JSONObject().put("key",read().optString("token"));}
        catch(Exception error){return new JSONObject().put("key","").put("invalid",true);}
    }
    private void save(String account, String token) throws Exception {
        if(account.isEmpty() || account.length()>100 || token.isEmpty() || token.length()>4096)throw new IOException("请填写账号标识与令牌");
        byte[] plaintext = new JSONObject().put("account",account).put("token",token).toString().getBytes(StandardCharsets.UTF_8);
        try {
            Cipher cipher=Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE,key(keyAlias,true));
            cipher.updateAAD(identity.getBytes(StandardCharsets.UTF_8));
            byte[] iv=cipher.getIV(), data=cipher.doFinal(plaintext);
            if(iv.length!=12)throw new IOException("无法加密平台凭据");
            byte[] sealed=Arrays.copyOf(iv,iv.length+data.length);
            System.arraycopy(data,0,sealed,iv.length,data.length);
            File dir=storage.getBaseFile().getParentFile();
            if(dir==null || !dir.isDirectory()&&!dir.mkdirs())throw new IOException("凭据目录不可写");
            FileOutputStream stream=storage.startWrite();
            try {stream.write(sealed);storage.finishWrite(stream);}
            catch(IOException failure){storage.failWrite(stream);throw failure;}
        } finally {Arrays.fill(plaintext,(byte)0);}
    }
    void edit(Activity activity, Callback callback) throws Exception {
        JSONObject current=status();
        LinearLayout fields=new LinearLayout(activity);fields.setOrientation(LinearLayout.VERTICAL);
        int pad=(int)(20*activity.getResources().getDisplayMetrics().density);
        fields.setPadding(pad,0,pad,0);
        EditText account=new EditText(activity),token=new EditText(activity);
        account.setSingleLine(true);account.setHint("平台账号标识");account.setText(current.optString("account"));
        account.setFilters(new InputFilter[]{new InputFilter.LengthFilter(100)});
        token.setSingleLine(true);token.setHint("访问令牌");token.setSaveEnabled(false);
        token.setFilters(new InputFilter[]{new InputFilter.LengthFilter(4096)});
        token.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_PASSWORD | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        if(Build.VERSION.SDK_INT>=26)token.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        if(legacy==null)fields.addView(account);else{account.setText("CurseForge");token.setHint("CurseForge API Key");}
        fields.addView(token);
        AlertDialog.Builder builder=new AlertDialog.Builder(activity).setTitle(legacy==null?platform.toUpperCase(Locale.ROOT)+" 发布账号":"CurseForge 下载凭据")
            .setView(fields).setNegativeButton("取消",(d,w)->callback.done(current,null))
            .setPositiveButton("保存到此设备",null).setOnCancelListener(d->callback.done(current,null));
        if(current.optBoolean("saved")||current.optBoolean("invalid"))builder.setNeutralButton("移除此凭据", (d,w)->{
            try {removeLegacy();storage.delete();if(storage.getBaseFile().exists())throw new IOException("凭据移除失败");callback.done(status(),null);}
            catch(Exception e){callback.done(null,e);}
        });
        AlertDialog dialog=builder.create();
        dialog.setOnDismissListener(d->token.getText().clear());
        dialog.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(v->{
            try {
                save(account.getText().toString().trim(),token.getText().toString().trim());
                if(!token.getText().toString().trim().equals(read().getString("token")))throw new IOException("凭据校验失败");
                removeLegacy();
                JSONObject result=status();dialog.dismiss();callback.done(result,null);
            } catch(Exception failure){token.setError("请核对账号与令牌，重试保存");}
        });
    }
}
