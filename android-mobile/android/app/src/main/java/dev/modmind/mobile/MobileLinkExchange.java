package dev.modmind.mobile;

import org.json.JSONArray;
import org.json.JSONObject;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URI;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.StandardCopyOption;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.Base64;
import java.util.Comparator;
import java.util.HashSet;
import java.util.Set;
import java.util.UUID;
import java.util.zip.ZipFile;
import javax.crypto.Cipher;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/** Streams account-scoped objects directly to the storage host. Grants stay native. */
final class MobileLinkExchange {
    interface LocalFiles {
        File artifact(String id) throws Exception;
        JSONObject preview(File file, String name) throws Exception;
        JSONObject saveArtifact(File file, String name) throws Exception;
    }

    private static final String FORMAT = "modmind.project-zip.v1";
    private static final String BATCH_FORMAT = "modmind.project-batches.v1";
    private static final String RESULT_FORMAT = "modmind.artifact.v1";
    private static final byte[] MAGIC = {'M','M','L','1'};
    private static final int MIB = 1024 * 1024;
    private static final int OBJECT = 8 * MIB;
    private static final int HANDOFF = 32 * MIB;
    private static final int STORAGE = 128 * MIB;
    private static final int OVERHEAD = 40;
    private static final int BATCH_HEADER = 20;
    private static final int BATCH_BYTES = HANDOFF - 4 * OVERHEAD - BATCH_HEADER;
    private static final long ARCHIVE_LIMIT = 1024L * MIB;
    private static final Set<String> DOWNLOADABLE = Set.of("uploaded", "verified", "ready", "complete", "available");
    private static final Set<String> CLOSED = Set.of("cancelled", "expired", "revoked", "failed");
    private static final long LIFETIME = 24 * 60 * 60 * 1000L;
    private static final SecureRandom RANDOM = new SecureRandom();
    private final MobileLink link;
    private final File cache;
    private final LocalFiles files;
    private volatile Flow active;
    private String stoppedFlow;
    private static final ThreadLocal<Flow> flow = new ThreadLocal<>();

    private static final class Flow {
        final String id;
        volatile long done, total;
        volatile boolean cancelled;
        volatile boolean waiting;
        volatile HttpURLConnection request;
        Flow(String id) { this.id = id; }
    }

    MobileLinkExchange(MobileLink link, File cache, LocalFiles files) {
        this.link = link;
        this.cache = cache;
        this.files = files;
    }

    synchronized JSONObject progress(JSONObject input) throws Exception {
        Flow current = active;
        if (current == null || !current.id.equals(input.getString("flowId"))) return new JSONObject();
        return new JSONObject().put("done", current.done).put("total", current.total).put("waiting", current.waiting);
    }

    synchronized JSONObject stop(JSONObject input) throws Exception {
        stoppedFlow = id(input.getString("flowId"));
        Flow current = active;
        if (current != null && current.id.equals(stoppedFlow)) {
            current.cancelled = true;
            if (current.request != null) current.request.disconnect();
        }
        return new JSONObject();
    }

    JSONObject execute(JSONObject state, JSONObject input) throws Exception {
        if (!input.has("flowId")) return executeOperation(state, input);
        Flow current = new Flow(id(input.getString("flowId")));
        synchronized (this) {
            if (active != null) throw new IOException("已有项目正在传输");
            if (current.id.equals(stoppedFlow)) throw new IOException("项目传输已取消");
            active = current;
        }
        flow.set(current);
        try { return executeOperation(state, input); }
        finally {
            flow.remove();
            synchronized (this) { active = null; }
        }
    }

    private JSONObject executeOperation(JSONObject state, JSONObject input) throws Exception {
        String me = link.session(state).getString("deviceId");
        switch (input.getString("operation")) {
            case "offerBundle": {
                String target = id(input.getString("target"));
                peer(state, me, target);
                JSONObject bundle = bundle(files.artifact(input.getString("artifactId")));
                JSONObject body = new JSONObject().put("sourceDeviceId", me).put("targetDeviceId", target)
                    .put("projectId", bundle.getString("projectId"))
                    .put("baseRevision", bundle.isNull("baseRevision") ? bundle.getString("revision") : bundle.getString("baseRevision"))
                    .put("purpose", "handoff").put("protocolVersion", 1).put("capabilities", capabilities());
                return entity(post(state, "/sessions", body, input.getString("key")), "session");
            }
            case "acceptBundle": {
                JSONObject session = handoff(state, input.getString("id"), me, false);
                String id = itemId(session, "session");
                peer(state, me, session.getString("sourceDeviceId"));
                if ("ready".equals(stateOf(session))) return session;
                JSONObject offered = capabilities();
                if (input.optBoolean("batches")) offered.getJSONArray("formats").put(BATCH_FORMAT);
                return entity(post(state, "/sessions/" + id + "/accept", new JSONObject().put("capabilities", offered), "accept-" + id), "session");
            }
            case "uploadBundle": return uploadHandoff(state, input, me);
            case "downloadBundle": return downloadHandoff(state, input, me);
            case "acceptResult": return acceptResult(state, input, me);
            case "downloadResult": return downloadResult(state, input, me);
            case "saveBundle": return uploadStorage(state, input, me);
            case "restoreBundle": return downloadStorage(state, input, me);
            default: throw new IOException("未知的工程交接操作");
        }
    }

    private JSONObject uploadHandoff(JSONObject state, JSONObject input, String me) throws Exception {
        JSONObject session = handoff(state, input.getString("id"), me, true);
        String sessionId = itemId(session, "session"), target = id(session.getString("targetDeviceId"));
        File file = files.artifact(input.getString("artifactId"));
        JSONObject bundle = bundle(file);
        equal(session, "projectId", bundle.getString("projectId"));
        byte[] key = handoffKey(state, session, peer(state, me, target), FORMAT);
        File directory = directory(me, "upload/" + sessionId + "/" + input.getString("artifactId"));
        try {
            if (usesBatches(session)) return uploadBatches(state, session, file, directory, key);
            JSONArray manifest = prepare(file, directory, key, HANDOFF);
            checkFlow();
            JSONObject body = new JSONObject().put("sessionId", sessionId).put("sourceDeviceId", me).put("targetDeviceId", target)
                .put("projectId", session.getString("projectId")).put("objects", manifest);
            JSONObject transfer = entity(post(state, "/transfers", body, "transfer-" + directory.getName()), "transfer");
            String transferId = itemId(transfer, "transfer");
            checkTransfer(transfer, session);
            upload(state, "/transfers/" + transferId, manifest, transfer, directory, HANDOFF);
            return new JSONObject().put("transferId", transferId).put("sessionId", sessionId);
        } finally { Arrays.fill(key, (byte) 0); }
    }

    private JSONObject downloadHandoff(JSONObject state, JSONObject input, String me) throws Exception {
        JSONObject session = handoff(state, input.getString("id"), me, false);
        if (usesBatches(session)) {
            byte[] key = handoffKey(state, session, peer(state, me, session.getString("sourceDeviceId")), FORMAT);
            try { return downloadBatches(state, session, directory(me, "batches/" + itemId(session, "session")), key, input.optLong("archiveBytes")); }
            finally { Arrays.fill(key, (byte) 0); }
        }
        String transferId = id(input.optString("transferId", session.optString("transferId")));
        String route = "/transfers/" + transferId;
        JSONObject transfer = entity(get(state, route), "transfer");
        checkTransfer(transfer, session);
        byte[] key = handoffKey(state, session, peer(state, me, session.getString("sourceDeviceId")), FORMAT);
        try {
            JSONObject preview = receive(state, route, transfer, directory(me, route), key, HANDOFF, session.getString("projectId"), null);
            post(state, route + "/receipts", new JSONObject().put("status", "verified"), "verified-" + transferId);
            return preview.put("linkTransferId", transferId);
        } finally { Arrays.fill(key, (byte) 0); }
    }

    private JSONObject uploadBatches(JSONObject state, JSONObject session, File archive, File directory, byte[] key) throws Exception {
        long size = archive.length();
        long total = batchTotal(size);
        Flow current = flow.get();
        if (current != null) current.total = total;
        String sessionId = itemId(session, "session"), last = "";
        String pending = "";
        long done = 0;
        try {
            for (long offset = 0; offset < size;) {
                long length = Math.min(size - offset, BATCH_BYTES);
                byte[] batchKey = batchKey(key, offset);
                JSONArray manifest;
                try { manifest = prepare(archive, directory, batchKey, HANDOFF, offset, length, batchHeader(size, offset)); }
                finally { Arrays.fill(batchKey, (byte) 0); }
                JSONObject body = new JSONObject().put("sessionId", sessionId).put("projectId", session.getString("projectId"))
                    .put("sourceDeviceId", session.getString("sourceDeviceId")).put("targetDeviceId", session.getString("targetDeviceId"))
                    .put("objects", manifest);
                JSONObject transfer = reserveBatch(state, body);
                checkTransfer(transfer, session);
                last = itemId(transfer, "transfer");
                String route = "/transfers/" + last;
                pending = route;
                long start = done;
                retryBatch(() -> {
                    JSONObject latest = entity(get(state, route), "transfer");
                    checkTransfer(latest, session);
                    upload(state, route, manifest, latest, directory, HANDOFF, start, true);
                    return null;
                }, false);
                clearBatch(directory);
                for (;;) {
                    JSONObject latest = retryBatch(() -> entity(get(state, route), "transfer"), false);
                    if (!latest.isNull("appliedAt") || Set.of("applied", "completed").contains(stateOf(latest))) break;
                    if (CLOSED.contains(stateOf(latest))) throw new IOException("传输已取消");
                    waitBatch(1200);
                }
                pending = "";
                done += batchCipherBytes(length);
                offset += length;
            }
            return new JSONObject().put("transferId", last).put("sessionId", sessionId);
        } finally {
            if (!pending.isEmpty()) cancelBatch(state, pending);
            clearBatch(directory);
        }
    }

    private JSONObject downloadBatches(JSONObject state, JSONObject session, File directory, byte[] key, long size) throws Exception {
        long total = batchTotal(size);
        Flow current = flow.get();
        if (current != null) current.total = total;
        space(directory, size + HANDOFF);
        String sessionId = itemId(session, "session"), last = "";
        Set<String> seen = new HashSet<>();
        File archive = new File(directory, "bundle.zip");
        long offset = 0, done = 0;
        boolean prepared = false;
        try {
            try (FileOutputStream out = new FileOutputStream(archive)) {
                while (offset < size) {
                    checkFlow();
                    JSONArray transfers = retryBatch(() -> list(get(state, "/transfers?limit=30"), "transfers"), false);
                    JSONObject next = null;
                    for (int i = 0; i < transfers.length(); i++) {
                        JSONObject item = transfers.getJSONObject(i);
                        if (sessionId.equals(item.optString("sessionId")) && DOWNLOADABLE.contains(stateOf(item)) &&
                            !seen.contains(itemId(item, "transfer"))) { next = item; break; }
                    }
                    if (current != null) current.waiting = next == null && offset > 0;
                    if (next == null) { waitBatch(1200); continue; }
                    last = itemId(next, "transfer");
                    String route = "/transfers/" + last;
                    JSONObject batch = retryBatch(() -> entity(get(state, route), "transfer"), false);
                    checkTransfer(batch, session);
                    long length = Math.min(size - offset, BATCH_BYTES);
                    long start = done;
                    byte[] batchKey = batchKey(key, offset);
                    try {
                        File part = retryBatch(() -> assemble(state, route, batch, directory, batchKey, HANDOFF, start, true), false);
                        try (InputStream in = new BufferedInputStream(new FileInputStream(part))) {
                            if (part.length() != length + BATCH_HEADER || !Arrays.equals(batchHeader(size, offset), readExact(in, BATCH_HEADER)))
                                throw new IOException("分批工程包的大小或顺序不一致");
                            byte[] bytes = new byte[65536];
                            for (int count; (count = in.read(bytes)) != -1;) {
                                checkFlow();
                                out.write(bytes, 0, count);
                            }
                            out.getFD().sync();
                        } finally { Files.deleteIfExists(part.toPath()); }
                    } finally {
                        Arrays.fill(batchKey, (byte) 0);
                        clearBatch(directory);
                    }
                    offset += length;
                    done += batchCipherBytes(length);
                    seen.add(last);
                    receipt(state, route, last, "verified");
                    if (offset < size) receipt(state, route, last, "applied");
                }
            }
            equal(bundle(archive), "projectId", session.getString("projectId"));
            checkFlow();
            JSONObject result = files.preview(archive, "modmind-handoff.zip").put("linkTransferId", last);
            prepared = true;
            return result;
        } finally {
            if (!prepared && !last.isEmpty()) cancelBatch(state, "/transfers/" + last);
            Files.deleteIfExists(archive.toPath());
        }
    }

    private void receipt(JSONObject state, String route, String id, String status) throws Exception {
        retryBatch(() -> post(state, route + "/receipts", new JSONObject().put("status", status), status + "-" + id), false);
    }

    private JSONObject reserveBatch(JSONObject state, JSONObject body) throws Exception {
        String[] reservation = { UUID.randomUUID().toString() };
        return retryBatch(() -> {
            try { return entity(post(state, "/transfers", body, reservation[0]), "transfer"); }
            catch (MobileLink.SiteError error) {
                if (quotaPending(error)) reservation[0] = UUID.randomUUID().toString();
                throw error;
            }
        }, true);
    }

    private static boolean quotaPending(MobileLink.SiteError error) {
        return Set.of("STORAGE_QUOTA_EXCEEDED", "DOWNLOAD_QUOTA_EXCEEDED").contains(error.code);
    }

    private void cancelBatch(JSONObject state, String route) {
        try { post(state, route + "/cancel", new JSONObject(), null); }
        catch (Exception ignored) { /* The session is also cancelled by the caller. */ }
    }

    private static boolean usesBatches(JSONObject session) {
        JSONObject negotiated = session.optJSONObject("negotiated");
        return negotiated != null && contains(negotiated.optJSONArray("formats"), BATCH_FORMAT);
    }

    private static long batchCipherBytes(long length) {
        long size = length + BATCH_HEADER;
        return size + (size + OBJECT - OVERHEAD - 1) / (OBJECT - OVERHEAD) * OVERHEAD;
    }

    private static long batchTotal(long size) throws IOException {
        if (size < 1 || size > ARCHIVE_LIMIT) throw new IOException("工程压缩包超过 1 GiB 或为空");
        long tail = size % BATCH_BYTES;
        return size / BATCH_BYTES * HANDOFF + (tail == 0 ? 0 : batchCipherBytes(tail));
    }

    private static byte[] batchHeader(long size, long offset) {
        return ByteBuffer.allocate(BATCH_HEADER).put(new byte[]{'M','M','B','1'}).putLong(size).putLong(offset).array();
    }

    private static byte[] batchKey(byte[] key, long offset) throws Exception {
        Mac hmac = Mac.getInstance("HmacSHA256");
        hmac.init(new SecretKeySpec("modmind-project-batch-v1".getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] prk = hmac.doFinal(key);
        try {
            hmac.init(new SecretKeySpec(prk, "HmacSHA256"));
            hmac.update(Long.toString(offset).getBytes(StandardCharsets.UTF_8));
            hmac.update((byte) 1);
            return hmac.doFinal();
        } finally { Arrays.fill(prk, (byte) 0); }
    }

    private static void clearBatch(File directory) throws IOException {
        File[] files = directory.listFiles(file -> file.isFile() && !file.getName().equals("bundle.zip"));
        if (files != null) for (File file : files) Files.deleteIfExists(file.toPath());
    }

    private interface BatchOperation<T> { T run() throws Exception; }

    private static <T> T retryBatch(BatchOperation<T> action, boolean reserving) throws Exception {
        long deadline = android.os.SystemClock.elapsedRealtime() + (reserving ? 480000 : 90000);
        for (;;) {
            checkFlow();
            try {
                T result = action.run();
                if (reserving && flow.get() != null) flow.get().waiting = false;
                return result;
            }
            catch (IOException error) {
                boolean retry = true;
                if (error instanceof MobileLink.SiteError) {
                    MobileLink.SiteError site = (MobileLink.SiteError) error;
                    JSONObject reason = site.response.optJSONObject("error");
                    boolean waiting = reserving && quotaPending(site);
                    if (waiting && flow.get() != null) flow.get().waiting = true;
                    retry = waiting || reason != null && reason.optBoolean("retryable");
                }
                if (!retry || android.os.SystemClock.elapsedRealtime() >= deadline) throw error;
                waitBatch(reserving ? 5000 : 2000);
            }
        }
    }

    private static void waitBatch(long millis) throws Exception {
        for (long remaining = millis; remaining > 0; remaining -= 250) {
            checkFlow();
            Thread.sleep(Math.min(250, remaining));
        }
    }

    private JSONObject acceptResult(JSONObject state, JSONObject input, String me) throws Exception {
        JSONObject session = handoff(state, input.getString("id"), me, false);
        String id = itemId(session, "session"), from = id(input.getString("sourceDeviceId"));
        String project = id(input.getString("projectId"));
        equal(session, "sourceDeviceId", from);
        equal(session, "projectId", project);
        if (Set.of("offered", "pending", "requested").contains(stateOf(session))) {
            peer(state, me, from);
            session = entity(post(state, "/sessions/" + id + "/accept", new JSONObject().put("capabilities", capabilities()), "accept-" + id), "session");
            equal(session, "targetDeviceId", me);
            equal(session, "sourceDeviceId", from);
            equal(session, "projectId", project);
        }
        return session;
    }

    private JSONObject downloadResult(JSONObject state, JSONObject input, String me) throws Exception {
        JSONObject session = acceptResult(state, input, me);
        String from = session.getString("sourceDeviceId");
        String transferId = id(input.getString("transferId")), route = "/transfers/" + transferId;
        JSONObject transfer = entity(get(state, route), "transfer");
        checkTransfer(transfer, session);
        String name = input.getString("name"), sha = input.getString("sha256");
        long size = input.getLong("sizeBytes");
        if (!name.matches("[A-Za-z0-9_][A-Za-z0-9_.-]{0,179}") || !sha.matches("[a-f0-9]{64}") || size <= 0 || size > HANDOFF)
            throw new IOException("远程产物的名称或校验值无效");
        byte[] key = handoffKey(state, session, peer(state, me, from), RESULT_FORMAT);
        File directory = directory(me, route + "/" + sha);
        File receipt = new File(directory, "receipt.json");
        try {
            JSONObject saved;
            if (receipt.isFile() && receipt.length() < 8192) {
                saved = new JSONObject(new String(Files.readAllBytes(receipt.toPath()), StandardCharsets.UTF_8));
            } else {
                File artifact = assemble(state, route, transfer, directory, key, HANDOFF);
                try {
                    if (artifact.length() != size || !sha.equals(fileHex(artifact))) throw new IOException("远程产物校验失败");
                    post(state, route + "/receipts", new JSONObject().put("status", "verified"), "verified-" + transferId);
                    saved = files.saveArtifact(artifact, name);
                    File part = new File(directory, "receipt.tmp");
                    Files.write(part.toPath(), saved.toString().getBytes(StandardCharsets.UTF_8));
                    publish(part, receipt);
                } finally { Files.deleteIfExists(artifact.toPath()); }
            }
            post(state, route + "/receipts", new JSONObject().put("status", "applied"), "applied-" + transferId);
            return saved;
        } finally { Arrays.fill(key, (byte) 0); }
    }

    private JSONObject uploadStorage(JSONObject state, JSONObject input, String me) throws Exception {
        String kind = input.getString("kind"), artifactId = input.getString("artifactId"), recovery = input.getString("recoveryKey");
        int retention = "backup".equals(kind) ? input.getInt("retentionDays") : 0;
        if (!"private".equals(kind) && (!"backup".equals(kind) || retention < 1 || retention > 30)) throw new IOException("云空间类型或保留期无效");
        File file = files.artifact(artifactId);
        JSONObject bundle = bundle(file);
        String project = bundle.getString("projectId"), revision = bundle.getString("revision");
        String label = input.optString("label", "").trim();
        if (label.isEmpty() || label.length() > 100) throw new IOException("请输入备份名称");
        byte[] key = recoveryKey(recovery, project, revision);
        File directory = directory(me, String.join("/", "save", artifactId, kind, String.valueOf(retention), label, MobileLink.sha256(recovery)));
        try {
            File receipt = new File(directory, "version-id");
            String versionId = receipt.isFile() ? id(new String(Files.readAllBytes(receipt.toPath()), StandardCharsets.UTF_8)) : null;
            JSONArray manifest;
            JSONObject version = null;
            File requestFile = new File(directory, "create-key");
            if (versionId != null) {
                try {
                    version = entity(get(state, "/storage/versions/" + versionId), "version");
                    checkStorageVersion(version, versionId, kind, project, revision);
                    if (storageReady(version)) return version;
                    if (Set.of("deleted", "expired").contains(stateOf(version))) version = null;
                } catch (MobileLink.SiteError error) {
                    if (!Set.of("VERSION_NOT_FOUND", "STORAGE_VERSION_NOT_FOUND").contains(error.code)) throw error;
                }
                if (version == null) {
                    writeReceipt(directory, requestFile, UUID.randomUUID().toString());
                    Files.deleteIfExists(new File(directory, "objects.json").toPath());
                    Files.deleteIfExists(receipt.toPath());
                }
            }
            if (version == null) {
                String requestKey;
                if (requestFile.isFile()) {
                    requestKey = id(new String(Files.readAllBytes(requestFile.toPath()), StandardCharsets.UTF_8));
                } else {
                    // Preserve the old request key when an earlier client may have already reserved this upload.
                    requestKey = new File(directory, "objects.json").isFile() ? "storage-" + directory.getName() : UUID.randomUUID().toString();
                    writeReceipt(directory, requestFile, requestKey);
                }
                manifest = prepare(file, directory, key, STORAGE);
                JSONObject body = new JSONObject().put("kind", kind).put("projectId", project).put("revision", revision)
                    .put("label", label).put("scope", "full").put("objects", manifest);
                if ("backup".equals(kind)) body.put("retentionDays", retention);
                try {
                    version = entity(post(state, "/storage/versions", body, requestKey), "version");
                } catch (MobileLink.SiteError rejected) {
                    JSONObject error = rejected.response.optJSONObject("error");
                    if (!"INVALID_INPUT".equals(rejected.code) || error == null || error.optBoolean("retryable")) throw rejected;
                    writeReceipt(directory, requestFile, UUID.randomUUID().toString());
                    throw new IOException("云端拒绝创建备份版本，文件尚未上传。" + error.optString("message"), rejected);
                }
                versionId = itemId(version, "version");
                checkStorageVersion(version, versionId, kind, project, revision);
                checkManifest(objects(version, STORAGE), manifest);
                writeReceipt(directory, receipt, versionId);
            } else {
                manifest = prepare(file, directory, key, STORAGE);
            }
            String route = "/storage/versions/" + versionId;
            upload(state, route, manifest, version, directory, STORAGE);
            JSONObject confirmed = entity(get(state, route), "version");
            checkStorageVersion(confirmed, versionId, kind, project, revision);
            if (!storageReady(confirmed)) throw new IOException("云端尚未确认备份完成，可继续重试");
            return confirmed;
        } finally { Arrays.fill(key, (byte) 0); }
    }

    private static void writeReceipt(File directory, File destination, String value) throws IOException {
        File part = new File(directory, destination.getName() + ".tmp");
        Files.write(part.toPath(), value.getBytes(StandardCharsets.UTF_8));
        publish(part, destination);
    }

    private static void checkStorageVersion(JSONObject version, String versionId, String kind, String project, String revision) throws Exception {
        if (!versionId.equals(itemId(version, "version"))) throw new IOException("云端确认的版本与本机备份不符");
        equal(version, "kind", kind);
        equal(version, "projectId", project);
        equal(version, "revision", revision);
    }

    private static boolean storageReady(JSONObject version) {
        return Set.of("ready", "complete", "available", "uploaded", "verified").contains(stateOf(version));
    }

    private JSONObject downloadStorage(JSONObject state, JSONObject input, String me) throws Exception {
        String route = "/storage/versions/" + id(input.getString("id"));
        JSONObject version = entity(get(state, route), "version");
        String project = id(version.getString("projectId")), revision = version.getString("revision");
        byte[] key = recoveryKey(input.getString("recoveryKey"), project, revision);
        try { return receive(state, route, version, directory(me, route), key, STORAGE, project, revision); }
        finally { Arrays.fill(key, (byte) 0); }
    }

    private static JSONObject capabilities() throws Exception {
        return new JSONObject().put("version", 1).put("formats", new JSONArray().put(FORMAT).put(RESULT_FORMAT)).put("transports", new JSONArray().put("ros"))
            .put("maxFileBytes", HANDOFF).put("maxTotalBytes", HANDOFF);
    }

    private JSONObject handoff(JSONObject state, String value, String me, boolean sending) throws Exception {
        String id = id(value);
        JSONObject session = entity(get(state, "/sessions/" + id), "session");
        if (!id.equals(itemId(session, "session"))) throw new IOException("交接会话已变化");
        equal(session, sending ? "sourceDeviceId" : "targetDeviceId", me);
        return session;
    }

    private static void checkTransfer(JSONObject transfer, JSONObject session) throws Exception {
        equal(transfer, "sessionId", itemId(session, "session"));
        for (String field : new String[]{"projectId", "sourceDeviceId", "targetDeviceId"}) equal(transfer, field, session.getString(field));
    }

    private String peer(JSONObject state, String me, String peer) throws Exception {
        id(peer);
        JSONArray pairs = list(get(state, "/pairings?limit=50"), "pairings");
        boolean confirmed = false;
        for (int i = 0; i < pairs.length(); i++) {
            JSONObject pair = pairs.getJSONObject(i);
            String from = pair.optString("sourceDeviceId"), to = pair.optString("targetDeviceId");
            if ("confirmed".equals(stateOf(pair)) && "handoff".equals(pair.optString("purpose"))
                && (me.equals(from) && peer.equals(to) || me.equals(to) && peer.equals(from))) confirmed = true;
        }
        if (!confirmed) throw new IOException("请先确认与这台设备的工程交接配对");
        JSONArray devices = list(get(state, "/devices"), "devices");
        for (int i = 0; i < devices.length(); i++) {
            JSONObject device = devices.getJSONObject(i);
            if (peer.equals(itemId(device, "device")) && device.isNull("revokedAt") && !device.optBoolean("revoked")) return device.getString("publicKey");
        }
        throw new IOException("配对设备已不可用");
    }

    private byte[] handoffKey(JSONObject state, JSONObject session, String peer, String format) throws Exception {
        JSONObject negotiated = session.optJSONObject("negotiated");
        if (!"ready".equals(stateOf(session)) || negotiated == null ||
            !contains(negotiated.optJSONArray("transports"), "ros") || !contains(negotiated.optJSONArray("formats"), format))
            throw new IOException("等待对端接受云端暂存交接");
        byte[] raw = MobileLink.agreement(state, peer);
        try { return derive(raw, itemId(session, "session"), new JSONArray().put("modmind-link-handoff-v1")
            .put(session.getString("sourceDeviceId")).put(session.getString("targetDeviceId")).put(session.getString("projectId"))); }
        finally { Arrays.fill(raw, (byte) 0); }
    }

    private static byte[] recoveryKey(String recovery, String project, String revision) throws Exception {
        if (!recovery.matches("[A-Za-z0-9_-]{43}") || !revision.matches("sha256-[a-f0-9]{64}")) throw new IOException("请填写完整的恢复密钥");
        byte[] raw = Base64.getUrlDecoder().decode(recovery);
        try {
            if (!recovery.equals(Base64.getUrlEncoder().withoutPadding().encodeToString(raw))) throw new IOException("恢复密钥格式无效");
            return derive(raw, "modmind-link-storage-v1", new JSONArray().put("modmind-link-storage-v1").put(project).put(revision));
        } finally { Arrays.fill(raw, (byte) 0); }
    }

    static byte[] derive(byte[] secret, String salt, JSONArray info) throws Exception {
        Mac hmac = Mac.getInstance("HmacSHA256");
        hmac.init(new SecretKeySpec(salt.getBytes(StandardCharsets.UTF_8), "HmacSHA256"));
        byte[] prk = hmac.doFinal(secret);
        try {
            hmac.init(new SecretKeySpec(prk, "HmacSHA256"));
            hmac.update(info.toString().getBytes(StandardCharsets.UTF_8));
            hmac.update((byte) 1);
            return hmac.doFinal();
        } finally { Arrays.fill(prk, (byte) 0); }
    }

    private static JSONArray prepare(File file, File directory, byte[] key, int limit) throws Exception {
        return prepare(file, directory, key, limit, 0, file.length(), new byte[0]);
    }

    private static JSONArray prepare(File file, File directory, byte[] key, int limit, long offset, long length, byte[] prefix) throws Exception {
        long size = length + prefix.length;
        int count = (int) ((size + OBJECT - OVERHEAD - 1) / (OBJECT - OVERHEAD));
        if (size <= 0 || size + count * OVERHEAD > limit) throw new IOException("工程包超出本次可传输容量");
        File metadata = new File(directory, "objects.json");
        if (metadata.isFile()) {
            if (metadata.length() >= 8192) throw new IOException("对象清单已损坏，请重新准备工程包");
            JSONArray cached = new JSONArray(new String(Files.readAllBytes(metadata.toPath()), StandardCharsets.UTF_8));
            if (limit != STORAGE) return cached;
            if (cached.length() != count) throw new IOException("暂存块数量与备份不一致，请重新准备");
            JSONArray descriptors = new JSONArray();
            for (int i = 0; i < count; i++) {
                checkFlow();
                int sizeBytes = (int) Math.min(OBJECT - OVERHEAD, size - (long) i * (OBJECT - OVERHEAD)) + OVERHEAD;
                File block = new File(directory, "block-" + i);
                String digest;
                if (block.isFile()) {
                    if (block.length() != sizeBytes) throw new IOException("暂存块大小已变化，请重新准备备份");
                    digest = standard(fileDigest(block));
                    // A retry must describe the ciphertext reserved by the original request.
                    if (!digest.equals(cached.getJSONObject(i).getString("sha256"))) throw new IOException("暂存块校验失败，请重新准备备份");
                } else {
                    // Older clients discarded local ciphertext after confirming the upload.
                    JSONObject previous = cached.getJSONObject(i);
                    digest = previous.getString("sha256");
                    if (previous.getLong("sizeBytes") != sizeBytes || !digest.matches("[A-Za-z0-9+/]{43}="))
                        throw new IOException("上次备份的对象清单无效，请重新准备");
                }
                descriptors.put(new JSONObject().put("sizeBytes", sizeBytes).put("sha256", digest));
            }
            return descriptors;
        }
        space(directory, size + count * OVERHEAD);
        JSONArray objects = new JSONArray();
        try (FileInputStream input = new FileInputStream(file); InputStream in = new BufferedInputStream(input)) {
            input.getChannel().position(offset);
            long remaining = size;
            for (int i = 0; i < count; i++) {
                checkFlow();
                byte[] plain = new byte[(int) Math.min(OBJECT - OVERHEAD, remaining)];
                int prefixBytes = i == 0 ? prefix.length : 0;
                if (prefixBytes > 0) System.arraycopy(prefix, 0, plain, 0, prefixBytes);
                new DataInputStream(in).readFully(plain, prefixBytes, plain.length - prefixBytes);
                remaining -= plain.length;
                byte[] nonce = new byte[12]; RANDOM.nextBytes(nonce);
                byte[] header = ByteBuffer.allocate(24).put(MAGIC).putInt(i).putInt(count).put(nonce).array();
                byte[] encrypted;
                try { encrypted = cipher(Cipher.ENCRYPT_MODE, key, header).doFinal(plain); }
                finally { Arrays.fill(plain, (byte) 0); }
                MessageDigest hash = MessageDigest.getInstance("SHA-256");
                hash.update(header); hash.update(encrypted);
                File part = new File(directory, "writing");
                try (OutputStream out = new FileOutputStream(part)) { out.write(header); out.write(encrypted); }
                publish(part, new File(directory, "block-" + i));
                objects.put(new JSONObject().put("sizeBytes", header.length + encrypted.length).put("sha256", standard(hash.digest())));
            }
            if (offset + length == file.length() && in.read() != -1) throw new IOException("工程包已变化，请重新生成");
        }
        File part = new File(directory, "writing");
        Files.write(part.toPath(), objects.toString().getBytes(StandardCharsets.UTF_8));
        publish(part, metadata);
        return objects;
    }

    private static void checkManifest(JSONObject[] objects, JSONArray manifest) throws Exception {
        if (objects.length != manifest.length()) throw new IOException("云端对象清单与本机不同");
        for (int i = 0; i < objects.length; i++) {
            JSONObject local = manifest.getJSONObject(i);
            equal(objects[i], "sha256", local.getString("sha256"));
            if (objects[i].getLong("sizeBytes") != local.getLong("sizeBytes")) throw new IOException("云端对象大小与本机不同");
        }
    }

    private void upload(JSONObject state, String route, JSONArray manifest, JSONObject container, File directory, int limit) throws Exception {
        upload(state, route, manifest, container, directory, limit, 0, false);
    }

    private void upload(JSONObject state, String route, JSONArray manifest, JSONObject container, File directory, int limit, long start, boolean batched) throws Exception {
        JSONObject[] objects = objects(container, limit);
        checkManifest(objects, manifest);
        Flow current = flow.get();
        if (current != null && !batched) {
            current.total = 0;
            for (JSONObject object : objects) current.total += object.getLong("sizeBytes");
        }
        long done = start;
        for (int i = 0; i < objects.length; i++) {
            checkFlow();
            JSONObject object = objects[i];
            long offset = done;
            done += object.getLong("sizeBytes");
            if (Set.of("uploaded", "complete", "verified", "ready", "confirmed").contains(stateOf(object))) {
                progressBytes(current, done);
                continue;
            }
            String objectId = itemId(object, "object");
            JSONObject body = new JSONObject().put("objectId", objectId);
            File attempt = new File(directory, "attempt-" + objectId);
            if (attempt.isFile()) {
                try {
                    post(state, route + "/complete-upload", body, null);
                    progressBytes(current, done);
                    continue;
                } catch (MobileLink.SiteError error) {
                    if (!error.code.matches(".*(?:MISSING|INCOMPLETE|NOT_UPLOADED|NOT_FOUND|OBJECT_NOT_READY).*")) throw error;
                }
            }
            File file = new File(directory, "block-" + i);
            if (!verified(file, object)) throw new IOException("本机暂存块已变化，请重新生成工程包");
            HttpURLConnection request = grant(post(state, route + "/upload-grants", body, null), "PUT");
            request.setDoOutput(true);
            request.setFixedLengthStreamingMode(file.length());
            int httpStatus;
            try {
                Files.write(attempt.toPath(), new byte[0]);
                track(request);
                try (InputStream in = new FileInputStream(file); OutputStream out = request.getOutputStream()) { stream(in, out, file.length(), offset); }
                httpStatus = request.getResponseCode();
            } catch (IOException interrupted) {
                checkFlow();
                // A lost PUT response is inconclusive. HEAD validation is authoritative.
                try { post(state, route + "/complete-upload", body, null); progressBytes(current, done); continue; }
                catch (MobileLink.SiteError failure) { throw new IOException("对象上传未确认，可继续重试", failure); }
            } finally { request.disconnect(); }
            if ((httpStatus < 200 || httpStatus >= 300) && httpStatus != 412 && httpStatus < 500) throw new IOException("对象上传失败，请重试");
            checkFlow();
            post(state, route + "/complete-upload", body, null);
        }
        File[] blocks = directory.listFiles(file -> file.getName().startsWith("block-"));
        if (blocks != null) for (File block : blocks) Files.deleteIfExists(block.toPath());
    }

    private static String stateOf(JSONObject item) {
        return item.optString("state", item.optString("status"));
    }

    private JSONObject receive(JSONObject state, String route, JSONObject container, File directory, byte[] key, int limit, String project, String revision) throws Exception {
        File archive = assemble(state, route, container, directory, key, limit);
        try {
            JSONObject bundle = bundle(archive);
            equal(bundle, "projectId", project);
            if (revision != null) equal(bundle, "revision", revision);
            return files.preview(archive, "modmind-handoff.zip");
        } finally { Files.deleteIfExists(archive.toPath()); }
    }

    private File assemble(JSONObject state, String route, JSONObject container, File directory, byte[] key, int limit) throws Exception {
        return assemble(state, route, container, directory, key, limit, 0, false);
    }

    private File assemble(JSONObject state, String route, JSONObject container, File directory, byte[] key, int limit, long start, boolean batched) throws Exception {
        JSONObject[] objects = objects(container, limit);
        long bytes = 0;
        for (JSONObject object : objects) bytes += object.getLong("sizeBytes");
        Flow current = flow.get();
        if (current != null && !batched) current.total = bytes;
        long offset = start;
        space(directory, bytes * 2);
        File archive = new File(directory, "receiving.zip");
        boolean complete = false;
        try {
            try (OutputStream out = new BufferedOutputStream(new FileOutputStream(archive))) {
                for (int i = 0; i < objects.length; i++) {
                    checkFlow();
                    JSONObject object = objects[i];
                    String objectId = itemId(object, "object");
                    File file = new File(directory, "received-" + i);
                    if (!verified(file, object)) {
                        JSONObject body = new JSONObject().put("objectId", objectId);
                        String grantKey = batched ? "batch-get-" + MobileLink.sha256(objectId + ":" + System.currentTimeMillis() / 30000) : null;
                        HttpURLConnection request = grant(post(state, route + "/download-grants", body, grantKey), "GET");
                        File partial = new File(directory, "downloading");
                        try {
                            track(request);
                            if (request.getResponseCode() != 200) throw new IOException("对象授权暂不可用，请重试");
                            try (InputStream in = request.getInputStream(); OutputStream target = new FileOutputStream(partial)) {
                                stream(in, target, object.getLong("sizeBytes"), offset);
                            }
                            if (!verified(partial, object)) throw new IOException("下载对象校验失败");
                            publish(partial, file);
                        } finally { request.disconnect(); Files.deleteIfExists(partial.toPath()); }
                    }
                    offset += object.getLong("sizeBytes");
                    progressBytes(current, offset);
                    try (InputStream in = new FileInputStream(file)) {
                        byte[] header = readExact(in, 24);
                        ByteBuffer prefix = ByteBuffer.wrap(header);
                        if (prefix.getInt() != ByteBuffer.wrap(MAGIC).getInt() || prefix.getInt() != i || prefix.getInt() != objects.length)
                            throw new IOException("加密块序号不一致");
                        byte[] encoded = readExact(in, object.getInt("sizeBytes") - header.length);
                        byte[] plain;
                        try { plain = cipher(Cipher.DECRYPT_MODE, key, header).doFinal(encoded); }
                        catch (java.security.GeneralSecurityException mismatch) { throw new IOException("恢复密钥或加密块校验不正确"); }
                        try { out.write(plain); } finally { Arrays.fill(plain, (byte) 0); }
                    }
                }
            }
            complete = true;
            return archive;
        } finally { if (!complete) Files.deleteIfExists(archive.toPath()); }
    }

    private static JSONObject[] objects(JSONObject value, int limit) throws Exception {
        JSONArray list = value.getJSONArray("objects");
        if (list.length() < 1 || list.length() > (limit == HANDOFF ? 8 : 16)) throw new IOException("云端对象数量无效");
        JSONObject[] objects = new JSONObject[list.length()];
        Set<String> ids = new HashSet<>();
        long bytes = 0;
        for (int i = 0; i < list.length(); i++) {
            JSONObject object = list.getJSONObject(i);
            long size = object.getLong("sizeBytes");
            int index = object.optInt("index", i);
            if (index < 0 || index >= objects.length || objects[index] != null || !ids.add(itemId(object, "object")) ||
                size <= OVERHEAD || size > OBJECT || !object.getString("sha256").matches("[A-Za-z0-9+/]{43}="))
                throw new IOException("云端对象清单无效");
            objects[index] = object;
            bytes += size;
        }
        if (bytes > limit) throw new IOException("云端对象超过本机传输限额");
        return objects;
    }

    private static HttpURLConnection grant(JSONObject response, String method) throws Exception {
        JSONObject grant = entity(response, "grant");
        URI uri = URI.create(grant.getString("url"));
        if (!"https".equals(uri.getScheme()) || uri.getHost() == null || uri.getRawUserInfo() != null || uri.getRawFragment() != null ||
            !method.equals(grant.optString("method", method))) throw new IOException("对象短期授权地址无效");
        if (grant.has("expiresAt") && !MobileLink.unexpired(grant.optString("expiresAt"), 0)) throw new IOException("对象授权已过期，请重试");
        HttpURLConnection connection = (HttpURLConnection) uri.toURL().openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(8000);
        connection.setReadTimeout(15000);
        connection.setRequestMethod(method);
        JSONObject headers = grant.optJSONObject("headers");
        if (headers != null) {
            var keys = headers.keys();
            while (keys.hasNext()) {
                String name = keys.next(), value = headers.getString(name);
                if (!name.matches("[A-Za-z0-9-]{1,100}") || name.matches("(?i)authorization|cookie|proxy-authorization|transfer-encoding") ||
                    value.length() > 4096 || value.contains("\r") || value.contains("\n")) throw new IOException("对象授权头无效");
                connection.setRequestProperty(name, value);
            }
        }
        return connection;
    }

    private File directory(String me, String context) throws Exception {
        if (!cache.isDirectory() && !cache.mkdirs()) throw new IOException("无法创建交接暂存目录");
        String id = MobileLink.sha256(me + "/" + context).substring(0, 40);
        File[] previous = cache.listFiles(File::isDirectory);
        if (previous != null) {
            Arrays.sort(previous, Comparator.comparingLong(File::lastModified).reversed());
            for (int i = 0; i < previous.length; i++) {
                File folder = previous[i];
                if (folder.getName().equals(id) || i < 3 && System.currentTimeMillis() - folder.lastModified() <= LIFETIME) continue;
                File[] children = folder.listFiles(File::isFile);
                if (children != null) for (File child : children) Files.deleteIfExists(child.toPath());
                Files.deleteIfExists(folder.toPath());
            }
        }
        File result = new File(cache, id);
        if (!result.isDirectory() && !result.mkdir()) throw new IOException("无法创建交接暂存目录");
        if (!result.setLastModified(System.currentTimeMillis())) throw new IOException("无法更新交接暂存目录");
        return result;
    }

    private static JSONObject bundle(File file) throws Exception {
        try (ZipFile zip = new ZipFile(file)) {
            var first = zip.entries();
            if (!first.hasMoreElements()) throw new IOException("工程交接包为空");
            var header = first.nextElement();
            if (!"handoff.json".equals(header.getName()) || header.getSize() < 1 || header.getSize() > 12 * MIB) throw new IOException("工程交接包格式无效");
            try (InputStream in = zip.getInputStream(header)) {
                JSONObject manifest = new JSONObject(new String(readExact(in, (int) header.getSize()), StandardCharsets.UTF_8));
                equal(manifest, "format", FORMAT);
                id(manifest.getString("projectId"));
                if (!manifest.getString("revision").matches("sha256-[a-f0-9]{64}")) throw new IOException("工程版本无效");
                return manifest;
            }
        }
    }

    private static Cipher cipher(int mode, byte[] key, byte[] header) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, new SecretKeySpec(key, "AES"), new GCMParameterSpec(128, header, 12, 12));
        cipher.updateAAD(header);
        return cipher;
    }
    private static byte[] readExact(InputStream in, int size) throws IOException {
        byte[] bytes = new byte[size];
        new DataInputStream(in).readFully(bytes);
        return bytes;
    }
    private static boolean verified(File file, JSONObject object) throws Exception {
        if (!file.isFile() || file.length() != object.getLong("sizeBytes")) return false;
        return standard(fileDigest(file)).equals(object.getString("sha256"));
    }
    private static String fileHex(File file) throws Exception {
        StringBuilder hex = new StringBuilder(64);
        for (byte value : fileDigest(file)) {
            hex.append(Character.forDigit((value & 255) >>> 4, 16)).append(Character.forDigit(value & 15, 16));
        }
        return hex.toString();
    }
    private static byte[] fileDigest(File file) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(file)) {
            byte[] buffer = new byte[65536];
            for (int read; (read = in.read(buffer)) != -1;) digest.update(buffer, 0, read);
        }
        return digest.digest();
    }
    private static void checkFlow() throws IOException {
        Flow current = flow.get();
        if (current != null && current.cancelled) throw new IOException("项目传输已取消");
    }

    private static void progressBytes(Flow current, long bytes) {
        if (current != null) current.done = Math.max(current.done, bytes);
    }

    private void track(HttpURLConnection request) throws IOException {
        Flow current = flow.get();
        if (current != null) current.request = request;
        checkFlow();
    }

    private void stream(InputStream in, OutputStream out, long size, long offset) throws IOException {
        byte[] buffer = new byte[65536];
        long bytes = 0;
        for (int read; (read = in.read(buffer)) != -1;) {
            checkFlow();
            bytes += read;
            if (bytes > size) throw new IOException("对象大小超出申报");
            out.write(buffer, 0, read);
            Flow current = flow.get();
            progressBytes(current, offset + bytes);
        }
        if (bytes != size) throw new IOException("对象下载或上传中断");
    }
    private static void space(File directory, long bytes) throws IOException {
        if (directory.getUsableSpace() < bytes + 128L * MIB) throw new IOException("本机空间不足，请清理后重试");
    }
    private static void publish(File source, File destination) throws IOException {
        Files.move(source.toPath(), destination.toPath(), StandardCopyOption.ATOMIC_MOVE, StandardCopyOption.REPLACE_EXISTING);
    }
    private JSONObject get(JSONObject state, String route) throws Exception {
        return link.authorized(state, "GET", route, null, null).getJSONObject("data");
    }
    private JSONObject post(JSONObject state, String route, JSONObject body, String key) throws Exception {
        JSONObject result = link.authorized(state, "POST", route, key == null ? UUID.randomUUID().toString() : key, body);
        return result.isNull("data") ? new JSONObject() : result.getJSONObject("data");
    }
    private static JSONObject entity(JSONObject value, String key) {
        JSONObject wrapped = value.optJSONObject(key);
        return wrapped == null ? value : wrapped;
    }
    private static JSONArray list(JSONObject value, String key) throws Exception {
        JSONArray entries = value.optJSONArray(key);
        return entries == null ? value.getJSONArray("items") : entries;
    }
    private static String id(String value) throws IOException { return MobileLink.checkedId(value); }
    private static String itemId(JSONObject value, String kind) throws Exception { return id(value.optString("id", value.optString(kind + "Id"))); }
    private static void equal(JSONObject item, String field, String value) throws Exception {
        if (!value.equals(item.optString(field))) throw new IOException("本机与云端交接清单不一致");
    }
    private static boolean contains(JSONArray array, String value) {
        if (array != null) for (int i = 0; i < array.length(); i++) if (value.equals(array.optString(i))) return true;
        return false;
    }
    private static String standard(byte[] bytes) { return Base64.getEncoder().encodeToString(bytes); }
}
