package com.dshmobile.app;

import android.content.Context;

import java.io.File;
import java.io.FileOutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.HashSet;
import java.util.List;
import java.util.Set;

/**
 * 兼容旧版容器的 node-pty 自检与修复。
 *
 * dsh 0.4.0 起已移除 node-pty 依赖；老容器或仍依赖 node-pty 的安装里，
 * 在常见全局 node_modules 根下有限深度查找 node-pty，找不到时 needsFix 返回 false。
 */
public final class NodePtyFixer {

    private static final String[] MODULE_ROOTS = {
            "opt/node/lib/node_modules",
            "usr/local/lib/node_modules",
            "usr/lib/node_modules",
    };
    private static final int MAX_DEPTH = 8;

    private NodePtyFixer() {
    }

    /** 找到 node-pty 且其 pty.node 三个常见位置都缺失时返回 true；未安装 node-pty 返回 false。 */
    public static boolean needsFix(File rootfs) {
        for (File dir : findNodePtyDirs(rootfs)) {
            if (!new File(dir, "build/Release/pty.node").isFile()
                    && !new File(dir, "build/Debug/pty.node").isFile()
                    && !new File(dir, "prebuilds/linux-arm64/pty.node").isFile()) {
                return true;
            }
        }
        return false;
    }

    /** 在容器内对缺失 pty.node 的 node-pty 目录逐个尝试 node-gyp 重建；无 node-gyp 时记日志并返回 false。 */
    public static boolean fix(Context ctx, File logFile) {
        File rootfs = ProotRunner.rootfsDir(ctx);
        List<File> targets = new ArrayList<>();
        for (File dir : findNodePtyDirs(rootfs)) {
            if (!new File(dir, "build/Release/pty.node").isFile()
                    && !new File(dir, "build/Debug/pty.node").isFile()
                    && !new File(dir, "prebuilds/linux-arm64/pty.node").isFile()) {
                targets.add(dir);
            }
        }
        if (targets.isEmpty()) return true;

        String nodeBin = NodeRuntime.nodeBin(rootfs);
        String prefix = nodeBin.endsWith("/bin/node")
                ? nodeBin.substring(0, nodeBin.length() - "/bin/node".length()) : "/opt/node";
        String nodeGyp = findNodeGyp(rootfs, prefix);
        if (nodeGyp == null) {
            append(logFile, "[node-pty] 未找到 npm 自带的 node-gyp.js，跳过 node-pty 重建");
            return false;
        }
        String nodeDirFlag = new File(rootfs, prefix.substring(1) + "/include/node").isDirectory()
                ? "--nodedir=" + prefix + " " : "";
        for (File dir : targets) {
            String relDir = rootfs.toPath().relativize(dir.toPath()).toString().replace(File.separatorChar, '/');
            attempt(ctx, "cd /" + relDir + " && exec " + nodeBin + " " + nodeGyp
                    + " rebuild " + nodeDirFlag, logFile);
            if (needsFix(rootfs)) {
                attempt(ctx, "cd /" + relDir + " && exec " + nodeBin + " " + nodeGyp
                        + " rebuild --dist-url=" + Prefs.of(ctx).getNodeMirror(), logFile);
            }
        }
        return !needsFix(rootfs);
    }

    private static String findNodeGyp(File rootfs, String prefix) {
        List<String> rels = new ArrayList<>();
        rels.add(prefix.substring(1) + "/lib/node_modules/npm/node_modules/node-gyp/bin/node-gyp.js");
        for (String root : MODULE_ROOTS) {
            rels.add(root + "/npm/node_modules/node-gyp/bin/node-gyp.js");
            rels.add(root + "/node-gyp/bin/node-gyp.js");
        }
        for (String rel : rels) {
            if (new File(rootfs, rel).isFile()) return "/" + rel;
        }
        return null;
    }

    private static List<File> findNodePtyDirs(File rootfs) {
        List<File> out = new ArrayList<>();
        Set<String> visited = new HashSet<>();
        for (String root : MODULE_ROOTS) {
            search(rootfs, new File(rootfs, root), 0, out, visited);
        }
        return out;
    }

    private static void search(File rootfs, File dir, int depth, List<File> out, Set<String> visited) {
        if (depth > MAX_DEPTH || !dir.isDirectory()) return;
        String key;
        try {
            key = dir.getCanonicalPath();
        } catch (Exception e) {
            key = dir.getAbsolutePath();
        }
        if (!visited.add(key)) return;
        File[] entries = dir.listFiles();
        if (entries == null) return;
        for (File entry : entries) {
            if (!entry.isDirectory()) continue;
            String name = entry.getName();
            if (name.equals(".bin") || name.startsWith(".")) continue;
            if (name.equals("node-pty") && new File(entry, "package.json").isFile()) {
                out.add(entry);
            }
            search(rootfs, entry, depth + 1, out, visited);
        }
    }

    private static void attempt(Context ctx, String script, File logFile) {
        try {
            Process p = ProotRunner.exec(ctx, Arrays.asList("/bin/sh", "-c", script), logFile);
            p.waitFor();
        } catch (Exception ignored) {
            // 失败由调用方通过 needsFix 复判
        }
    }

    private static void append(File logFile, String line) {
        try {
            try (FileOutputStream out = new FileOutputStream(logFile, true)) {
                out.write((line + "\n").getBytes(StandardCharsets.UTF_8));
            }
        } catch (Exception ignored) {
        }
    }
}
