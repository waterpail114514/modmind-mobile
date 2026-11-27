package dev.modmind.mobile;

import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.net.Uri;
import android.provider.Settings;
import androidx.core.content.FileProvider;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.security.MessageDigest;
import java.util.HashSet;
import java.util.Set;

final class AppUpdateInstaller {
    private AppUpdateInstaller() { }

    static JSONObject install(Activity activity) throws Exception {
        File directory = new File(activity.getFilesDir(), "home/.modmind-mobile/app-updates");
        File apk = new File(directory, "update.apk");
        File receipt = new File(directory, "ready.json");
        if (!apk.isFile() || !receipt.isFile() || receipt.length() > 8192) throw new IOException("请先下载更新");
        JSONObject ready = new JSONObject(new String(Files.readAllBytes(receipt.toPath()), StandardCharsets.UTF_8));
        MessageDigest hash = MessageDigest.getInstance("SHA-256");
        try (FileInputStream input = new FileInputStream(apk)) {
            byte[] buffer = new byte[65536];
            int count;
            while ((count = input.read(buffer)) != -1) hash.update(buffer, 0, count);
        }
        if (!hex(hash.digest()).equals(ready.getString("sha256"))) throw new IOException("安装包校验失败，请重新下载");
        PackageManager manager = activity.getPackageManager();
        PackageInfo installed = manager.getPackageInfo(activity.getPackageName(), PackageManager.GET_SIGNING_CERTIFICATES);
        PackageInfo candidate = manager.getPackageArchiveInfo(apk.getAbsolutePath(), PackageManager.GET_SIGNING_CERTIFICATES);
        if (candidate == null || !activity.getPackageName().equals(candidate.packageName)
            || candidate.getLongVersionCode() <= installed.getLongVersionCode()
            || candidate.getLongVersionCode() != ready.getLong("versionCode")
            || !ready.getString("version").equals(candidate.versionName)
            || candidate.applicationInfo == null || candidate.applicationInfo.minSdkVersion > android.os.Build.VERSION.SDK_INT
            || (candidate.applicationInfo.flags & android.content.pm.ApplicationInfo.FLAG_DEBUGGABLE) != 0
            || !continuesSigningIdentity(installed, candidate)
            || !certificates(candidate).contains(ready.getString("certificateSha256"))) throw new IOException("安装包的版本、兼容性或签名与当前应用不匹配");
        if (!manager.canRequestPackageInstalls()) {
            activity.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + activity.getPackageName())));
            return new JSONObject().put("permissionRequired", true);
        }
        Uri uri = FileProvider.getUriForFile(activity, activity.getPackageName() + ".files", apk);
        Intent intent = new Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
        activity.startActivity(intent);
        return new JSONObject().put("installerOpened", true);
    }

    private static boolean continuesSigningIdentity(PackageInfo installed, PackageInfo candidate) throws Exception {
        Set<String> current = certificates(installed);
        if (current.equals(certificates(candidate))) return true;
        if (current.size() != 1 || candidate.signingInfo.hasMultipleSigners()) return false;
        Signature[] history = candidate.signingInfo.getSigningCertificateHistory();
        if (history != null) for (Signature certificate : history) {
            if (current.contains(hex(MessageDigest.getInstance("SHA-256").digest(certificate.toByteArray())))) return true;
        }
        return false;
    }

    private static Set<String> certificates(PackageInfo info) throws Exception {
        if (info.signingInfo == null) throw new IOException("安装包缺少签名");
        Set<String> result = new HashSet<>();
        for (Signature certificate : info.signingInfo.getApkContentsSigners()) result.add(hex(MessageDigest.getInstance("SHA-256").digest(certificate.toByteArray())));
        if (result.isEmpty()) throw new IOException("安装包缺少签名");
        return result;
    }

    private static String hex(byte[] bytes) {
        StringBuilder result = new StringBuilder();
        for (byte value : bytes) result.append(String.format(java.util.Locale.ROOT, "%02x", value & 255));
        return result.toString();
    }
}
