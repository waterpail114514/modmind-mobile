package dev.modmind.mobile;

import android.app.ActivityManager;
import android.app.ApplicationExitInfo;
import android.content.Context;
import android.os.Build;
import android.util.AtomicFile;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** Records one prior workbench launch without retaining process arguments or raw crash traces. */
final class RuntimeRecovery {
    private static final int LIMIT = 8192;
    private final AtomicFile active;
    private final JSONObject run = new JSONObject();

    RuntimeRecovery(Context context, File home) {
        active = new AtomicFile(new File(home, "runtime-boot.json"));
        long startedAt = System.currentTimeMillis();
        int pid = android.os.Process.myPid();
        JSONObject previous = read(active);
        if (previous != null) {
            appendPrevious(context, new AtomicFile(new File(home, "runtime-recovery.json")), previous, startedAt, pid);
        }
        try {
            run.put("startedAt", startedAt).put("appPid", pid);
            write(active, run);
        } catch (Exception ignored) { }
    }

    synchronized void backendStarted() {
        record("backendStartedAt", System.currentTimeMillis());
    }

    synchronized void userStopRequested() {
        record("userStopAt", System.currentTimeMillis());
    }

    synchronized void backendExited(int code) {
        try {
            record("backendExit", new JSONObject().put("timestamp", System.currentTimeMillis()).put("code", code));
        } catch (Exception ignored) { }
    }

    private void record(String key, Object value) {
        try {
            run.put(key, value);
            write(active, run);
        } catch (Exception ignored) { }
    }

    private static void appendPrevious(Context context, AtomicFile file, JSONObject previous, long observedAt, int currentPid) {
        long startedAt = previous.optLong("startedAt", -1);
        int previousPid = previous.optInt("appPid", -1);
        if (startedAt < 0 || startedAt > observedAt || previousPid < 2) return;
        try {
            JSONObject ledger = read(file);
            JSONArray existing = ledger == null ? null : ledger.optJSONArray("events");
            JSONArray events = new JSONArray();
            if (existing != null) {
                for (int index = Math.max(0, existing.length() - 7); index < existing.length(); index++) {
                    JSONObject entry = existing.optJSONObject(index);
                    if (entry != null && entry.optLong("startedAt", -1) != startedAt) events.put(entry);
                }
            }
            JSONObject outcome = new JSONObject().put("startedAt", startedAt).put("observedAt", observedAt);
            for (String key : new String[]{"backendStartedAt", "backendExit", "userStopAt"}) {
                if (previous.has(key)) outcome.put(key, previous.get(key));
            }
            boolean available = false;
            boolean lowMemorySupported = false;
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
                try { lowMemorySupported = ActivityManager.isLowMemoryKillReportSupported(); }
                catch (RuntimeException ignored) { }
                try {
                    ActivityManager manager = context.getSystemService(ActivityManager.class);
                    if (previousPid != currentPid) {
                        for (ApplicationExitInfo exit : manager.getHistoricalProcessExitReasons(context.getPackageName(), previousPid, 8)) {
                            long timestamp = exit.getTimestamp();
                            if (exit.getPid() != previousPid || !context.getApplicationInfo().processName.equals(exit.getProcessName())
                                    || timestamp < startedAt || timestamp > observedAt) continue;
                            outcome.put("appExit", new JSONObject().put("timestamp", timestamp)
                                .put("reason", exit.getReason()).put("status", exit.getStatus()));
                            break;
                        }
                    }
                    available = true;
                } catch (RuntimeException ignored) { }
            }
            events.put(outcome);
            write(file, new JSONObject().put("version", 1).put("apiLevel", Build.VERSION.SDK_INT)
                .put("systemExitHistory", available).put("lowMemoryKillReportSupported", lowMemorySupported).put("events", events));
        } catch (Exception ignored) { }
    }

    private static JSONObject read(AtomicFile file) {
        try (FileInputStream input = file.openRead(); ByteArrayOutputStream data = new ByteArrayOutputStream()) {
            byte[] chunk = new byte[1024];
            int count;
            while ((count = input.read(chunk)) != -1) {
                if (data.size() + count > LIMIT) return null;
                data.write(chunk, 0, count);
            }
            return new JSONObject(new String(data.toByteArray(), StandardCharsets.UTF_8));
        } catch (Exception ignored) { return null; }
    }

    private static void write(AtomicFile file, JSONObject data) throws IOException {
        byte[] bytes = data.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > LIMIT) return;
        FileOutputStream output = file.startWrite();
        try {
            output.write(bytes);
            file.finishWrite(output);
        } catch (IOException error) {
            file.failWrite(output);
            throw error;
        }
    }
}
