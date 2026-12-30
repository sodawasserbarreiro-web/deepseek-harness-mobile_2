package com.dshmobile.app;

import java.io.File;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.attribute.PosixFilePermission;
import java.util.EnumSet;

/** 默认工作区目录与 xdg-user-dir 配置（纯 Java，幂等，兼容老容器免重装升级）。 */
public final class WorkspaceEnv {
    public static final String XDG_USER_DIR_SCRIPT =
            "#!/bin/sh\n"
                    + "if [ \"$1\" = \"DOCUMENTS\" ]; then echo /home/dsh/Documents; else echo /home/dsh; fi\n";
    public static final String USER_DIRS_CONFIG = "XDG_DOCUMENTS_DIR=\"/home/dsh/Documents\"\n";

    private WorkspaceEnv() {
    }

    public static void configure(File rootfs) throws IOException {
        File documents = new File(rootfs, "home/dsh/Documents");
        File defaultWorkspace = new File(documents, "deepseek-harness");
        mkdirs(documents);
        mkdirs(defaultWorkspace);
        mkdirs(new File(rootfs, "home/dsh/.config"));
        mkdirs(new File(rootfs, "usr/local/bin"));
        mkdirs(new File(rootfs, "etc/xdg"));

        File script = new File(rootfs, "usr/local/bin/xdg-user-dir");
        Files.write(script.toPath(), XDG_USER_DIR_SCRIPT.getBytes(StandardCharsets.UTF_8));
        if (!script.setExecutable(true, false)) {
            script.setExecutable(true, true);
        }
        try {
            Files.setPosixFilePermissions(script.toPath(), EnumSet.of(
                    PosixFilePermission.OWNER_READ, PosixFilePermission.OWNER_WRITE, PosixFilePermission.OWNER_EXECUTE,
                    PosixFilePermission.GROUP_READ, PosixFilePermission.GROUP_EXECUTE,
                    PosixFilePermission.OTHERS_READ, PosixFilePermission.OTHERS_EXECUTE));
        } catch (Exception ignored) {
        }
        try {
            Class.forName("android.system.Os")
                    .getMethod("chmod", String.class, int.class)
                    .invoke(null, script.getAbsolutePath(), 0755);
        } catch (Throwable ignored) {
            // 非 Android 主机离线测试走上面的 POSIX/setExecutable 权限
        }

        Files.write(new File(rootfs, "home/dsh/.config/user-dirs.dirs").toPath(),
                USER_DIRS_CONFIG.getBytes(StandardCharsets.UTF_8));
        Files.write(new File(rootfs, "etc/xdg/user-dirs.dirs").toPath(),
                USER_DIRS_CONFIG.getBytes(StandardCharsets.UTF_8));
    }

    private static void mkdirs(File dir) throws IOException {
        if (!dir.isDirectory() && !dir.mkdirs() && !dir.isDirectory()) {
            throw new IOException("无法创建目录: " + dir);
        }
    }
}
