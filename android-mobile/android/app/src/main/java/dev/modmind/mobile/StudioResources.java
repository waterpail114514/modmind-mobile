package dev.modmind.mobile;

import android.content.Context;
import android.net.Uri;
import android.webkit.WebResourceResponse;
import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Collections;
import java.util.Locale;

final class StudioResources {
    static final String HOST = "studio.modmind.invalid";
    private final Context context;

    StudioResources(Context context) { this.context = context; }

    static boolean isEntry(Uri uri) {
        return "https".equals(uri.getScheme()) && HOST.equals(uri.getAuthority())
            && ("/blockbench/index.html".equals(uri.getPath()) || "/beepbox/index.html".equals(uri.getPath()));
    }

    static WebResourceResponse missing() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found",
            Collections.emptyMap(), new ByteArrayInputStream(new byte[0]));
    }

    WebResourceResponse open(Uri uri) {
        String name = uri.getPath();
        if (!"https".equals(uri.getScheme()) || !HOST.equals(uri.getAuthority()) || name == null
                || !(name.startsWith("/blockbench/") || name.startsWith("/beepbox/")) || !name.matches("/[a-zA-Z0-9_./-]+")
                || name.contains("..") || name.contains("//")) return missing();
        String ext = name.substring(name.lastIndexOf('.') + 1).toLowerCase(Locale.ROOT);
        String mime;
        switch (ext) {
            case "html": mime = "text/html"; break;
            case "js": mime = "application/javascript"; break;
            case "css": mime = "text/css"; break;
            case "woff2": case "woff": case "ttf": mime = "font/" + ext; break;
            case "svg": mime = "image/svg+xml"; break;
            case "png": case "webp": mime = "image/" + ext; break;
            case "json": case "webmanifest": mime = "application/json"; break;
            default: mime = "application/octet-stream";
        }
        try {
            return new WebResourceResponse(mime, null, 200, "OK", Collections.singletonMap(
                "Content-Security-Policy", "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; " +
                "style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' data: blob:; " +
                "worker-src blob:; child-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'"),
                context.getAssets().open("studios" + name));
        } catch (IOException e) { return missing(); }
    }
}
