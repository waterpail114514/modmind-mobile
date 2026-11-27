package dev.modmind.mobile;

import android.content.Context;
import org.json.JSONArray;
import org.json.JSONObject;
import java.io.File;
import java.io.FileInputStream;
import java.io.IOException;
import java.io.InputStream;

final class BundledLicenses {
    private static final int MAX_BYTES = 256 * 1024;
    private static final String NOTICES = "THIRD_PARTY_NOTICES.txt";

    static JSONObject read(Context context, JSONObject request) throws Exception {
        JSONArray files = new JSONArray(BundledRuntime.text(context.getAssets().open("runtime-licenses.json")));
        JSONObject version = new JSONObject(BundledRuntime.text(context.getAssets().open("local-runtime-version.json")));
        if (!request.has("path")) {
            return new JSONObject().put("files", files).put("runtimeSource", version.getString("sourceSha256"))
                .put("notices", NOTICES);
        }
        String path = request.getString("path");
        if (NOTICES.equals(path)) {
            return new JSONObject().put("text", limitedText(context.getAssets().open(NOTICES)));
        }
        for (int index = 0; index < files.length(); index++) {
            JSONObject entry = files.getJSONObject(index);
            if (!path.equals(entry.getString("path"))) continue;
            File root = new File(context.getFilesDir(), "u").getCanonicalFile();
            File installed = new File(root, ".installed-version");
            if (!installed.isFile() || !version.getString("sha256").equals(limitedText(new FileInputStream(installed)))) {
                throw new IOException("本地运行环境准备好后可查看此许可");
            }
            File file = new File(root, path).getCanonicalFile();
            if (!file.toPath().startsWith(root.toPath()) || !file.isFile() || file.length() != entry.getInt("bytes")) {
                throw new IOException("本地运行环境缺少此许可");
            }
            return new JSONObject().put("text", limitedText(new FileInputStream(file)));
        }
        throw new IOException("未收录此许可");
    }

    private static String limitedText(InputStream input) throws IOException {
        try (input; java.io.ByteArrayOutputStream output = new java.io.ByteArrayOutputStream()) {
            byte[] buffer = new byte[8192];
            for (int count; (count = input.read(buffer)) != -1;) {
                if (output.size() + count > MAX_BYTES) throw new IOException("许可内容超过阅读限制");
                output.write(buffer, 0, count);
            }
            return output.toString("UTF-8");
        }
    }
}
