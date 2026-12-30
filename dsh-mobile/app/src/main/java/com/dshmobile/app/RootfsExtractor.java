package com.dshmobile.app;

import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorInputStream;
import org.apache.commons.compress.compressors.xz.XZCompressorInputStream;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.nio.file.StandardCopyOption;
import java.nio.file.attribute.PosixFilePermission;
import java.util.EnumSet;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

/** rootfs 解压器：支持普通 tar/tar.gz/tar.xz 与 OCI image tar.xz（纯静态方法，便于离线测试）。 */
public final class RootfsExtractor {

    public interface ProgressListener {
        void onEntry(String name) throws IOException;
    }

    private RootfsExtractor() {
    }

    public static void extract(File archive, File rootfsDir) throws IOException {
        extract(archive, rootfsDir, 0, null);
    }

    public static void extract(File archive, File rootfsDir, int stripComps) throws IOException {
        extract(archive, rootfsDir, stripComps, null);
    }

    public static void extract(File archive, File rootfsDir, int stripComps, ProgressListener listener)
            throws IOException {
        if (!archive.isFile()) throw new IOException("rootfs 压缩包不存在: " + archive);
        if (isOciArchive(archive)) {
            extractOci(archive, rootfsDir, listener);
        } else {
            mkdirs(rootfsDir);
            Map<String, Integer> dirModes = new java.util.LinkedHashMap<>();
            try (InputStream in = openCompressed(archive)) {
                writeTarEntries(in, rootfsDir, stripComps, listener, dirModes);
            }
            applyDeferredDirModes(rootfsDir, dirModes);
        }
    }

    private static boolean isOciArchive(File archive) throws IOException {
        try (InputStream in = openCompressed(archive);
             TarArchiveInputStream tar = new TarArchiveInputStream(in)) {
            TarArchiveEntry e;
            int seen = 0;
            while ((e = tar.getNextEntry()) != null && seen++ < 64) {
                String clean = cleanName(e.getName());
                if (clean.equals("index.json") || clean.equals("oci-layout")
                        || clean.equals("blobs") || clean.startsWith("blobs/")) return true;
            }
        }
        return false;
    }

    private static void extractOci(File archive, File rootfsDir, ProgressListener listener)
            throws IOException {
        File parent = rootfsDir.getAbsoluteFile().getParentFile();
        File outerTmp = new File(parent, rootfsDir.getName() + ".oci-tmp-"
                + UUID.randomUUID().toString().substring(0, 8));
        mkdirs(outerTmp);
        Map<String, Integer> dirModes = new java.util.LinkedHashMap<>();
        try {
            mkdirs(outerTmp);
            Map<String, Integer> outerDirModes = new java.util.LinkedHashMap<>();
            try (InputStream in = openCompressed(archive)) {
                writeTarEntries(in, outerTmp, 0, null, outerDirModes);
            }
            applyDeferredDirModes(outerTmp, outerDirModes);
            File indexFile = new File(outerTmp, "index.json");
            if (!indexFile.isFile()) throw new IOException("OCI 压缩包缺少 index.json");
            Map<String, Object> index = MiniJson.asObject(MiniJson.parse(readText(indexFile)));
            List<Object> manifests = index == null ? null : MiniJson.asArray(index.get("manifests"));
            if (manifests == null || manifests.isEmpty()) {
                throw new IOException("OCI index.json 的 manifests 为空");
            }
            Map<String, Object> firstManifest = MiniJson.asObject(manifests.get(0));
            String manifestDigest = firstManifest == null ? null : MiniJson.string(firstManifest, "digest");
            File manifestBlob = blobFile(outerTmp, manifestDigest);
            Map<String, Object> manifest = MiniJson.asObject(MiniJson.parse(readText(manifestBlob)));
            List<Object> layers = manifest == null ? null : MiniJson.asArray(manifest.get("layers"));
            if (layers == null || layers.isEmpty()) {
                throw new IOException("OCI manifest 的 layers 为空");
            }

            mkdirs(rootfsDir);
            for (Object layerObj : layers) {
                Map<String, Object> layer = MiniJson.asObject(layerObj);
                String digest = layer == null ? null : MiniJson.string(layer, "digest");
                String mediaType = layer == null ? null : MiniJson.string(layer, "mediaType");
                File blob = blobFile(outerTmp, digest);
                boolean gzip = mediaType != null && mediaType.contains("gzip");
                try (InputStream raw = new BufferedInputStream(new FileInputStream(blob))) {
                    InputStream compressed = gzip ? new GzipCompressorInputStream(raw) : raw;
                    try (InputStream layerIn = autoWrapCompressed(compressed, gzip)) {
                        writeTarEntries(layerIn, rootfsDir, 0, listener, dirModes);
                    }
                }
            }
        } finally {
            deleteRecursively(outerTmp);
        }
        applyDeferredDirModes(rootfsDir, dirModes);
        File binSh = new File(rootfsDir, "bin/sh");
        if (!binSh.exists() && !Files.isSymbolicLink(binSh.toPath())) {
            throw new IOException("OCI rootfs 解压后缺少 bin/sh");
        }
    }

    /** 给 Gzip 层自动补 xz/gzip 识别，但 raw 已包 Gzip 时直接用 raw 避免重复解压。 */
    private static InputStream autoWrapCompressed(InputStream in, boolean alreadyGzip) throws IOException {
        if (alreadyGzip) return in;
        BufferedInputStream bin = in instanceof BufferedInputStream ? (BufferedInputStream) in : new BufferedInputStream(in);
        bin.mark(8);
        int b0 = bin.read();
        int b1 = bin.read();
        bin.reset();
        if (b0 == 0x1f && b1 == 0x8b) return new GzipCompressorInputStream(bin);
        return bin;
    }

    private static File blobFile(File outerDir, String digest) throws IOException {
        if (digest == null || !digest.contains(":")) throw new IOException("非法 OCI digest: " + digest);
        int colon = digest.indexOf(':');
        String algo = digest.substring(0, colon);
        String hex = digest.substring(colon + 1);
        if (!algo.matches("[a-z0-9]+") || !hex.matches("[0-9a-fA-F]+")) {
            throw new IOException("非法 OCI digest 字符: " + digest);
        }
        File file = new File(outerDir, "blobs/" + algo + "/" + hex);
        String rootPath = outerDir.getCanonicalPath() + File.separator;
        if (!file.getCanonicalPath().startsWith(rootPath) || !file.isFile()) {
            throw new IOException("找不到 OCI blob: " + digest);
        }
        return file;
    }

    private static InputStream openCompressed(File archive) throws IOException {
        BufferedInputStream fis = new BufferedInputStream(new FileInputStream(archive));
        fis.mark(8);
        int b0 = fis.read();
        int b1 = fis.read();
        int b2 = fis.read();
        int b3 = fis.read();
        int b4 = fis.read();
        int b5 = fis.read();
        fis.reset();
        if (b0 == 0x1f && b1 == 0x8b) return new GzipCompressorInputStream(fis);
        if (b0 == 0xfd && b1 == 0x37 && b2 == 0x7a && b3 == 0x58 && b4 == 0x5a && b5 == 0x00) {
            return new XZCompressorInputStream(fis);
        }
        return fis;
    }

    /** 目录权限延后到全部层解完再写，避免前一层把目录设为 0555 后下一层/后续文件无法写入（proot -0 不绕过内核 DAC）。 */
    private static void applyDeferredDirModes(File root, Map<String, Integer> dirModes) {
        List<String> rels = new java.util.ArrayList<>(dirModes.keySet());
        rels.sort((a, b) -> Integer.compare(b.length(), a.length()));
        for (String rel : rels) {
            File dir = new File(root, rel.replace('/', File.separatorChar));
            if (dir.isDirectory()) applyMode(dir, dirModes.get(rel));
        }
    }

    private static void writeTarEntries(InputStream tarSource, File dest, int stripComps,
                                        ProgressListener listener, Map<String, Integer> dirModes) throws IOException {
        String canonicalRoot = dest.getCanonicalPath();
        try (TarArchiveInputStream tar = new TarArchiveInputStream(tarSource)) {
            TarArchiveEntry e;
            while ((e = tar.getNextEntry()) != null) {
                if (listener != null) listener.onEntry(e.getName());
                String cleaned = cleanName(e.getName());
                if (cleaned.isEmpty()) continue;
                String[] parts = cleaned.split("/");
                List<String> kept = new java.util.ArrayList<>();
                boolean traversal = false;
                for (String part : parts) {
                    if (part.isEmpty() || part.equals(".")) continue;
                    if (part.equals("..")) {
                        traversal = true;
                        break;
                    }
                    kept.add(part);
                }
                if (traversal || kept.size() <= stripComps) continue;
                String rel = joinPath(kept, stripComps);

                File out = new File(dest, rel.replace('/', File.separatorChar));
                String parentCanonical = out.getParentFile().getCanonicalPath();
                if (!parentCanonical.equals(canonicalRoot) && !parentCanonical.startsWith(canonicalRoot + File.separator)) {
                    continue;
                }

                String baseName = out.getName();
                if (baseName.startsWith(".wh.")) {
                    File target = new File(out.getParentFile(), baseName.substring(4));
                    deleteRecursively(target);
                    continue;
                }

                if (e.isDirectory()) {
                    if (out.exists() && !out.isDirectory()) deleteQuietly(out);
                    mkdirs(out);
                    if (dirModes != null) dirModes.put(rel, e.getMode()); else applyMode(out, e.getMode());
                } else if (e.isSymbolicLink()) {
                    mkdirs(out.getParentFile());
                    deleteQuietly(out);
                    try {
                        Files.createSymbolicLink(out.toPath(), Paths.get(e.getLinkName()));
                    } catch (Exception ignored) {
                        // 部分文件系统不支持符号链接；proot --link2symlink 可兜底
                    }
                } else if (e.isLink()) {
                    mkdirs(out.getParentFile());
                    File linkSource = resolveLinkSource(dest, e.getLinkName(), stripComps);
                    try {
                        Files.createLink(out.toPath(), linkSource.toPath());
                    } catch (Exception linkError) {
                        try {
                            if (linkSource.isFile()) {
                                Files.copy(linkSource.toPath(), out.toPath(), StandardCopyOption.REPLACE_EXISTING);
                            }
                        } catch (Exception ignored) {
                        }
                    }
                    applyMode(out, e.getMode());
                } else if (e.isFile()) {
                    mkdirs(out.getParentFile());
                    if (out.exists() || Files.isSymbolicLink(out.toPath())) deleteQuietly(out);
                    try (OutputStream fos = new FileOutputStream(out)) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = tar.read(buf)) != -1) fos.write(buf, 0, n);
                    }
                    applyMode(out, e.getMode());
                }
            }
        }
    }

    private static File resolveLinkSource(File dest, String linkName, int stripComps) {
        String clean = cleanName(linkName);
        String[] parts = clean.split("/");
        java.util.List<String> kept = new java.util.ArrayList<>();
        for (String p : parts) if (!p.isEmpty() && !p.equals(".") && !p.equals("..")) kept.add(p);
        int skip = Math.min(stripComps, kept.size());
        String rel = joinPath(kept, skip);
        File candidate = new File(dest, rel.replace('/', File.separatorChar));
        if (candidate.exists()) return candidate;
        return new File(dest, clean.replace('/', File.separatorChar));
    }

    private static void applyMode(File out, int mode) {
        try {
            Set<PosixFilePermission> perms = EnumSet.noneOf(PosixFilePermission.class);
            if ((mode & 0400) != 0) perms.add(PosixFilePermission.OWNER_READ);
            if ((mode & 0200) != 0) perms.add(PosixFilePermission.OWNER_WRITE);
            if ((mode & 0100) != 0) perms.add(PosixFilePermission.OWNER_EXECUTE);
            if ((mode & 0040) != 0) perms.add(PosixFilePermission.GROUP_READ);
            if ((mode & 0020) != 0) perms.add(PosixFilePermission.GROUP_WRITE);
            if ((mode & 0010) != 0) perms.add(PosixFilePermission.GROUP_EXECUTE);
            if ((mode & 0004) != 0) perms.add(PosixFilePermission.OTHERS_READ);
            if ((mode & 0002) != 0) perms.add(PosixFilePermission.OTHERS_WRITE);
            if ((mode & 0001) != 0) perms.add(PosixFilePermission.OTHERS_EXECUTE);
            if (!perms.isEmpty()) Files.setPosixFilePermissions(out.toPath(), perms);
        } catch (Exception ignored) {
            if ((mode & 0111) != 0) out.setExecutable(true, false);
        }
    }

    private static String cleanName(String name) {
        String s = name.replace('\\', '/');
        while (s.startsWith("./")) s = s.substring(2);
        while (s.startsWith("/")) s = s.substring(1);
        return s;
    }

    private static String joinPath(List<String> parts, int from) {
        StringBuilder sb = new StringBuilder();
        for (int i = from; i < parts.size(); i++) {
            if (sb.length() > 0) sb.append('/');
            sb.append(parts.get(i));
        }
        return sb.toString();
    }

    private static String readText(File file) throws IOException {
        return new String(Files.readAllBytes(file.toPath()), StandardCharsets.UTF_8);
    }

    private static void mkdirs(File dir) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new IOException("无法创建目录: " + dir);
        }
    }

    private static void deleteQuietly(File f) {
        if (f.isDirectory() && !Files.isSymbolicLink(f.toPath())) {
            deleteRecursively(f);
        } else {
            try {
                Files.deleteIfExists(f.toPath());
            } catch (Exception ignored) {
            }
        }
    }

    public static boolean deleteRecursively(File f) {
        if (f == null || (!f.exists() && !Files.isSymbolicLink(f.toPath()))) return true;
        if (f.isDirectory() && !Files.isSymbolicLink(f.toPath())) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteRecursively(k);
        }
        return f.delete() || !f.exists();
    }
}
