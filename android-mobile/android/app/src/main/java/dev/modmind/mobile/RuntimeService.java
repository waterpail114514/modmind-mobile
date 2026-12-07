package dev.modmind.mobile;

import android.app.*;
import android.Manifest;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.IBinder;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.util.zip.*;

/** Owns the development process while a user is working in the local workbench. */
public final class RuntimeService extends Service {
    private Process child;
    private java.util.concurrent.ScheduledExecutorService remoteResults;
    @Override public void onCreate() {
        super.onCreate();
        RemoteJobNotifications notices = new RemoteJobNotifications(this);
        MobileLink link = new MobileLink(this, null);
        remoteResults = java.util.concurrent.Executors.newSingleThreadScheduledExecutor();
        remoteResults.scheduleWithFixedDelay(() -> {
            try { notices.poll(link::execute); } catch (Exception ignored) { /* Retry after reconnection. */ }
        }, 5, 10, java.util.concurrent.TimeUnit.SECONDS);
    }
    private boolean starting;
    private boolean destroyed;
    private boolean userStopRequested;
    private RuntimeRecovery recovery;
    static volatile String error;
    public IBinder onBind(Intent intent) { return null; }
    @Override public synchronized int onStartCommand(Intent intent, int flags, int startId) {
        if (intent != null && "stop".equals(intent.getAction())) {
            userStopRequested = true;
            if (recovery != null) recovery.userStopRequested();
            stopSelf();
            return START_NOT_STICKY;
        }
        String channel = "local-workbench";
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(channel, "本地工作台", NotificationManager.IMPORTANCE_LOW));
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
        PendingIntent stop = PendingIntent.getService(this, 1, new Intent(this, RuntimeService.class).setAction("stop"), PendingIntent.FLAG_IMMUTABLE);
        Notification notice = new Notification.Builder(this, channel).setSmallIcon(android.R.drawable.stat_notify_sync).setContentTitle("ModMind 本地工作台").setContentText("项目环境正在手机上运行").setContentIntent(open).addAction(new Notification.Action.Builder(null, "停止环境", stop).build()).setOngoing(true).build();
        if (android.os.Build.VERSION.SDK_INT >= 34) startForeground(10, notice, ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE); else startForeground(10, notice);
        if (starting || child != null && child.isAlive()) return START_NOT_STICKY;
        starting = true; error = null; recovery = null; userStopRequested = false;
        String token = intent == null ? null : intent.getStringExtra("token");
        new Thread(() -> {
            try {
                if (token == null || !token.matches("[a-f0-9]{64}")) throw new IOException("本地授权无效，请重新打开应用");
                JSONObject metadata = BundledRuntime.prepare(this);
                File home = new File(getFilesDir(), "home/.modmind-mobile"), runtime = new File(home, "runtime"); runtime.mkdirs();
                RuntimeRecovery launch = new RuntimeRecovery(this, home);
                synchronized (this) {
                    recovery = launch;
                    if (userStopRequested) launch.userStopRequested();
                    if (destroyed) return;
                }
                captureExitHistory(home);
                try (ZipInputStream zip = new ZipInputStream(getAssets().open("runtime-code.zip"))) {
                    ZipEntry entry; long total = 0;
                    while ((entry = zip.getNextEntry()) != null) {
                        if (entry.isDirectory()) continue;
                        File target = new File(runtime, entry.getName());
                        if (!target.getCanonicalPath().startsWith(runtime.getCanonicalPath() + "/")) throw new IOException("程序包路径无效");
                        target.getParentFile().mkdirs();
                        try (OutputStream out = new FileOutputStream(target)) { byte[] bytes = new byte[65536]; int count; while ((count = zip.read(bytes)) != -1) { total += count; if (total > 32L*1024*1024) throw new IOException("程序包超限"); out.write(bytes, 0, count); } }
                    }
                }
                File cache = new File(home, "gradle-cache"); cache.mkdirs();
                JSONObject config = new JSONObject().put("token", token).put("gradleHome", cache.getAbsolutePath()).put("port", 19086);
                try (OutputStream out = new FileOutputStream(new File(home, "runtime.json"))) { out.write(config.toString().getBytes(StandardCharsets.UTF_8)); }
                ProcessBuilder builder = new ProcessBuilder(metadata.getString("prefix") + "/bin/node", new File(runtime, "server.mjs").getAbsolutePath()).directory(home).redirectErrorStream(true);
                BundledRuntime.environment(this, metadata, builder.environment());
                builder.environment().put("MODMIND_MOBILE_BOOT", "1"); builder.environment().put("MODMIND_MOBILE_HOME", home.getAbsolutePath());
                builder.environment().put("MODMIND_CODEX_PATH", new File(getApplicationInfo().nativeLibraryDir, "libmm_codex_exec.so").getAbsolutePath());
                builder.environment().put("MODMIND_ESBUILD_PATH", new File(getApplicationInfo().nativeLibraryDir, "libmm_esbuild.so").getAbsolutePath());
                builder.environment().put("MODMIND_PROVIDER_PIPE","1");
                final Process process;
                synchronized (this) {
                    if (destroyed) return;
                    process = builder.start();
                    child = process;
                    launch.backendStarted();
                }
                try(OutputStream input=process.getOutputStream()){
                    JSONObject startup=new PublishingAccounts(this).runtimeProvider();
                    try {startup.put("documents",PublishingAccounts.documentSecret());}
                    catch(Exception unavailable){startup.put("documents","");}
                    input.write(startup.toString().getBytes(StandardCharsets.UTF_8));
                }
                File log = new File(home, "runtime.log");
                copyRuntimeOutput(process, log);
                int code = process.waitFor();
                launch.backendExited(code);
                synchronized (this) {
                    if (!destroyed && code != 0) error = "本地服务已停止（" + code + "），请重新连接";
                }
            } catch (Throwable failure) {
                synchronized (this) {
                    if (!destroyed) error = failure.getMessage();
                    if (child != null && child.isAlive()) child.destroy();
                }
            } finally {
                synchronized (this) { starting = false; child = null; }
            }
        }, "modmind-runtime").start();
        return START_NOT_STICKY;
    }
    private void copyRuntimeOutput(Process process, File log) throws IOException {
        StringBuilder line = new StringBuilder(48);
        boolean tooLong = false;
        try (InputStream in = process.getInputStream()) {
            byte[] bytes = new byte[4096];
            int count;
            while ((count = in.read(bytes)) != -1) {
                try (FileOutputStream out = new FileOutputStream(log, log.length() < 256 * 1024)) { out.write(bytes, 0, count); }
                for (int i = 0; i < count; i++) {
                    if (bytes[i] == '\n') {
                        if (!tooLong) showWorkResult(line.toString());
                        line.setLength(0);
                        tooLong = false;
                    } else if (!tooLong) {
                        if (line.length() == 48) tooLong = true;
                        else line.append((char) (bytes[i] & 0xff));
                    }
                }
            }
        }
    }
    private void showWorkResult(String line) {
        String message;
        switch (line) {
            case "MODMIND_WORK_RESULT ai-ended": message = "AI 任务已结束，请查看对话结果"; break;
            case "MODMIND_WORK_RESULT build-completed": message = "构建已完成，可查看产物"; break;
            case "MODMIND_WORK_RESULT build-failed": message = "构建失败，可查看日志"; break;
            default: return;
        }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        if (!manager.areNotificationsEnabled()) return;
        String channel = "work-results";
        PendingIntent open = PendingIntent.getActivity(this, 2, new Intent(this, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP), PendingIntent.FLAG_IMMUTABLE);
        try {
            manager.createNotificationChannel(new NotificationChannel(channel, "创作任务结果", NotificationManager.IMPORTANCE_DEFAULT));
            manager.notify(21, new Notification.Builder(this, channel).setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("ModMind").setContentText(message).setVisibility(Notification.VISIBILITY_PRIVATE)
                .setContentIntent(open).setAutoCancel(true).build());
        } catch (RuntimeException ignored) { /* A notification failure cannot stop the local runtime. */ }
    }
    private void captureExitHistory(File home) {
        // The Android API is optional evidence. Failure must not stop the workbench.
        AtomicFile file = new AtomicFile(new File(home, "android-exit-history.json"));
        FileOutputStream output = null;
        try {
            JSONObject report = new JSONObject().put("apiLevel", Build.VERSION.SDK_INT);
            JSONArray records = new JSONArray();
            boolean available = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try {
                    ActivityManager manager = getSystemService(ActivityManager.class);
                    for (ApplicationExitInfo exit : manager.getHistoricalProcessExitReasons(getPackageName(), 0, 16)) {
                        if (!getApplicationInfo().processName.equals(exit.getProcessName())) continue;
                        records.put(new JSONObject().put("timestamp", exit.getTimestamp())
                            .put("reason", exit.getReason()).put("status", exit.getStatus()));
                    }
                    available = true;
                } catch (RuntimeException ignored) { records = new JSONArray(); }
            }
            report.put("available", available).put("records", records);
            output = file.startWrite();
            output.write(report.toString().getBytes(StandardCharsets.UTF_8));
            file.finishWrite(output);
        } catch (Exception ignored) {
            if (output != null) file.failWrite(output);
        }
    }
    @Override public synchronized void onDestroy() {
        destroyed = true;
        if (remoteResults != null) remoteResults.shutdownNow();
        if (child != null) child.destroy();
        super.onDestroy();
    }
}
