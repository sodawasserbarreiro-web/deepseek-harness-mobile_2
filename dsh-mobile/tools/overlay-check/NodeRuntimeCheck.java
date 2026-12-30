package com.dshmobile.app;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;

public final class NodeRuntimeCheck {
    public static void main(String[] args) throws Exception {
        File scratch = new File(args[0]);
        check(!NodeRuntime.isSupported(new File(scratch, "missing")), "missing runtime");
        for (String bad : new String[]{"22.20.0", "24.8.0", "24.21.0", "24.22.2", "25.0.0", "25.9.0", "26.13.0"}) {
            check(!supported(scratch, bad), "must reject " + bad);
        }
        for (String good : new String[]{"24.22.3", "24.24.0", "26.13.1", "26.15.1"}) {
            check(supported(scratch, good), "must accept " + good);
        }
        for (String bad : new String[]{"22.11.0", "24.22.2", "25.0.0", "26.13.0"}) {
            check(!apkSupported(scratch, bad), "apk must reject " + bad);
        }
        for (String good : new String[]{"24.22.3", "24.24.0", "26.13.1"}) {
            check(apkSupported(scratch, good), "apk must accept " + good);
        }
        check(headerInUsr(scratch, "24.24.0"), "usr/include header accepted");
        System.out.println("NODE_RUNTIME_CHECK=true");
    }

    private static boolean supported(File scratch, String version) throws Exception {
        String[] parts = version.split("\\.");
        File rootfs = new File(scratch, "node-" + version);
        File bin = new File(rootfs, "opt/node/bin/node");
        File header = new File(rootfs, "opt/node/include/node/node_version.h");
        mkdirs(bin.getParentFile());
        mkdirs(header.getParentFile());
        Files.write(bin.toPath(), new byte[]{0});
        Files.write(header.toPath(), headerText(parts).getBytes(StandardCharsets.UTF_8));
        return NodeRuntime.isSupported(rootfs);
    }

    private static boolean apkSupported(File scratch, String version) throws Exception {
        File rootfs = new File(scratch, "apk-node-" + version);
        File bin = new File(rootfs, "usr/bin/node");
        File db = new File(rootfs, "lib/apk/db/installed");
        mkdirs(bin.getParentFile());
        mkdirs(db.getParentFile());
        Files.write(bin.toPath(), new byte[]{0});
        String installed = "P:musl\nV:1.2.5-r0\n\nP:nodejs\nV:" + version + "-r0\nI:5000\n\nP:nodejs-dev\nV:" + version + "-r0\n";
        Files.write(db.toPath(), installed.getBytes(StandardCharsets.UTF_8));
        return NodeRuntime.isSupported(rootfs);
    }

    private static boolean headerInUsr(File scratch, String version) throws Exception {
        String[] parts = version.split("\\.");
        File rootfs = new File(scratch, "usr-header-" + version);
        File bin = new File(rootfs, "usr/bin/node");
        File header = new File(rootfs, "usr/include/node/node_version.h");
        mkdirs(bin.getParentFile());
        mkdirs(header.getParentFile());
        Files.write(bin.toPath(), new byte[]{0});
        Files.write(header.toPath(), headerText(parts).getBytes(StandardCharsets.UTF_8));
        return NodeRuntime.isSupported(rootfs);
    }

    private static String headerText(String[] parts) {
        return "#define NODE_MAJOR_VERSION " + parts[0] + "\n"
                + "#define NODE_MINOR_VERSION " + parts[1] + "\n"
                + "#define NODE_PATCH_VERSION " + parts[2] + "\n";
    }

    private static void mkdirs(File dir) {
        if (!dir.mkdirs() && !dir.isDirectory()) throw new AssertionError(dir.toString());
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError("Unexpected Node runtime support result: " + label);
    }
}
