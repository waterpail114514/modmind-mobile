package dev.modmind.mobile;

import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.SharedPreferences;
import android.os.PersistableBundle;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.KeyPairGenerator;
import java.security.KeyFactory;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.SecureRandom;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.time.Instant;
import java.util.Arrays;
import java.util.Locale;
import java.util.UUID;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.KeyAgreement;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Owns the site credentials and signing key. The WebView receives only scoped results. */
final class MobileLink {
    private static final String ORIGIN = "https://ether-studio.top";
    private static final String API = ORIGIN + "/api/link/v1";
    private static final String SIGNING_KEY = "modmind.link.device.v1";
    private static final String VAULT_KEY = "modmind.link.vault.v1";
    private static final String ID = "[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}";
    private static final String JOB = "/workbench/jobs/" + ID;
    private static final Object LOCK = new Object();
    private static final int REQUEST_LIMIT = 8192;
    private static final int RESPONSE_LIMIT = 512 * 1024;
    private static final int BASE64 = Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING;
    private static final String LOGIN_REDIRECT = "top.ether-studio.modmind:/link/callback";

    private final SharedPreferences storage;
    private final RemoteJobNotifications remoteNotices;
    private final MobileLinkExchange exchange;
    private final ClipboardManager clipboard;
    MobileLink(Context context, MobileLinkExchange.LocalFiles files) {
        remoteNotices = new RemoteJobNotifications(context);
        storage = context.getSharedPreferences("modmind-link", Context.MODE_PRIVATE);
        exchange = new MobileLinkExchange(this, new File(context.getCacheDir(), "link-objects"), files);
        clipboard = context.getSystemService(ClipboardManager.class);
    }

    JSONObject execute(JSONObject input) throws Exception {
        String operation = input.getString("operation");
        if ("projectTransferProgress".equals(operation)) return success(exchange.progress(input));
        if ("stopProjectTransfer".equals(operation)) return success(exchange.stop(input));
        if (input.has("flowId") && ("uploadBundle".equals(operation) || "downloadBundle".equals(operation))) {
            JSONObject state;
            synchronized (LOCK) { state = load(); }
            try { return success(exchange.execute(state, input)); }
            catch (SiteError error) { return error.response; }
        }
        synchronized (LOCK) {
            JSONObject state = load();
            try {
                switch (input.getString("operation")) {
                    case "status": return success(status(state));
                    case "forget": return success(logout(state));
                    case "login": return success(beginLogin(state, input.optString("name", "ModMind 安卓"), input.optString("username"), input.optBoolean("reauthorize")));
                    case "cancelLogin":
                        state.remove("nativeLogin"); state.remove("loginError"); save(state);
                        return success(status(state));
                    case "discardEnrollment":
                        state.remove("enrollment");
                        save(state);
                        return success(status(state));
                    case "begin": return success(begin(state, input.getString("name").trim()));
                    case "copyEnrollmentCode":
                        JSONObject registration = status(state).optJSONObject("enrollment");
                        if (registration == null) throw new IOException("授权码已失效，请重新连接账号");
                        ClipData clip = ClipData.newPlainText("ModMind 授权码", registration.getString("userCode"));
                        PersistableBundle extras = new PersistableBundle();
                        extras.putBoolean("android.content.extra.IS_SENSITIVE", true);
                        clip.getDescription().setExtras(extras);
                        clipboard.setPrimaryClip(clip);
                        return success(new JSONObject());
                    case "exchange": return success(exchange(state));
                    case "pair": return pair(state, input);
                    case "confirmPair": return confirmPair(state, checkedId(input.getString("id")));
                    case "retryJob": return submit(state, "/workbench/jobs", "job", null);
                    case "retryOrder": return submit(state, "/storage/orders", "order", null);
                    case "offerBundle":
                    case "acceptBundle":
                    case "uploadBundle":
                    case "downloadBundle":
                    case "acceptResult":
                    case "downloadResult":
                    case "saveBundle":
                    case "restoreBundle": return success(exchange.execute(state, input));
                    case "request": return call(state, input);
                    default: throw new IOException("未知的联动操作");
                }
            } catch (SiteError error) {
                if ("DEVICE_REVOKED".equals(error.code)) save(new JSONObject().put("rotateKey", true));
                return error.response;
            }
        }
    }

    private JSONObject status(JSONObject state) throws Exception {
        JSONObject value = new JSONObject();
        JSONObject login = state.optJSONObject("nativeLogin");
        if (login != null && unexpired(login.optString("expiresAt"), 0)) {
            value.put("loginPending", true).put("authorizationUri", login.getString("authorizationUri"));
        }
        if (state.has("loginError")) value.put("loginError", state.getString("loginError"));
        JSONObject session = state.optJSONObject("session");
        if (session != null) {
            value.put("accountId", session.getString("accountId"));
            value.put("deviceId", session.getString("deviceId"));
            value.put("pendingJob", state.has("pendingJob"));
            value.put("pendingOrder", state.has("pendingOrder"));
            value.put("lastJob", state.optString("lastJob"));
            value.put("lastOrder", state.optString("lastOrder"));
        }
        JSONObject registration = state.optJSONObject("enrollment");
        if (registration != null && registration.has("id") && unexpired(registration.optString("expiresAt"), 0)) {
            value.put("enrollment", new JSONObject()
                .put("userCode", registration.getString("userCode"))
                .put("verificationUri", registration.getString("verificationUri"))
                .put("expiresAt", registration.getString("expiresAt"))
                .put("intervalSeconds", registration.optInt("intervalSeconds", 5)));
        }
        return value;
    }

    private static String randomLoginValue() {
        byte[] bytes = new byte[32]; new SecureRandom().nextBytes(bytes);
        return Base64.encodeToString(bytes, BASE64);
    }

    private JSONObject beginLogin(JSONObject state, String name, String username, boolean reauthorize) throws Exception {
        if (state.has("session") && !reauthorize) {
            if (username.isEmpty()) return status(state);
            JSONObject profile = authorized(state, "GET", "/account", null, null).getJSONObject("data");
            if (profile.optJSONObject("account") != null) profile = profile.getJSONObject("account");
            if (username.equals(profile.optString("username"))) return status(state);
            logout(state); state = load();
        }
        JSONObject policy = request("GET", "/policy", null, null, null).getJSONObject("data");
        if (!policy.optBoolean("enabled") || (policy.has("newSessions") && !policy.optBoolean("newSessions")) || policy.optJSONObject("nativeLogin") == null ||
            !policy.getJSONObject("nativeLogin").optBoolean("enabled")) throw new IOException("云服务登录当前暂停，请稍后重试");
        JSONObject login = state.optJSONObject("nativeLogin");
        if (login == null || !username.equals(login.optString("username")) ||
            (login.has("expiresAt") && !unexpired(login.optString("expiresAt"), 0))) {
            if (state.optBoolean("rotateKey")) {
                keyStore().deleteEntry(SIGNING_KEY); state.remove("deviceKey"); state.remove("rotateKey");
            }
            String verifier = randomLoginValue();
            String challenge = Base64.encodeToString(MessageDigest.getInstance("SHA-256").digest(verifier.getBytes(StandardCharsets.US_ASCII)), BASE64);
            login = new JSONObject().put("name", name).put("username", username).put("state", randomLoginValue())
                .put("verifier", verifier).put("challenge", challenge).put("key", newKey());
            state.put("nativeLogin", login); state.remove("loginError"); save(state);
        }
        if (login.has("authorizationUri")) return status(state);
        JSONObject result = request("POST", "/login/requests", null, login.getString("key"), new JSONObject()
            .put("name", name).put("platform", "android").put("publicKey", publicKey(state)).put("redirectUri", LOGIN_REDIRECT)
            .put("state", login.getString("state")).put("codeChallenge", login.getString("challenge"))
            .put("codeChallengeMethod", "S256")).getJSONObject("data");
        URI url = URI.create(result.getString("authorizationUri"));
        if (!"https".equals(url.getScheme()) || !"ether-studio.top".equals(url.getHost()) || url.getRawUserInfo() != null ||
            (url.getPort() != -1 && url.getPort() != 443)) throw new IOException("登录授权地址无效");
        login.put("flowId", checkedId(result.getString("flowId"))).put("authorizationUri", result.getString("authorizationUri"))
            .put("expiresAt", result.getString("expiresAt"));
        save(state); return status(state);
    }

    JSONObject completeLogin(android.net.Uri callback) {
        synchronized (LOCK) {
            try {
                JSONObject state = load();
                JSONObject login = state.optJSONObject("nativeLogin");
                if (login == null) return success(status(state)); // A duplicate callback after success.
                if (!"top.ether-studio.modmind".equals(callback.getScheme()) || callback.getAuthority() != null ||
                    !"/link/callback".equals(callback.getPath()) || callback.getFragment() != null ||
                    callback.getQueryParameters("code").size() != 1 || callback.getQueryParameters("state").size() != 1 ||
                    callback.getQueryParameters("flow").size() != 1 || callback.getQueryParameterNames().size() != 3 ||
                    !login.getString("state").equals(callback.getQueryParameter("state")) ||
                    !login.getString("flowId").equals(callback.getQueryParameter("flow"))) throw new IOException("登录回调与当前请求不匹配");
                String code = callback.getQueryParameter("code");
                if (code == null || !code.matches("[A-Za-z0-9_-]{16,512}") ||
                    (login.has("code") && !code.equals(login.getString("code")))) throw new IOException("登录授权码无效");
                if (!login.has("exchangeKey")) {
                    String key = newKey();
                    login.put("code", code).put("exchangeKey", key).put("signature", sign(state,
                        new JSONArray(Arrays.asList("modmind-link-login-exchange-v1", login.getString("flowId"), sha256(code),
                            LOGIN_REDIRECT, login.getString("challenge"), key)).toString().replace("\\/", "/")));
                    save(state);
                }
                try {
                    JSONObject result = request("POST", "/login/requests/" + login.getString("flowId") + "/exchange", null,
                        login.getString("exchangeKey"), new JSONObject().put("code", code).put("redirectUri", LOGIN_REDIRECT)
                            .put("codeVerifier", login.getString("verifier")).put("signature", login.getString("signature"))).getJSONObject("data");
                    putSession(state, result);
                    if (!login.optString("username").isEmpty() && !login.getString("username").equals(result.optString("username"))) {
                        logout(state); state = load();
                        state.put("loginError", "请使用与模型账号相同的官网账号连接云服务"); save(state);
                        return success(status(state));
                    }
                    state.remove("nativeLogin"); state.remove("loginError"); save(state);
                    return success(status(state));
                } catch (Exception error) {
                    if (error instanceof SiteError && "DEVICE_REVOKED".equals(((SiteError) error).code)) state = new JSONObject().put("rotateKey", true);
                    state.put("loginError", error instanceof SiteError ? "云服务授权尚未完成，请重试连接" : "连接失败，请重试云服务授权");
                    save(state); throw error;
                }
            } catch (Exception error) {
                return new JSONObject();
            }
        }
    }

    private JSONObject logout(JSONObject state) throws Exception {
        if (state.has("session")) {
            String key = newKey(), device = session(state).getString("deviceId");
            try { authorized(state, "POST", "/tokens/logout", key, new JSONObject().put("signature", sign(state,
                new JSONArray(Arrays.asList("modmind-link-logout-v1", device, key)).toString()))); }
            catch (Exception ignored) { /* Local logout must finish while offline. */ }
        }
        JSONObject next = new JSONObject().putOpt("deviceKey", state.optJSONObject("deviceKey"));
        if (state.optBoolean("rotateKey")) next.put("rotateKey", true);
        save(next); return status(next);
    }

    private JSONObject begin(JSONObject state, String name) throws Exception {
        if (state.has("session")) throw new IOException("请先解除当前账号连接");
        if (name.isEmpty() || name.length() > 64) throw new IOException("设备名称须为 1 至 64 个字符");
        if (state.optBoolean("rotateKey")) {
            keyStore().deleteEntry(SIGNING_KEY);
            state.remove("rotateKey");
            save(state);
        }
        JSONObject registration = state.optJSONObject("enrollment");
        if (registration != null && registration.has("id") && unexpired(registration.optString("expiresAt"), 0)) return status(state);
        if (registration == null || registration.has("id") || !name.equals(registration.optString("name"))) {
            registration = new JSONObject().put("name", name).put("createKey", newKey());
            state.put("enrollment", registration);
            save(state);
        }
        JSONObject body = new JSONObject().put("name", name).put("platform", "android").put("publicKey", publicKey(state));
        JSONObject result = request("POST", "/enrollments", null, registration.getString("createKey"), body).getJSONObject("data");
        registration.put("id", checkedId(result.getString("enrollmentId")));
        registration.put("userCode", result.getString("userCode"));
        registration.put("verificationUri", siteUrl(result.getString("verificationUri"), "/auth/link"));
        registration.put("expiresAt", result.getString("expiresAt"));
        registration.put("intervalSeconds", Math.max(5, result.optInt("intervalSeconds", 5)));
        registration.put("exchangeKey", newKey()).put("proof", sign(state, result.getString("signingInput")));
        save(state);
        return status(state);
    }

    private JSONObject exchange(JSONObject state) throws Exception {
        JSONObject registration = state.optJSONObject("enrollment");
        if (registration == null || !registration.has("id")) return status(state);
        if (!unexpired(registration.optString("expiresAt"), 0)) {
            state.remove("enrollment");
            save(state);
            return status(state);
        }
        JSONObject response = request("POST", "/enrollments/" + registration.getString("id") + "/exchange",
            null, registration.getString("exchangeKey"), new JSONObject().put("signature", registration.getString("proof")));
        if (response.optInt("status") == 202) return status(state);
        putSession(state, response.getJSONObject("data"));
        return status(state);
    }

    private void validateOrderBasePeriod(JSONObject state, JSONObject proposed) throws Exception {
        JSONObject data = authorized(state, "GET", "/storage/spaces", null, null).getJSONObject("data");
        JSONArray spaces = data.optJSONArray("items");
        if (spaces == null) spaces = data.optJSONArray("spaces");
        if (spaces == null) throw new IOException("暂时无法核对云空间状态，请重试");
        String kind = proposed.optString("kind");
        long now = System.currentTimeMillis();
        for (int index = 0; index < spaces.length(); index++) {
            JSONObject space = spaces.optJSONObject(index);
            if (space == null || !kind.equals(space.optString("kind"))) continue;
            if (!isPastSpaceDeadline(space.optString("retrieveUntil"), now) &&
                    !(proposed.optInt("storageSteps") > 0 && isPastSpaceDeadline(space.optString("expiresAt"), now))) return;
            break;
        }
        throw new IOException("请至少选择 1 份基础期");
    }

    private static boolean isPastSpaceDeadline(String value, long now) {
        try { return java.time.Instant.parse(value).toEpochMilli() <= now; }
        catch (java.time.format.DateTimeParseException error) { return false; }
    }

    private JSONObject call(JSONObject state, JSONObject input) throws Exception {
        String path = input.getString("path"), method = input.optString("method", "GET");
        URI uri = URI.create(path);
        String endpoint = uri.getRawPath();
        if (path.length() > 2048 || uri.isAbsolute() || uri.getRawAuthority() != null || uri.getRawFragment() != null ||
            endpoint == null || !allowed(method, endpoint)) throw new IOException("此联动接口未开放");
        JSONObject body = input.optJSONObject("body");
        if ("POST".equals(method) && "/workbench/jobs".equals(endpoint)) {
            if (body != null && body.optString("operation").matches("list_projects|list_conversations|get_history")) {
                String key = checkedKey(input.getString("key"));
                body.put("requestId", key);
                return authorized(state, method, path, key, body);
            }
            JSONObject result = submit(state, endpoint, "job", body);
            if (body != null && body.optString("operation").matches("continue_conversation|edit|build|test")) {
                // Register before returning to the WebView, which can already be paused.
                try {
                    JSONObject job = result.getJSONObject("data");
                    if (job.optJSONObject("job") != null) job = job.getJSONObject("job");
                    String id = job.optString("id", job.optString("jobId"));
                    String surface = "inspiration".equals(input.optString("surface")) ? "inspiration" : "workspace";
                    String chat = body.optString("conversationId");
                    if (chat.isEmpty() && "edit".equals(body.optString("operation")))
                        chat = ("inspiration".equals(surface) ? "idea-link-" : "ws-link-") + id;
                    remoteNotices.watch(new JSONObject().put("jobId",id).put("owner",status(state).getString("deviceId"))
                        .put("deviceId",body.getString("targetDeviceId")).put("projectId",body.getString("projectId"))
                        .put("conversationId",chat).put("surface",surface));
                } catch (Exception ignored) { /* A notification failure does not undo an accepted task. */ }
            }
            return result;
        }
        if ("POST".equals(method) && "/storage/orders".equals(endpoint)) return submit(state, endpoint, "order", body);
        String idempotency = "GET".equals(method) ? null : input.getString("key");
        if ("/policy".equals(endpoint)) return request(method, path, null, idempotency, body);
        return authorized(state, method, path, idempotency, body);
    }

    private JSONObject submit(JSONObject state, String path, String kind, JSONObject proposed) throws Exception {
        session(state);
        boolean job = "job".equals(kind);
        String pendingKey = job ? "pendingJob" : "pendingOrder";
        JSONObject pending = state.optJSONObject(pendingKey);
        if (!job && pending != null && pending.getJSONObject("body").optDouble("downloadSteps") > 10) {
            state.remove(pendingKey);
            save(state);
            pending = null;
            if (proposed == null) throw new IOException("上次选择的下载额度超过 10 份，请重新选择。已生成的报价可在购买记录中查看。");
        }
        if (!job && proposed != null) {
            Object steps = proposed.opt("downloadSteps");
            if (!(steps instanceof Number)) throw new IOException("下载额度须为 0 至 10 的整数");
            double count = ((Number) steps).doubleValue();
            if (count != Math.rint(count) || count < 0 || count > 10) throw new IOException("下载额度须为 0 至 10 的整数");
        }
        if (pending != null && proposed != null) {
            if (job) proposed.put("requestId", pending.getString("key"));
            if (!pending.getJSONObject("body").toString().equals(proposed.toString()))
                throw new IOException("请先找回上一次" + (job ? "任务" : "报价") + "的结果");
        }
        if (pending == null) {
            if (proposed == null) throw new IOException("没有待恢复的请求");
            if (!job && proposed.optDouble("basePeriods") == 0) {
                validateOrderBasePeriod(state, proposed);
            }
            String key = newKey();
            if (job) proposed.put("requestId", key);
            if (proposed.toString().getBytes(StandardCharsets.UTF_8).length > REQUEST_LIMIT) throw new IOException("联动请求超过 8 KiB");
            pending = new JSONObject().put("key", key).put("body", proposed);
            state.put(pendingKey, pending);
            save(state);
        }
        try {
            JSONObject result = authorized(state, "POST", path, pending.getString("key"), pending.getJSONObject("body"));
            JSONObject payload = result.getJSONObject("data"), item = payload.optJSONObject(kind);
            if (item == null) item = payload;
            String id = checkedId(item.optString("id", item.optString(kind + "Id")));
            if (!job) item.put("confirmPath", siteUrl(item.getString("confirmPath"), "/auth/storage"));
            state.remove(pendingKey);
            state.put(job ? "lastJob" : "lastOrder", id);
            save(state);
            return result;
        } catch (SiteError error) {
            JSONObject reason = error.response.optJSONObject("error");
            if (reason != null && !reason.optBoolean("retryable") && !"TOKEN_INVALID".equals(error.code)) {
                state.remove(pendingKey);
                save(state);
            }
            throw error;
        }
    }

    private static boolean allowed(String method, String endpoint) {
        switch (method) {
            case "GET":
                return endpoint.matches("/(?:policy|account|devices|pairings|sessions|entitlements|transfers(?:/usage)?|storage/(?:prices|spaces|orders|versions)|workbench/(?:jobs|computers))") ||
                    endpoint.matches("/(?:pairings|sessions|transfers|storage/orders|storage/versions|workbench/executors)/" + ID) ||
                    endpoint.matches(JOB + "(?:/events)?");
            case "POST":
                return endpoint.matches("/(?:sessions|transfers|storage/orders|storage/versions|workbench/jobs)") ||
                    endpoint.matches("/sessions/" + ID + "/(?:accept|cancel)") ||
                    endpoint.matches(JOB + "/(?:approval|cancel)") ||
                    endpoint.matches("/transfers/" + ID + "/(?:receipts|cancel)");
            case "DELETE":
                return endpoint.matches("/(?:pairings|storage/versions)/" + ID);
            default: return false;
        }
    }

    private JSONObject pair(JSONObject state, JSONObject input) throws Exception {
        String target = checkedId(input.getString("id")), purpose = input.getString("purpose"), key = checkedKey(input.getString("key"));
        if (!"workbench".equals(purpose) && !"handoff".equals(purpose)) throw new IOException("配对用途无效");
        JSONObject devices = authorized(state, "GET", "/devices", null, null).getJSONObject("data");
        JSONArray items = devices.optJSONArray("devices");
        if (items == null) items = devices.optJSONArray("items");
        if (items == null) throw new IOException("设备列表格式无法识别");
        String source = session(state).getString("deviceId");
        if (source.equals(target)) throw new IOException("请选择其他设备");
        String targetKey = null;
        for (int i = 0; i < items.length(); i++) {
            JSONObject device = items.getJSONObject(i);
            if (target.equals(device.optString("deviceId", device.optString("id"))) &&
                !device.optBoolean("revoked") && device.isNull("revokedAt")) targetKey = device.getString("publicKey");
        }
        if (targetKey == null || !targetKey.matches("[A-Za-z0-9_-]{80,200}")) throw new IOException("找不到可配对设备的公钥");
        JSONObject policy = request("GET", "/policy", null, null, null).getJSONObject("data");
        boolean automatic = "workbench".equals(purpose) && policy.optJSONObject("nativeLogin") != null && policy.getJSONObject("nativeLogin").optBoolean("enabled");
        JSONArray challenge = new JSONArray(Arrays.asList(automatic ? "modmind-link-auto-pair-v1" : "modmind-link-pair-create-v1", source, target,
            sha256(publicKey(state)), sha256(targetKey), purpose, key));
        JSONObject body = new JSONObject().put("sourceDeviceId", source).put("targetDeviceId", target)
            .put("purpose", purpose).put("signature", proof(state, key, challenge.toString()));
        if (automatic) body.remove("sourceDeviceId");
        if (automatic) body.remove("purpose");
        return authorized(state, "POST", automatic ? "/pairings/auto" : "/pairings", key, body);
    }

    private JSONObject confirmPair(JSONObject state, String id) throws Exception {
        String endpoint = "/pairings/" + id;
        JSONObject reply = authorized(state, "GET", endpoint, null, null).getJSONObject("data");
        JSONObject invitation = reply.optJSONObject("pairing");
        if (invitation == null) invitation = reply;
        if (!session(state).getString("deviceId").equals(invitation.optString("targetDeviceId"))) throw new IOException("当前设备无法确认此配对");
        String pairingState = invitation.optString("state", invitation.optString("status"));
        if ("confirmed".equals(pairingState)) return success(reply);
        if (!pairingState.matches("pending|requested|offered") || invitation.isNull("signingInput")) throw new IOException("设备连接请求已失效");
        String key = "pair-confirm-" + id;
        return authorized(state, "POST", endpoint + "/confirm", key,
            new JSONObject().put("signature", proof(state, key, invitation.getString("signingInput"))));
    }

    private String proof(JSONObject state, String key, String input) throws Exception {
        JSONObject previous = state.optJSONObject("pairProof");
        String digest = sha256(input);
        if (previous != null && key.equals(previous.optString("key"))) {
            if (!digest.equals(previous.optString("digest"))) throw new IOException("配对内容已变化，请重新发起");
            return previous.getString("signature");
        }
        String signature = sign(state, input);
        state.put("pairProof", new JSONObject().put("key", key).put("digest", digest).put("signature", signature));
        save(state);
        return signature;
    }

    JSONObject authorized(JSONObject state, String method, String path, String key, JSONObject body) throws Exception {
        if (!Thread.holdsLock(LOCK)) {
            synchronized (LOCK) {
                JSONObject current = load();
                if (!session(state).getString("deviceId").equals(session(current).getString("deviceId")))
                    throw new IOException("设备账号已切换");
                return authorized(current, method, path, key, body);
            }
        }
        if (!unexpired(session(state).optString("accessExpiresAt"), 15000) || state.has("refresh")) refresh(state);
        try {
            return request(method, path, session(state).getString("accessToken"), key, body);
        } catch (SiteError error) {
            if (!"TOKEN_INVALID".equals(error.code)) throw error;
            refresh(state);
            return request(method, path, session(state).getString("accessToken"), key, body);
        }
    }

    JSONObject session(JSONObject state) throws IOException {
        JSONObject session = state.optJSONObject("session");
        if (session == null) throw new IOException("请先授权连接此设备");
        return session;
    }

    private void refresh(JSONObject state) throws Exception {
        JSONObject session = session(state);
        if (!unexpired(session.optString("refreshExpiresAt"), 0)) {
            save(new JSONObject().putOpt("deviceKey", state.optJSONObject("deviceKey")));
            throw new IOException("设备授权已到期，请重新连接");
        }
        String token = session.getString("refreshToken");
        JSONObject pending = state.optJSONObject("refresh");
        if (pending == null) {
            String key = newKey();
            JSONArray challenge = new JSONArray(Arrays.asList("modmind-link-refresh-v1", session.getString("deviceId"), sha256(token), key));
            pending = new JSONObject().put("key", key).put("signature", sign(state, challenge.toString()));
            state.put("refresh", pending);
            save(state);
        }
        try {
            JSONObject result = request("POST", "/tokens/refresh", token, pending.getString("key"),
                new JSONObject().put("signature", pending.getString("signature"))).getJSONObject("data");
            if (!result.has("accountId")) result.put("accountId", session.getString("accountId"));
            if (!result.has("deviceId")) result.put("deviceId", session.getString("deviceId"));
            if (!session.getString("accountId").equals(result.getString("accountId")) ||
                !session.getString("deviceId").equals(result.getString("deviceId"))) throw new IOException("刷新授权的设备标识不一致");
            putSession(state, result);
        } catch (SiteError error) {
            if ("TOKEN_INVALID".equals(error.code)) save(new JSONObject().putOpt("deviceKey", state.optJSONObject("deviceKey")));
            throw error;
        }
    }

    private void putSession(JSONObject state, JSONObject source) throws Exception {
        JSONObject session = new JSONObject();
        for (String key : new String[]{"accountId", "deviceId", "accessToken", "refreshToken", "accessExpiresAt", "refreshExpiresAt"}) {
            session.put(key, source.getString(key));
        }
        checkedId(session.getString("deviceId"));
        state.remove("enrollment");
        state.remove("refresh");
        state.put("session", session);
        save(state);
    }

    private static JSONObject request(String method, String path, String token, String key, JSONObject body) throws Exception {
        HttpURLConnection connection = (HttpURLConnection) new URL(API + path).openConnection();
        connection.setInstanceFollowRedirects(false);
        connection.setConnectTimeout(6000);
        connection.setReadTimeout(12000);
        connection.setRequestMethod(method);
        connection.setRequestProperty("Accept", "application/json");
        if ("GET".equals(method) && "/storage/prices".equals(path)) {
            connection.setUseCaches(false);
            connection.setRequestProperty("Cache-Control", "no-cache");
        }
        if (token != null) connection.setRequestProperty("Authorization", "Bearer " + token);
        if (key != null) connection.setRequestProperty("Idempotency-Key", checkedKey(key));
        try {
            if (body != null) {
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                if (bytes.length > REQUEST_LIMIT) throw new IOException("联动请求超过 8 KiB");
                connection.setDoOutput(true);
                connection.setFixedLengthStreamingMode(bytes.length);
                connection.setRequestProperty("Content-Type", "application/json");
                try (OutputStream output = connection.getOutputStream()) { output.write(bytes); }
            }
            int status = connection.getResponseCode();
            boolean ok = status >= 200 && status < 300;
            InputStream stream = ok ? connection.getInputStream() : connection.getErrorStream();
            JSONObject reply = new JSONObject();
            if (stream != null) {
                try (InputStream input = stream; ByteArrayOutputStream output = new ByteArrayOutputStream()) {
                    byte[] buffer = new byte[8192];
                    int read;
                    while ((read = input.read(buffer)) != -1) {
                        if (output.size() + read > RESPONSE_LIMIT) throw new IOException("联动响应过大，请缩小查询范围");
                        output.write(buffer, 0, read);
                    }
                    try { reply = new JSONObject(output.toString("UTF-8")); }
                    catch (org.json.JSONException ignored) { /* Proxy failures can be HTML. */ }
                }
            }
            reply.put("status", status);
            String retry = connection.getHeaderField("Retry-After");
            if (retry != null && retry.matches("[0-9]{1,6}")) reply.put("retryAfter", Integer.parseInt(retry));
            if (!ok || !reply.optBoolean("success") && status != 202) {
                if (!reply.has("error")) reply.put("error", new JSONObject().put("code", "HTTP_" + status)
                    .put("message", "联动服务暂未返回有效结果（" + status + "）").put("retryable", status == 429 || status >= 500));
                reply.put("success", false);
                throw new SiteError(reply);
            }
            return reply;
        } catch (java.net.UnknownHostException offline) {
            throw new IOException("暂时无法连接联动服务，请检查网络后重试", offline);
        } catch (java.net.SocketTimeoutException timeout) {
            throw new IOException("联动请求超时，请稍后重试", timeout);
        } finally { connection.disconnect(); }
    }

    static String checkedId(String value) throws IOException {
        if (!value.matches(ID) || ".".equals(value) || "..".equals(value)) throw new IOException("联动标识无效");
        return value;
    }
    private static String checkedKey(String value) throws IOException {
        if (!value.matches("[A-Za-z0-9_-]{16,128}")) throw new IOException("联动请求标识无效");
        return value;
    }
    private static String newKey() { return UUID.randomUUID().toString(); }
    static boolean unexpired(String value, long grace) {
        try { return Instant.parse(value).toEpochMilli() > System.currentTimeMillis() + grace; }
        catch (RuntimeException invalid) { return false; }
    }
    private static String siteUrl(String value, String expected) throws IOException {
        URI uri = URI.create(ORIGIN).resolve(value).normalize();
        if (!"https".equals(uri.getScheme()) || !"ether-studio.top".equals(uri.getHost()) || uri.getRawUserInfo() != null ||
            uri.getPort() != -1 && uri.getPort() != 443 ||
            !(expected.equals(uri.getPath()) || uri.getPath().startsWith(expected + "/"))) throw new IOException("官网确认地址无效");
        return uri.toASCIIString();
    }
    private static JSONObject success(JSONObject value) throws Exception {
        return new JSONObject().put("success", true).put("data", value);
    }
    static String sha256(String value) throws Exception {
        StringBuilder hex = new StringBuilder(64);
        for (byte b : MessageDigest.getInstance("SHA-256").digest(value.getBytes(StandardCharsets.UTF_8))) {
            hex.append(String.format(Locale.ROOT, "%02x", b & 255));
        }
        return hex.toString();
    }
    private static KeyStore keyStore() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        return store;
    }
    private String publicKey(JSONObject state) throws Exception {
        JSONObject key = state.optJSONObject("deviceKey");
        if (key != null) return key.getString("public");
        KeyStore store = keyStore();
        if (state.has("session") && store.containsAlias(SIGNING_KEY))
            return Base64.encodeToString(store.getCertificate(SIGNING_KEY).getPublicKey().getEncoded(), BASE64);
        // Android 10 and 11 cannot perform ECDH using an AndroidKeyStore key. Seal
        // the common P-256 identity with the AndroidKeyStore AES key on every OS.
        KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
        generator.initialize(new ECGenParameterSpec("secp256r1"));
        java.security.KeyPair pair = generator.generateKeyPair();
        key = new JSONObject().put("public", Base64.encodeToString(pair.getPublic().getEncoded(), BASE64))
            .put("private", Base64.encodeToString(pair.getPrivate().getEncoded(), BASE64));
        state.put("deviceKey", key);
        save(state);
        return key.getString("public");
    }
    private static PrivateKey privateKey(JSONObject state) throws Exception {
        JSONObject key = state.optJSONObject("deviceKey");
        if (key == null) return (PrivateKey) keyStore().getKey(SIGNING_KEY, null);
        byte[] encoded = Base64.decode(key.getString("private"), BASE64);
        try { return KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(encoded)); }
        finally { Arrays.fill(encoded, (byte) 0); }
    }
    private static String sign(JSONObject state, String value) throws Exception {
        byte[] data = value.getBytes(StandardCharsets.UTF_8);
        if (data.length == 0 || data.length > REQUEST_LIMIT) throw new IOException("设备签名挑战无效");
        Signature signature = Signature.getInstance("SHA256withECDSA");
        signature.initSign(privateKey(state));
        signature.update(data);
        return Base64.encodeToString(signature.sign(), BASE64);
    }
    static byte[] agreement(JSONObject state, String peerKey) throws Exception {
        if (!state.has("deviceKey")) throw new IOException("请重新登记这台手机，以启用加密工程交接");
        if (!peerKey.matches("[A-Za-z0-9_-]{80,200}")) throw new IOException("配对设备的加密公钥无效");
        KeyAgreement ecdh = KeyAgreement.getInstance("ECDH");
        ecdh.init(privateKey(state));
        ecdh.doPhase(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(Base64.decode(peerKey, BASE64))), true);
        return ecdh.generateSecret();
    }
    private static SecretKey vaultKey() throws Exception {
        KeyStore store = keyStore();
        if (!store.containsAlias(VAULT_KEY)) {
            KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
            generator.init(new KeyGenParameterSpec.Builder(VAULT_KEY, KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setKeySize(256).setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build());
            return generator.generateKey();
        }
        return (SecretKey) store.getKey(VAULT_KEY, null);
    }
    private JSONObject load() throws Exception {
        String sealed = storage.getString("state", null);
        if (sealed == null) return new JSONObject();
        try {
            byte[] value = Base64.decode(sealed, BASE64);
            if (value.length < 28) throw new IllegalArgumentException("invalid sealed device state");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, vaultKey(), new GCMParameterSpec(128, value, 0, 12));
            return new JSONObject(new String(cipher.doFinal(value, 12, value.length - 12), StandardCharsets.UTF_8));
        } catch (java.security.GeneralSecurityException | IllegalArgumentException | org.json.JSONException error) {
            if (!storage.edit().remove("state").commit()) throw new IOException("无法重置本机联动授权");
            return new JSONObject();
        }
    }
    private void save(JSONObject value) throws Exception {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(Cipher.ENCRYPT_MODE, vaultKey());
        byte[] iv = cipher.getIV(), sealed = cipher.doFinal(value.toString().getBytes(StandardCharsets.UTF_8));
        if (iv.length != 12) throw new IOException("设备授权加密失败");
        byte[] stored = Arrays.copyOf(iv, iv.length + sealed.length);
        System.arraycopy(sealed, 0, stored, iv.length, sealed.length);
        if (!storage.edit().putString("state", Base64.encodeToString(stored, BASE64)).commit()) throw new IOException("无法保存设备授权");
    }
    static final class SiteError extends IOException {
        final JSONObject response;
        final String code;
        SiteError(JSONObject response) {
            this.response = response;
            this.code = response.optJSONObject("error") == null ? "" : response.optJSONObject("error").optString("code");
        }
    }
}
