package com.dshmobile.app;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/** 当前 harness 所需的 Node.js 版本检查（engines: ^24.22.3 || >=26.13.1）。 */
final class NodeRuntime {
    static final int REQUIRED_MAJOR = 24;
    static final int REQUIRED_MINOR = 22;
    static final int REQUIRED_PATCH = 3;
    static final String REQUIRED_RANGE_TEXT = "^24.22.3 || >=26.13.1";

    private static final Pattern MAJOR_FIELD = Pattern.compile("#define\\s+NODE_MAJOR_VERSION\\s+(\\d+)");
    private static final Pattern MINOR_FIELD = Pattern.compile("#define\\s+NODE_MINOR_VERSION\\s+(\\d+)");
    private static final Pattern PATCH_FIELD = Pattern.compile("#define\\s+NODE_PATCH_VERSION\\s+(\\d+)");
    private static final Pattern APK_VERSION = Pattern.compile("(\\d+)\\.(\\d+)\\.(\\d+)");

    private NodeRuntime() {
    }

    static boolean isSupported(File rootfs) {
        if (prefixSupported(rootfs, "opt/node", "opt/node/bin/node")) return true;
        if (prefixSupported(rootfs, "usr/local", "usr/local/bin/node")) return true;
        if (prefixSupported(rootfs, "usr", "usr/bin/node")) return true;
        if (new File(rootfs, "usr/bin/node").isFile()
                && apkNodeSupported(new File(rootfs, "lib/apk/db/installed"))) {
            return true;
        }
        return new File(rootfs, "usr/local/bin/node").isFile()
                && apkNodeSupported(new File(rootfs, "lib/apk/db/installed"));
    }

    /** 容器内 node 可执行文件路径：/opt/node/bin 优先，其次 /usr/local/bin、/usr/bin。 */
    static String nodeBin(File rootfs) {
        String[] candidates = {"/opt/node/bin/node", "/usr/local/bin/node", "/usr/bin/node"};
        for (String c : candidates) {
            if (new File(rootfs, c.substring(1)).isFile()) return c;
        }
        return "/opt/node/bin/node";
    }

    /** 容器内 npm 可执行文件路径：与已安装的 node 前缀自适应对齐。 */
    static String npmBin(File rootfs) {
        String[] candidates = {"/opt/node/bin/npm", "/usr/local/bin/npm", "/usr/bin/npm"};
        for (String c : candidates) {
            if (new File(rootfs, c.substring(1)).isFile()) return c;
        }
        return nodeBin(rootfs).replaceFirst("/bin/node$", "") + "/bin/npm";
    }

    /** 容器内 dsh bin：任一常见 npm 全局 bin 目录存在即返回容器内路径，否则 null。 */
    static String dshBin(File rootfs) {
        String[] candidates = {"/opt/node/bin/dsh", "/usr/local/bin/dsh", "/usr/bin/dsh"};
        for (String c : candidates) {
            if (new File(rootfs, c.substring(1)).isFile()) return c;
        }
        return null;
    }

    static boolean isSupportedVersion(int major, int minor, int patch) {
        boolean v24 = major == 24
                && (minor > REQUIRED_MINOR || minor == REQUIRED_MINOR && patch >= REQUIRED_PATCH);
        boolean v26Plus = major > 26
                || (major == 26 && (minor > 13 || minor == 13 && patch >= 1));
        return v24 || v26Plus;
    }

    private static boolean prefixSupported(File rootfs, String prefix, String binRel) {
        if (!new File(rootfs, binRel).isFile()) return false;
        return headerSupported(new File(rootfs, prefix + "/include/node/node_version.h"));
    }

    private static boolean headerSupported(File header) {
        if (!header.isFile()) return false;
        try {
            String declarations = new String(Files.readAllBytes(header.toPath()), StandardCharsets.UTF_8);
            Matcher major = MAJOR_FIELD.matcher(declarations);
            Matcher minor = MINOR_FIELD.matcher(declarations);
            if (!major.find() || !minor.find()) return false;
            int patchVersion = 0;
            Matcher patch = PATCH_FIELD.matcher(declarations);
            if (patch.find()) patchVersion = Integer.parseInt(patch.group(1));
            return isSupportedVersion(Integer.parseInt(major.group(1)),
                    Integer.parseInt(minor.group(1)), patchVersion);
        } catch (IOException | NumberFormatException e) {
            return false;
        }
    }

    /** 解析 /lib/apk/db/installed 里 P:nodejs 段的 V: 字段（如 24.24.0-r0）。 */
    private static boolean apkNodeSupported(File db) {
        if (!db.isFile()) return false;
        try {
            List<String> lines = Files.readAllLines(db.toPath(), StandardCharsets.UTF_8);
            boolean inNodejs = false;
            for (String line : lines) {
                String trimmed = line.trim();
                if (trimmed.isEmpty()) {
                    inNodejs = false;
                    continue;
                }
                if (trimmed.equals("P:nodejs")) {
                    inNodejs = true;
                    continue;
                }
                if (trimmed.startsWith("P:")) inNodejs = false;
                if (inNodejs && trimmed.startsWith("V:")) {
                    Matcher m = APK_VERSION.matcher(trimmed.substring(2).trim());
                    if (m.find()) {
                        return isSupportedVersion(Integer.parseInt(m.group(1)),
                                Integer.parseInt(m.group(2)), Integer.parseInt(m.group(3)));
                    }
                    return false;
                }
            }
            return false;
        } catch (IOException e) {
            return false;
        }
    }
}
