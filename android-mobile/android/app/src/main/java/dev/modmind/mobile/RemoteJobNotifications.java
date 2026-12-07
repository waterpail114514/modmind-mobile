package dev.modmind.mobile;

import android.Manifest;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Uri;
import android.os.Build;
import org.json.JSONObject;
import java.util.UUID;

final class RemoteJobNotifications {
    private static final String CHANNEL = "work-results";
    static volatile String visibleJob = "";
    static volatile boolean activityVisible;
    private final Context context;
    private final SharedPreferences prefs;

    RemoteJobNotifications(Context context) {
        this.context = context.getApplicationContext();
        prefs = context.getSharedPreferences("remote-job-results", Context.MODE_PRIVATE);
    }

    synchronized void configure(boolean enabled) {
        if (enabled) prefs.edit().putBoolean("enabled", true).apply();
        else {
            for (String key : prefs.getAll().keySet()) if (key.startsWith("task.")) {
                context.getSystemService(NotificationManager.class).cancel(key, 1);
            }
            prefs.edit().clear().apply();
        }
    }

    static boolean valid(String id) { return id.matches("[A-Za-z0-9_-][A-Za-z0-9._:-]{0,127}"); }

    void watch(JSONObject input) throws Exception {
        if (!prefs.getBoolean("enabled", false)) return;
        JSONObject task = new JSONObject();
        for (String field : new String[]{"jobId","deviceId","projectId","owner"}) {
            String value = input.getString(field);
            if (!valid(value)) return;
            task.put(field, value);
        }
        if (prefs.contains("task." + task.getString("jobId"))) return;
        String chat = input.optString("conversationId");
        if (!chat.isEmpty() && !valid(chat)) return;
        task.put("conversationId", chat).put("surface", "inspiration".equals(input.optString("surface")) ? "inspiration" : "workspace")
            .put("created", System.currentTimeMillis()).put("nonce", UUID.randomUUID().toString());
        prefs.edit().putString("task." + task.getString("jobId"), task.toString()).apply();
    }

    void receiveTap(Intent intent) {
        Uri uri = intent == null ? null : intent.getData();
        if (uri == null || !"modmind-result".equals(uri.getScheme()) || uri.getPathSegments().size() != 1) return;
        String id = uri.getHost();
        if (id == null || !valid(id)) return;
        try {
            JSONObject task = new JSONObject(prefs.getString("task." + id, "{}"));
            if (!task.getString("nonce").equals(uri.getLastPathSegment())) return;
            prefs.edit().putString("tap", id).apply();
        } catch (Exception ignored) { }
    }

    JSONObject pendingTap(String consumed) throws Exception {
        String id = prefs.getString("tap", "");
        if (id.isEmpty()) return new JSONObject();
        if (id.equals(consumed)) { prefs.edit().remove("tap").apply(); return new JSONObject(); }
        return new JSONObject(prefs.getString("task." + id, "{}"));
    }

    interface JobReader { JSONObject execute(JSONObject request) throws Exception; }

    void poll(JobReader link) throws Exception {
        if (!prefs.getBoolean("enabled", false)) return;
        for (String key : prefs.getAll().keySet()) {
            if (!key.startsWith("task.")) continue;
            JSONObject task = new JSONObject(prefs.getString(key, "{}"));
            if (System.currentTimeMillis() - task.optLong("created") > 7L * 86400000) {
                prefs.edit().remove(key).apply(); continue;
            }
            if (task.optBoolean("finished")) continue;
            String id = task.getString("jobId");
            JSONObject identity = link.execute(new JSONObject().put("operation","status")).optJSONObject("data");
            if (identity == null || !task.getString("owner").equals(identity.optString("deviceId"))) {
                prefs.edit().remove(key).apply(); continue;
            }
            JSONObject reply = link.execute(new JSONObject().put("operation","request").put("path","/workbench/jobs/" + id));
            JSONObject job = reply.optJSONObject("data");
            if (job == null) {
                JSONObject error = reply.optJSONObject("error");
                if (error != null && "JOB_NOT_FOUND".equals(error.optString("code"))) prefs.edit().remove(key).apply();
                continue;
            }
            if (job.optJSONObject("job") != null) job = job.getJSONObject("job");
            if (!id.equals(job.optString("jobId",job.optString("id"))) ||
                !task.getString("owner").equals(job.optString("sourceDeviceId")) ||
                !task.getString("deviceId").equals(job.optString("targetDeviceId"))) continue;
            String state = job.optString("state", job.optString("status"));
            boolean terminal = state.matches("succeeded|failed|cancelled|expired|revoked");
            boolean approval = state.equals("awaiting_approval") || state.equals("needs_confirmation");
            if (!(terminal || approval)) continue;
            String event = state + ":" + job.optString("approvalId");
            if (event.equals(task.optString("lastEvent"))) continue;
            if (prefs.getBoolean("enabled",false) && (!activityVisible || !id.equals(visibleJob)) && !state.equals("revoked")) {
                notify(task, key, approval ? "电脑任务需要你确认" : state.equals("succeeded") ? "电脑任务已完成" :
                    state.equals("failed") ? "电脑任务失败，点按查看原因" : "电脑任务已停止");
            }
            if (prefs.contains(key)) prefs.edit().putString(key,task.put("lastEvent",event).put("finished",terminal).toString()).apply();
        }
    }

    private void notify(JSONObject task, String key, String message) throws Exception {
        NotificationManager manager = context.getSystemService(NotificationManager.class);
        if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED ||
            !manager.areNotificationsEnabled()) return;
        manager.createNotificationChannel(new NotificationChannel(CHANNEL, "创作任务结果", NotificationManager.IMPORTANCE_DEFAULT));
        Uri uri = new Uri.Builder().scheme("modmind-result").authority(task.getString("jobId")).appendPath(task.getString("nonce")).build();
        Intent activity = new Intent(context, MainActivity.class).setData(uri).addFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
        PendingIntent open = PendingIntent.getActivity(context, 0, activity, PendingIntent.FLAG_IMMUTABLE);
        manager.notify(key, 1, new Notification.Builder(context, CHANNEL).setSmallIcon(android.R.drawable.stat_notify_sync)
            .setContentTitle("ModMind").setContentText(message).setContentIntent(open).setAutoCancel(true)
            .setVisibility(Notification.VISIBILITY_PRIVATE).build());
    }
}
