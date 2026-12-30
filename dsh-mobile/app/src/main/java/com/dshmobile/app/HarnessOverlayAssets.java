package com.dshmobile.app;

import android.content.Context;

import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.UUID;

/**
 * 把 APK assets 里的 harness 覆盖层展开成真实文件。
 *
 * <p>assets 只能通过 {@link android.content.res.AssetManager} 逐个读取，而
 * {@link HarnessOverlay} 需要普通文件（还要算 sha256），所以先整体展开到目标
 * 同级的随机临时目录，校验清单完整后再原子替换正式目录：部分设备上
 * {@code AssetManager.list()} 对文件会返回 {@code [""]} 或空数组，因此文件与
 * 目录的区分一律以 {@code open()} 能否成功打开为准。任何一步失败都清理临时
 * 目录并抛出 IOException，绝不返回半残目录。
 */
public final class HarnessOverlayAssets {

    /** assets 下的覆盖层根目录，与 dsh-mobile/tools/build-harness-overlay.mjs 一致。 */
    private static final String ASSET_ROOT = "harness-overlay";

    private HarnessOverlayAssets() {
    }

    /**
     * 干净展开覆盖层并原子替换 destination（旧缓存残留一并清除）。
     *
     * @param context     用于访问 assets 的上下文
     * @param destination 展开目标目录
     * @return 展开并校验通过的目录
     * @throws IOException 资产缺失、写入失败或替换失败时
     */
    public static File extract(Context context, File destination) throws IOException {
        File parent = destination.getAbsoluteFile().getParentFile();
        if (parent != null && !parent.isDirectory() && !parent.mkdirs()) {
            throw new IOException("无法创建覆盖层父目录: " + parent);
        }
        File tmp = new File(parent, destination.getName() + ".tmp-"
                + UUID.randomUUID().toString().substring(0, 8));
        if (!tmp.mkdirs()) {
            throw new IOException("无法创建覆盖层临时目录: " + tmp);
        }
        boolean swapped = false;
        try {
            int files = copyTree(context, ASSET_ROOT, tmp);
            verifyComplete(tmp, files);
            if (destination.exists() && !deleteRecursively(destination)) {
                throw new IOException("无法清理旧覆盖层目录: " + destination);
            }
            if (!tmp.renameTo(destination)) {
                throw new IOException("无法把覆盖层临时目录替换到: " + destination);
            }
            swapped = true;
            return destination;
        } finally {
            if (!swapped && tmp.exists()) {
                deleteRecursively(tmp);
            }
        }
    }

    /** 递归展开一个资产条目；返回写出的文件数。 */
    private static int copyTree(Context context, String assetPath, File target) throws IOException {
        InputStream opened = null;
        try {
            opened = context.getAssets().open(assetPath);
        } catch (IOException openError) {
            // open 失败说明它不是文件，按目录处理
        }
        if (opened != null) {
            try (InputStream in = opened) {
                File parentDir = target.getParentFile();
                if (parentDir != null && !parentDir.isDirectory() && !parentDir.mkdirs()) {
                    throw new IOException("无法创建覆盖层目录: " + parentDir);
                }
                try (OutputStream out = Files.newOutputStream(target.toPath())) {
                    byte[] buffer = new byte[8192];
                    int count;
                    while ((count = in.read(buffer)) != -1) {
                        out.write(buffer, 0, count);
                    }
                }
            }
            return 1;
        }

        String[] children;
        try {
            children = context.getAssets().list(assetPath);
        } catch (IOException e) {
            throw new IOException("无法读取资产目录: " + assetPath, e);
        }
        if (target.exists() && !target.isDirectory()) {
            throw new IOException("覆盖层路径类型冲突: " + target);
        }
        if (!target.isDirectory() && !target.mkdirs()) {
            throw new IOException("无法创建覆盖层子目录: " + target);
        }
        int count = 0;
        if (children != null) {
            for (String child : children) {
                if (child == null || child.isEmpty() || child.equals(".") || child.equals("..")
                        || child.contains("/") || child.contains("\\")) {
                    continue;
                }
                count += copyTree(context, assetPath + "/" + child, new File(target, child));
            }
        }
        return count;
    }

    /** 校验 manifest.tsv 非空行对应的资产与 harness-version.txt 都已完整展开。 */
    private static void verifyComplete(File dir, int fileCount) throws IOException {
        File manifest = new File(dir, "manifest.tsv");
        File version = new File(dir, "harness-version.txt");
        if (fileCount == 0 || !manifest.isFile() || manifest.length() == 0) {
            throw new IOException("覆盖层资产为空或缺少非空 manifest.tsv");
        }
        if (!version.isFile() || version.length() == 0) {
            throw new IOException("覆盖层缺少非空 harness-version.txt");
        }
        List<String> lines = Files.readAllLines(manifest.toPath(), StandardCharsets.UTF_8);
        int rows = 0;
        for (String line : lines) {
            String trimmed = line.trim();
            if (trimmed.isEmpty() || trimmed.startsWith("#")) continue;
            String[] fields = trimmed.split("\t");
            if (fields.length < 4) {
                throw new IOException("manifest.tsv 格式错误: " + trimmed);
            }
            String assetDir = fields[0].replaceFirst("^@", "").replace('/', '-');
            File payload = new File(new File(dir, assetDir),
                    fields[2].replace('/', File.separatorChar));
            if (!payload.isFile()) {
                throw new IOException("覆盖层缺少清单声明的文件: " + fields[0] + " -> " + fields[2]);
            }
            rows++;
        }
        if (rows == 0) {
            throw new IOException("manifest.tsv 没有有效清单行");
        }
    }

    private static boolean deleteRecursively(File f) {
        if (f == null || !f.exists()) return true;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) {
                    if (!deleteRecursively(k)) return false;
                }
            }
        }
        return f.delete() || !f.exists();
    }
}
