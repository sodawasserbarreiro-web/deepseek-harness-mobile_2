package com.dshmobile.app;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.List;

/** Ubuntu / Fedora / Alpine 三个可选发行版的默认镜像、包管理与用户命令映射（纯 Java）。 */
public final class DistroSpec {
    public static final String ID_UBUNTU = "ubuntu";
    public static final String ID_FEDORA = "fedora";
    public static final String ID_ALPINE = "alpine";

    public static final String DISTRO_MARKER = ".dsh-distro";
    public static final String ROOTFS_READY_MARKER = ".dsh-rootfs-ready";

    public static final String UBUNTU_ROOTFS_URL =
            "https://mirrors.ustc.edu.cn/ubuntu-cdimage/ubuntu-base/releases/22.04/release/ubuntu-base-22.04.5-base-arm64.tar.gz";
    public static final String FEDORA_ROOTFS_URL =
            "https://mirrors.aliyun.com/fedora/releases/43/Container/aarch64/images/Fedora-Container-Base-Generic-43-1.6.aarch64.oci.tar.xz";
    public static final String ALPINE_ROOTFS_URL =
            "https://mirrors.aliyun.com/alpine/v3.24/releases/aarch64/alpine-minirootfs-3.24.4-aarch64.tar.gz";

    public static final String ALPINE_MAIN_REPO = "https://mirrors.aliyun.com/alpine/v3.24/main";
    public static final String ALPINE_COMMUNITY_REPO = "https://mirrors.aliyun.com/alpine/v3.24/community";

    private static final List<DistroSpec> ALL = Collections.unmodifiableList(Arrays.asList(
            new DistroSpec(ID_UBUNTU, "Ubuntu 22.04", UBUNTU_ROOTFS_URL, "ubuntu-base.tar.gz",
                    "apt", "python3 make g++ git ca-certificates", "openssh-server",
                    "useradd -m -d /home/dsh -s /bin/bash dsh"),
            new DistroSpec(ID_FEDORA, "Fedora 43", FEDORA_ROOTFS_URL, "fedora-base.oci.tar.xz",
                    "dnf", "python3 make gcc-c++ git-core ca-certificates", "openssh-server",
                    "useradd -m -d /home/dsh -s /bin/bash dsh"),
            new DistroSpec(ID_ALPINE, "Alpine 3.24", ALPINE_ROOTFS_URL, "alpine-minirootfs.tar.gz",
                    "apk", "bash python3 make g++ git ca-certificates", "openssh-server",
                    "adduser -D -h /home/dsh -s /bin/sh dsh")
    ));

    private final String id;
    private final String displayName;
    private final String defaultRootfsUrl;
    private final String archiveFileName;
    private final String packageManager;
    private final List<String> toolchainPackages;
    private final String opensshPackage;
    private final String userAddCommand;

    private DistroSpec(String id, String displayName, String defaultRootfsUrl, String archiveFileName,
                       String packageManager, String toolchainPackagesCsv, String opensshPackage,
                       String userAddCommand) {
        this.id = id;
        this.displayName = displayName;
        this.defaultRootfsUrl = defaultRootfsUrl;
        this.archiveFileName = archiveFileName;
        this.packageManager = packageManager;
        this.toolchainPackages = Collections.unmodifiableList(
                new ArrayList<>(Arrays.asList(toolchainPackagesCsv.split(" "))));
        this.opensshPackage = opensshPackage;
        this.userAddCommand = userAddCommand;
    }

    public static List<DistroSpec> all() {
        return ALL;
    }

    public static DistroSpec forId(String id) {
        if (id != null) {
            for (DistroSpec spec : ALL) {
                if (spec.id.equalsIgnoreCase(id.trim())) return spec;
            }
        }
        return ALL.get(0);
    }

    public static String detectInstalledId(File rootfs) {
        File marker = new File(rootfs, DISTRO_MARKER);
        if (marker.isFile()) {
            try {
                String text = new String(Files.readAllBytes(marker.toPath()), StandardCharsets.UTF_8).trim();
                if (!text.isEmpty()) return forId(text).id;
            } catch (Exception ignored) {
            }
        }
        if (new File(rootfs, "etc/alpine-release").isFile() || new File(rootfs, "sbin/apk").isFile()) {
            return ID_ALPINE;
        }
        if (new File(rootfs, "etc/fedora-release").isFile()) return ID_FEDORA;
        return ID_UBUNTU;
    }

    public static boolean isRootfsInstalled(File rootfs) {
        return new File(rootfs, ROOTFS_READY_MARKER).isFile() || new File(rootfs, "bin/sh").exists();
    }

    public String getId() {
        return id;
    }

    public String getDisplayName() {
        return displayName;
    }

    public String getDefaultRootfsUrl() {
        return defaultRootfsUrl;
    }

    public String getArchiveFileName() {
        return archiveFileName;
    }

    public String getPackageManager() {
        return packageManager;
    }

    public boolean isApt() {
        return "apt".equals(packageManager);
    }

    public boolean isDnf() {
        return "dnf".equals(packageManager);
    }

    public boolean isApk() {
        return "apk".equals(packageManager);
    }

    /** 官方 glibc Node tar 能否直接跑；Alpine musl 走 apk nodejs npm。 */
    public boolean usesOfficialNodeTar() {
        return !isApk();
    }

    public String getDistroMarkerName() {
        return DISTRO_MARKER;
    }

    public String getRootfsReadyMarkerName() {
        return ROOTFS_READY_MARKER;
    }

    public List<String> getToolchainPackages() {
        return toolchainPackages;
    }

    public String getOpensshPackage() {
        return opensshPackage;
    }

    public String getUserAddCommand() {
        return userAddCommand;
    }

    public List<List<String>> toolchainInstallSteps() {
        return packageInstallSteps(toolchainPackages);
    }

    /** Alpine 的 nodejs/npm 安装命令；非 apk 返回空表（由安装器走官方 tar）。 */
    public List<List<String>> nodeInstallSteps() {
        if (!isApk()) return Collections.emptyList();
        return Collections.singletonList(apkCommand(Arrays.asList(
                "bash", "python3", "make", "g++", "git", "ca-certificates", "nodejs", "npm")));
    }

    public List<List<String>> opensshInstallSteps() {
        return packageInstallSteps(Collections.singletonList(opensshPackage));
    }

    public List<List<String>> packageInstallSteps(List<String> packages) {
        List<List<String>> steps = new ArrayList<>();
        if (isApt()) {
            steps.add(Arrays.asList("/usr/bin/apt-get", "-o", "DPkg::Lock::Timeout=180", "update"));
            steps.add(Arrays.asList("/usr/bin/dpkg", "--configure", "-a"));
            List<String> install = new ArrayList<>(Arrays.asList(
                    "/usr/bin/apt-get", "-o", "DPkg::Lock::Timeout=180",
                    "install", "-y", "--no-install-recommends"));
            install.addAll(packages);
            steps.add(install);
        } else if (isApk()) {
            steps.add(apkCommand(packages));
        } else {
            List<String> args = new ArrayList<>(Arrays.asList("install", "-y"));
            args.addAll(packages);
            steps.add(shellToolCommand("dnf", "dnf5", args));
        }
        return steps;
    }

    private static List<String> apkCommand(List<String> packages) {
        List<String> args = new ArrayList<>(Arrays.asList("add", "--no-cache"));
        args.addAll(packages);
        return shellToolCommand("apk", null, args);
    }

    private static List<String> shellToolCommand(String tool, String fallbackTool, List<String> args) {
        String expr = fallbackTool != null
                ? "$(command -v " + tool + " || command -v " + fallbackTool + ")"
                : "$(command -v " + tool + " || echo /sbin/" + tool + ")";
        List<String> cmd = new ArrayList<>(Arrays.asList(
                "/bin/sh", "-c", "exec \"" + expr + "\" \"$@\"", tool));
        cmd.addAll(args);
        return cmd;
    }
}
