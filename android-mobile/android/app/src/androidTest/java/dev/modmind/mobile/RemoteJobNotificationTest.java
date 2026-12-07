package dev.modmind.mobile;

import android.app.Activity;
import android.app.Instrumentation;
import android.app.NotificationManager;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.service.notification.StatusBarNotification;
import org.json.JSONObject;

public final class RemoteJobNotificationTest extends Instrumentation {
    @Override public void onCreate(Bundle args) { super.onCreate(args); start(); }
    @Override public void onStart() {
        Bundle result = new Bundle();
        Context app = getTargetContext();
        String id = java.util.UUID.randomUUID().toString().replace("-", "");
        RemoteJobNotifications notices = new RemoteJobNotifications(app);
        NotificationManager manager = app.getSystemService(NotificationManager.class);
        try {
            notices.configure(true);
            notices.watch(new JSONObject().put("jobId", id).put("owner", "phone").put("deviceId", "pc")
                .put("projectId", "demo").put("conversationId", "chat1").put("surface", "inspiration"));
            RemoteJobNotifications.activityVisible = false;
            RemoteJobNotifications.JobReader source = request -> new JSONObject().put("data", request.getString("operation").equals("status")
                ? new JSONObject().put("deviceId", "phone") : new JSONObject().put("id", id).put("sourceDeviceId", "phone")
                    .put("targetDeviceId", "pc").put("state", "succeeded"));
            notices.poll(source);
            StatusBarNotification found = null;
            for (StatusBarNotification n : manager.getActiveNotifications()) if (("task." + id).equals(n.getTag())) found = n;
            if (found == null || found.getNotification().contentIntent == null) throw new AssertionError("Missing system notification");
            notices.receiveTap(new Intent().setData(Uri.parse("modmind-result://" + id + "/wrong")));
            if (id.equals(notices.pendingTap("").optString("jobId"))) throw new AssertionError("Unexpected tap destination");
            Bundle ready = new Bundle();
            ready.putString("notificationReady", id);
            sendStatus(1, ready);
            JSONObject target = new JSONObject();
            for (int i=0; i<300 && !id.equals(target.optString("jobId")); i++) {
                Thread.sleep(150); target = notices.pendingTap("");
            }
            if (!id.equals(target.optString("jobId")) || !"chat1".equals(target.optString("conversationId")) ||
                !"inspiration".equals(target.optString("surface"))) throw new AssertionError("Tap did not open the matching task");
            notices.pendingTap(id);
            notices.poll(request -> { throw new AssertionError("Completed job was polled again"); });
            result.putString("remoteResult", "system notification, tap destination and deduplication passed");
            finish(Activity.RESULT_OK, result);
        } catch (Throwable error) {
            result.putString("failure", error.toString());
            finish(Activity.RESULT_CANCELED, result);
        } finally {
            manager.cancel("task." + id, 1);
        }
    }
}
