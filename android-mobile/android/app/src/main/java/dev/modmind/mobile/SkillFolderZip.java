package dev.modmind.mobile;

import android.content.ContentResolver;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import java.io.IOException;
import java.io.InputStream;
import java.util.HashSet;
import java.util.Set;
import java.util.zip.ZipEntry;
import java.util.zip.ZipOutputStream;

final class SkillFolderZip {
    static final int MAX_BYTES = 16 * 1024 * 1024;
    private static final String ID = DocumentsContract.Document.COLUMN_DOCUMENT_ID;
    private static final String NAME = DocumentsContract.Document.COLUMN_DISPLAY_NAME;
    private static final String TYPE = DocumentsContract.Document.COLUMN_MIME_TYPE;
    private final ContentResolver resolver;
    private final Uri tree;
    private final Set<String> ids = new HashSet<>();
    private final byte[] buffer = new byte[64 * 1024];
    private int bytes;
    private final boolean project;
    private final boolean audio;

    SkillFolderZip(ContentResolver resolver, Uri tree) {
        this(resolver, tree, false);
    }
    SkillFolderZip(ContentResolver resolver, Uri tree, boolean project) {
        this(resolver, tree, project, false);
    }
    SkillFolderZip(ContentResolver resolver, Uri tree, boolean project, boolean audio) {
        this.resolver = resolver;
        this.tree = tree;
        this.project = project;
        this.audio = audio;
    }

    String name() {
        Uri document = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
        try (Cursor row = resolver.query(document, new String[]{NAME}, null, null, null)) {
            return row != null && row.moveToFirst() && !row.isNull(0) ? row.getString(0) : "Skill 文件夹";
        }
    }

    void write(ZipOutputStream output) throws IOException {
        String root = DocumentsContract.getTreeDocumentId(tree);
        ids.add(root);
        append(root, "", 1, output);
    }

    private void append(String parent, String prefix, int depth, ZipOutputStream output) throws IOException {
        if (depth > (project ? 24 : 8)) throw new IOException("目录层级超过导入容量");
        Uri children = DocumentsContract.buildChildDocumentsUriUsingTree(tree, parent);
        try (Cursor rows = resolver.query(children, new String[]{ID, NAME, TYPE}, null, null, null)) {
            if (rows == null) throw new IOException("无法读取所选目录");
            while (rows.moveToNext()) {
                String id = rows.getString(0), name = rows.getString(1);
                if (!ids.add(id) || ids.size() > (project ? 10001 : 257)) throw new IOException("目录有循环或条目超过导入容量");
                if(project && name != null && ((prefix.isEmpty() && name.matches("(?i)(?:libraries|versions|natives|assets)")) || name.matches("(?i)(?:\\.git|\\.gradle|\\.modmind|node_modules|build|target|out|run|run-server|exports|logs|crash-reports|webcache.*|cache|caches)") || name.matches("(?i)(?:.*(?:account|token|credential|session|authlib).*\\.(?:json|dat|db)|launcher_profiles\\.json|\\.env(?:\\..*)?|.*\\.(?:pem|key|keystore|p12))")))continue;
                boolean directory=DocumentsContract.Document.MIME_TYPE_DIR.equals(rows.getString(2));
                if (audio && name!=null && (name.startsWith(".") || !directory && !name.matches("(?i).+\\.(?:wav|ogg|mp3|flac|m4a)"))) continue;
                if (name == null || name.isEmpty() || (!project && name.startsWith(".")) || name.equals(".") || name.equals("..") || name.contains("/") || name.contains("\\") || name.contains(":"))
                    throw new IOException("Skill 目录包含不支持的名称");
                String relative = prefix + name;
                if (relative.length() > 512) throw new IOException("Skill 资源路径过长");
                if (DocumentsContract.Document.MIME_TYPE_DIR.equals(rows.getString(2))) {
                    append(id, project && prefix.isEmpty() && name.equals(".minecraft") ? "" : relative + "/", depth + 1, output);
                } else {
                    ZipEntry entry = new ZipEntry(relative);
                    entry.setTime(0);
                    output.putNextEntry(entry);
                    Uri file = DocumentsContract.buildDocumentUriUsingTree(tree, id);
                    try (InputStream source = resolver.openInputStream(file)) {
                        if (source == null) throw new IOException("无法读取 Skill 资源");
                        int count, fileBytes=0;
                        while ((count = source.read(buffer)) != -1) {
                            fileBytes+=count;
                            if(audio && fileBytes>3*1024*1024)throw new IOException("单个声音素材上限为 3 MiB");
                            bytes += count;
                            if (bytes > (project ? 128 * 1024 * 1024 : MAX_BYTES)) throw new IOException("目录超过导入容量");
                            output.write(buffer, 0, count);
                        }
                    }
                    output.closeEntry();
                }
            }
        }
    }
}
