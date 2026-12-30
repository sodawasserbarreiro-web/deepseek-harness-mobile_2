package com.dshmobile.app;

import android.content.Context;

import org.apache.commons.compress.archivers.ar.ArArchiveEntry;
import org.apache.commons.compress.archivers.ar.ArArchiveInputStream;
import org.apache.commons.compress.archivers.tar.TarArchiveEntry;
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream;
import org.apache.commons.compress.compressors.gzip.GzipCompressorInputStream;
import org.apache.commons.compress.compressors.xz.XZCompressorInputStream;

import java.io.BufferedInputStream;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * 首启引导安装：按所选发行版下载 Ubuntu/Fedora/Alpine rootfs、proot、Node.js，并在容器内安装 dsh。
 * 所有方法都在调用线程执行，由调用方放到后台线程。
 */
public final class BootstrapInstaller {

    public interface Listener {
        void onStage(String stage, int percent);

        void onLog(String line);

        void onDone(boolean success, String error);
    }

    private static final String TERMUX_POOL =
            "https://mirrors.ustc.edu.cn/termux/apt/termux-main/pool/main/";
    private static final String PROOT_POOL = TERMUX_POOL + "p/proot/";
    private static final String LIBTALLOC_POOL = TERMUX_POOL + "libt/libtalloc/";
    private static final String LIBANDROID_SHMEM_POOL = TERMUX_POOL + "liba/libandroid-shmem/";
    private static final String NODE_SERIES = "latest-v24.x";
    private static final int CONNECT_TIMEOUT = 15000;
    private static final int READ_TIMEOUT = 60000;

    private final Context ctx;
    private final Prefs prefs;
    private final Listener listener;
    private volatile boolean cancelled;

    public BootstrapInstaller(Context ctx, Listener listener) {
        this.ctx = ctx.getApplicationContext();
        this.prefs = Prefs.of(ctx);
        this.listener = listener;
    }

    public void cancel() {
        cancelled = true;
    }

    private void stage(String s, int p) {
        listener.onStage(s, p);
    }

    private void log(String s) {
        listener.onLog(s);
    }

    private void checkCancelled() throws IOException {
        if (cancelled) throw new IOException("已取消");
    }

    /**
     * 展开 assets 里的 harness 覆盖层；失败清理重试一次，仍失败抛 IOException 让安装明确失败。
     */
    private File extractHarnessOverlay() throws IOException {
        File destination = new File(ctx.getCacheDir(), "harness-overlay");
        Exception last = null;
        for (int attempt = 1; attempt <= 2; attempt++) {
            checkCancelled();
            try {
                return HarnessOverlayAssets.extract(ctx, destination);
            } catch (Exception e) {
                last = e;
                log("⚠ harness 覆盖层资产展开失败（第 " + attempt + " 次）: " + e.getMessage());
                deleteRecursively(destination);
            }
        }
        throw new IOException("harness 覆盖层资产展开失败，已重试仍不成功: "
                + (last == null ? "未知原因" : last.getMessage()), last);
    }

    /** 用覆盖层覆盖同名包；应用异常只记日志，不影响已对齐的上游包启动。 */
    private void applyHarnessOverlay(File rootfs, File overlayDir) {
        try {
            log(HarnessOverlay.apply(rootfs, overlayDir));
        } catch (Exception e) {
            log("⚠ harness 覆盖层应用失败（继续使用上游 npm 包）: " + e);
        }
    }

    /**
     * 把容器内的 dsh 对齐到目标版本；版本不一致或 dsh bin 缺失时执行 npm 全局安装。
     */
    public static boolean alignHarnessVersion(Context ctx, String targetVersion, File logFile) {
        if (targetVersion == null || targetVersion.trim().isEmpty()) return false;
        File rootfs = ProotRunner.rootfsDir(ctx);
        String before = HarnessOverlay.installedHarnessVersion(rootfs);
        String binBefore = NodeRuntime.dshBin(rootfs);
        if (targetVersion.equals(before) && binBefore != null) {
            appendLog(logFile, "[harness] 已安装且版本一致（" + before + "）");
            return true;
        }
        appendLog(logFile, "[harness] 开始对齐 dsh：当前版本=" + before
                + "，目标版本=" + targetVersion + "，当前 dsh bin=" + binBefore);
        BootstrapInstaller installer = new BootstrapInstaller(ctx, new Listener() {
            @Override
            public void onStage(String stage, int percent) {
            }

            @Override
            public void onLog(String line) {
                appendLog(logFile, "[harness] " + line);
            }

            @Override
            public void onDone(boolean success, String error) {
            }
        });
        String npm = NodeRuntime.npmBin(rootfs);
        try {
            installer.runInContainer(Arrays.asList(npm, "config", "set", "registry",
                    installer.prefs.getNpmRegistry()), 0, 0);
            installer.runInContainer(Arrays.asList(npm, "install", "-g",
                    "@deepseek-ai/dsh@" + targetVersion), 0, 0);
        } catch (Exception e) {
            String afterFail = HarnessOverlay.installedHarnessVersion(rootfs);
            appendLog(logFile, "[harness] 对齐失败：版本 " + before + " -> " + afterFail
                    + "（目标 " + targetVersion + "），原因: " + e.getMessage() + "（继续走覆盖层哈希自愈）");
            return false;
        }
        String aligned = HarnessOverlay.installedHarnessVersion(rootfs);
        String binAfter = NodeRuntime.dshBin(rootfs);
        boolean ok = targetVersion.equals(aligned) && binAfter != null;
        appendLog(logFile, "[harness] 对齐后版本 " + before + " -> " + aligned
                + "，dsh bin=" + binAfter + "，结果=" + (ok ? "成功" : "版本或 bin 仍不符"));
        return ok;
    }

    /**
     * 确保容器内 Node 满足 ^24.22.3 || >=26.13.1：官方 glibc 包用于 Ubuntu/Fedora，Alpine 走 apk。
     */
    public static boolean ensureNode24(Context context, File logFile) {
        File rootfs = ProotRunner.rootfsDir(context);
        if (NodeRuntime.isSupported(rootfs)) return true;
        DistroSpec distro = DistroSpec.forId(DistroSpec.detectInstalledId(rootfs));
        appendLog(logFile, "[node] 升级/安装 Node.js（要求 " + NodeRuntime.REQUIRED_RANGE_TEXT
                + "，当前发行版 " + distro.getDisplayName() + "）");
        BootstrapInstaller installer = new BootstrapInstaller(context, new Listener() {
            @Override
            public void onStage(String stage, int percent) {
                appendLog(logFile, "[node] " + stage);
            }

            @Override
            public void onLog(String line) {
                appendLog(logFile, "[node] " + line);
            }

            @Override
            public void onDone(boolean success, String error) {
            }
        });
        try {
            if (distro.usesOfficialNodeTar()) {
                File downloads = new File(ProotRunner.baseDir(context), "dl");
                if (!downloads.isDirectory() && !downloads.mkdirs()) {
                    throw new IOException("无法创建下载目录: " + downloads);
                }
                installer.installNode(rootfs, downloads);
            } else {
                writeAlpineRepositories(rootfs);
                for (List<String> cmd : distro.nodeInstallSteps()) {
                    installer.runInContainer(cmd, 0, 0);
                }
            }
            boolean ok = NodeRuntime.isSupported(rootfs);
            if (!ok) appendLog(logFile, "[node] Node 安装后版本仍不满足 " + NodeRuntime.REQUIRED_RANGE_TEXT);
            return ok;
        } catch (Exception e) {
            appendLog(logFile, "[node] Node.js 升级失败: " + e);
            return false;
        }
    }

    private void installNode(File rootfs, File downloads) throws IOException, InterruptedException {
        stage("下载 Node.js 24", 45);
        String nodeUrl = resolveNodeUrl();
        log("Node 包: " + nodeUrl);
        File nodeTar = new File(downloads, "node.tar.xz");
        download(nodeUrl, nodeTar, 45, 65);
        checkCancelled();
        stage("解压 Node.js 24", 66);
        deleteRecursively(new File(rootfs, "opt/node"));
        //noinspection ResultOfMethodCallIgnored
        new File(rootfs, "opt/node").mkdirs();
        RootfsExtractor.extract(nodeTar, new File(rootfs, "opt/node"), 1,
                name -> checkCancelled());
        log("Node.js 24 就绪");
    }

    /** 执行完整安装流程。 */
    public void run() {
        try {
            DistroSpec distro = DistroSpec.forId(prefs.getDistro());
            File base = ProotRunner.baseDir(ctx);
            File dl = new File(base, "dl");
            //noinspection ResultOfMethodCallIgnored
            dl.mkdirs();
            File rootfs = ProotRunner.rootfsDir(ctx);

            if (DistroSpec.isRootfsInstalled(rootfs)) {
                String installedDistro = DistroSpec.detectInstalledId(rootfs);
                if (!distro.getId().equals(installedDistro)) {
                    throw new IOException("容器内已安装发行版为 " + installedDistro
                            + "，与当前选择的 " + distro.getId() + " 不一致；"
                            + "请到设置切换发行版并确认清空重装（或改回原发行版）");
                }
            }

            long pageSize = android.system.Os.sysconf(android.system.OsConstants._SC_PAGESIZE);
            log("宿主内核页大小: " + pageSize + " 字节，发行版: " + distro.getDisplayName());
            if (pageSize == 16384) {
                log("⚠ 这是 16KB 页设备：部分 rootfs 与 Node.js 官方二进制为 4KB 对齐，"
                        + "可能无法执行（Exec format error）；proot 本体用 Termux 新版构建不受影响。");
            }

            // 1. rootfs（Ubuntu 普通 tar.gz；Fedora OCI tar.xz；Alpine minirootfs tar.gz）
            File rootfsTar = new File(dl, distro.getArchiveFileName());
            if (!DistroSpec.isRootfsInstalled(rootfs)) {
                stage("下载 " + distro.getDisplayName() + " rootfs", 2);
                download(prefs.getRootfsUrl(), rootfsTar, 2, 25);
                checkCancelled();
                stage("解压 rootfs", 26);
                deleteRecursively(rootfs);
                if (!rootfs.mkdirs() && !rootfs.isDirectory()) {
                    throw new IOException("无法创建 rootfs 目录: " + rootfs);
                }
                RootfsExtractor.extract(rootfsTar, rootfs, 0, name -> checkCancelled());
                if (!new File(rootfs, "bin/sh").exists() && !Files.isSymbolicLink(new File(rootfs, "bin/sh").toPath())) {
                    throw new IOException("rootfs 解压后缺少 /bin/sh");
                }
                writeDistroMarkers(rootfs, distro);
                log(distro.getDisplayName() + " rootfs 解压完成");
            } else {
                log(distro.getDisplayName() + " rootfs 已存在，跳过");
                writeDistroMarkersIfMissing(rootfs, distro);
            }

            // 2. proot（含 loader）
            File proot = ProotRunner.prootBin(ctx);
            File loader = new File(base, "loader");
            if (!proot.isFile() || !loader.isFile()) {
                stage("下载 proot", 32);
                String debUrl = resolveTermuxDeb(PROOT_POOL, "proot_");
                log("proot 包: " + debUrl);
                File deb = new File(dl, "proot.deb");
                download(debUrl, deb, 32, 40);
                checkCancelled();
                stage("提取 proot", 41);
                extractProotFromDeb(deb, base);
                //noinspection ResultOfMethodCallIgnored
                proot.setExecutable(true, true);
                //noinspection ResultOfMethodCallIgnored
                loader.setExecutable(true, true);
                //noinspection ResultOfMethodCallIgnored
                new File(base, "loader32").setExecutable(true, true);
                log("proot 与 loader 就绪");
            } else {
                log("proot 已存在，跳过");
            }
            if (pageSize == 16384) {
                long align = elfMaxAlign(proot);
                log("proot ELF 对齐: " + align);
                if (align >= 0 && align < 16384) {
                    log("⚠ proot 二进制未按 16KB 对齐，在此设备上无法运行，请反馈此日志。");
                }
            }

            File libDir = new File(base, "lib");
            File tallocSo = new File(libDir, "libtalloc.so.2");
            if (!tallocSo.isFile()) {
                stage("下载 proot 依赖库", 42);
                //noinspection ResultOfMethodCallIgnored
                libDir.mkdirs();
                String tallocUrl = resolveTermuxDeb(LIBTALLOC_POOL, "libtalloc_");
                log("libtalloc 包: " + tallocUrl);
                File tallocDeb = new File(dl, "libtalloc.deb");
                download(tallocUrl, tallocDeb, 42, 43);
                extractLibsFromDeb(tallocDeb, libDir);
                checkCancelled();
                String shmemUrl = resolveTermuxDeb(LIBANDROID_SHMEM_POOL, "libandroid-shmem_");
                log("libandroid-shmem 包: " + shmemUrl);
                File shmemDeb = new File(dl, "libandroid-shmem.deb");
                download(shmemUrl, shmemDeb, 43, 44);
                extractLibsFromDeb(shmemDeb, libDir);
                log("proot 依赖库就绪");
            } else {
                log("proot 依赖库已存在，跳过");
            }

            // 3. 基础容器配置（DNS / apt 源或 apk 源 / 工作区 xdg-user-dir），需在 apk/apt 之前写好
            stage("配置容器", 71);
            writeContainerConfig(rootfs);

            // 4. Node.js：Alpine musl 不能用官方 glibc tar，走 apk nodejs npm；Ubuntu/Fedora 走 /opt/node 官方包
            if (distro.usesOfficialNodeTar()) {
                if (!NodeRuntime.isSupported(rootfs)) {
                    installNode(rootfs, dl);
                } else {
                    log("Node.js 已满足 " + NodeRuntime.REQUIRED_RANGE_TEXT + "，跳过");
                }
            } else if (!NodeRuntime.isSupported(rootfs)) {
                stage("安装 Node.js（apk nodejs/npm）", 69);
                boolean nodeOk = false;
                for (int attempt = 1; attempt <= 2 && !nodeOk && !cancelled; attempt++) {
                    try {
                        for (List<String> cmd : distro.nodeInstallSteps()) {
                            runInContainer(cmd, 69, 71);
                        }
                        nodeOk = NodeRuntime.isSupported(rootfs);
                    } catch (Exception e) {
                        if (cancelled) throw e;
                        log("Alpine nodejs/npm 安装失败（第 " + attempt + " 次）: " + e.getMessage());
                    }
                }
                if (!nodeOk) {
                    throw new IOException("Alpine nodejs/npm 未就绪或不满足 " + NodeRuntime.REQUIRED_RANGE_TEXT);
                }
            } else {
                log("Alpine apk Node.js 已满足版本要求，跳过");
            }

            // 4b. 编译工具链：0.4.0 核心运行库不依赖 node-pty 现场编译，失败只记警告不阻断 dsh 安装
            if (!new File(rootfs, "usr/bin/g++").isFile()) {
                stage("安装编译工具链（可选）", 74);
                boolean toolchainOk = false;
                for (int attempt = 1; attempt <= 2 && !toolchainOk && !cancelled; attempt++) {
                    try {
                        if (distro.isApt()) killStaleAptProcesses();
                        List<List<String>> steps = distro.toolchainInstallSteps();
                        for (int i = 0; i < steps.size(); i++) {
                            runInContainer(steps.get(i), 74 + i, 82);
                            checkCancelled();
                        }
                        toolchainOk = new File(rootfs, "usr/bin/g++").isFile();
                    } catch (Exception e) {
                        if (cancelled) throw e;
                        log("编译工具链安装失败（第 " + attempt + " 次）: " + e.getMessage());
                    }
                }
                if (!toolchainOk) {
                    log("⚠ 编译工具链安装失败，仅记警告继续：dsh 0.4.0 核心运行不依赖 node-gyp 现场编译。");
                }
            } else {
                log("编译工具链已存在，跳过");
            }

            // 5. 容器内安装并对齐 dsh 版本到覆盖层目标版本；bin 任一常见路径存在且版本一致才算就绪
            File overlayDir = extractHarnessOverlay();
            String targetVersion = HarnessOverlay.targetVersion(overlayDir);
            String spec = "@deepseek-ai/dsh@" + targetVersion;
            String installedVersion = HarnessOverlay.installedHarnessVersion(rootfs);
            String dshBin = NodeRuntime.dshBin(rootfs);
            if (dshBin == null || !targetVersion.equals(installedVersion)) {
                if (dshBin != null) {
                    stage("对齐 DeepSeek Harness 版本", 83);
                    log("容器内 dsh " + installedVersion + " ≠ 目标 " + targetVersion + "，重装对齐");
                } else {
                    stage("安装 DeepSeek Harness", 83);
                    log("未找到 dsh bin，安装目标版本 " + targetVersion);
                }
                String[] scopeRoots = {
                        "opt/node/lib/node_modules/@deepseek-ai",
                        "usr/local/lib/node_modules/@deepseek-ai",
                        "usr/lib/node_modules/@deepseek-ai",
                };
                for (String scope : scopeRoots) {
                    File scopeDir = new File(rootfs, scope);
                    File[] stale = scopeDir.listFiles();
                    if (stale != null) {
                        for (File f : stale) {
                            if (f.getName().equals("dsh") || f.getName().startsWith(".dsh-")) {
                                deleteRecursively(f);
                            }
                        }
                    }
                }
                String npmBin = NodeRuntime.npmBin(rootfs);
                runInContainer(Arrays.asList(npmBin, "config", "set", "registry",
                        prefs.getNpmRegistry()), 83, 85);
                checkCancelled();
                runInContainer(Arrays.asList(npmBin, "install", "-g", spec), 85, 96);
            } else {
                log("dsh 已安装且版本一致（" + installedVersion + "），跳过");
            }

            // 5a. 用本仓库构建的补丁包覆盖 npm 装好的同名包（按版本 + sha256 校验）
            applyHarnessOverlay(rootfs, overlayDir);

            // 5b. 老容器残留 node-pty 兼容自检；dsh 0.4.0 已移除 node-pty，找不到时 needsFix=false
            if (NodePtyFixer.needsFix(rootfs)) {
                if (!new File(rootfs, "usr/bin/g++").isFile()) {
                    log("⚠ 无编译工具链，跳过残留 node-pty 编译（不阻断 dsh 启动）");
                } else {
                    stage("编译 node-pty 原生模块", 97);
                    log("检测到旧版 node-pty 缺少 pty.node，正在尝试重建…");
                    File installLog = new File(ProotRunner.baseDir(ctx), "install.log");
                    if (!NodePtyFixer.fix(ctx, installLog)) {
                        log("⚠ node-pty 重建未成功（仅记警告，继续安装流程）");
                    } else {
                        log("node-pty 原生模块就绪");
                    }
                }
            }

            checkCancelled();
            // 6. SSH 服务
            ensureSshServer(rootfs);
            checkCancelled();
            stage("完成", 100);
            prefs.setSetupDone(true);
            listener.onDone(true, null);
        } catch (Exception e) {
            String message = e.getMessage() == null ? e.toString() : e.getMessage();
            log("安装失败: " + message);
            listener.onDone(false, message);
        }
    }

    private static void writeDistroMarkers(File rootfs, DistroSpec distro) throws IOException {
        Files.write(new File(rootfs, distro.getDistroMarkerName()).toPath(),
                (distro.getId() + "\n").getBytes(StandardCharsets.UTF_8));
        Files.write(new File(rootfs, distro.getRootfsReadyMarkerName()).toPath(),
                (distro.getId() + "\n").getBytes(StandardCharsets.UTF_8));
    }

    private static void writeDistroMarkersIfMissing(File rootfs, DistroSpec distro) throws IOException {
        File marker = new File(rootfs, distro.getDistroMarkerName());
        if (!marker.isFile()) {
            Files.write(marker.toPath(), (distro.getId() + "\n").getBytes(StandardCharsets.UTF_8));
        }
        File ready = new File(rootfs, distro.getRootfsReadyMarkerName());
        if (!ready.isFile()) {
            Files.write(ready.toPath(), (distro.getId() + "\n").getBytes(StandardCharsets.UTF_8));
        }
    }

    /**
     * 安装容器内 SSH 服务（幂等）：openssh-server。
     * host keys、/run/sshd、root 密码在每次启动 sshd 时确保（ProotRunner.startSshd）。
     */
    private void ensureSshServer(File rootfs) throws IOException, InterruptedException {
        if (ProotRunner.hasSshd(rootfs)) {
            log("SSH 服务已安装，跳过");
            return;
        }
        DistroSpec distro = DistroSpec.forId(prefs.getDistro());
        stage("安装 SSH 服务", 97);
        for (int attempt = 1; attempt <= 2 && !cancelled; attempt++) {
            try {
                if (distro.isApt()) killStaleAptProcesses();
                List<List<String>> steps = distro.opensshInstallSteps();
                for (int i = 0; i < steps.size(); i++) {
                    runInContainer(steps.get(i), 97, 99);
                    checkCancelled();
                }
                if (ProotRunner.hasSshd(rootfs)) return;
            } catch (Exception e) {
                if (cancelled) throw e;
                log("SSH 服务安装失败（第 " + attempt + " 次）: " + e.getMessage());
            }
        }
        log("⚠ SSH 服务安装失败，已跳过（不影响 Web 服务，服务启动时还会自动补装）");
    }

    /**
     * 服务启动前兜底（HarnessService 调用）：老容器没有 sshd 时联网补装，
     * 失败只影响 SSH，不影响 Web 服务。日志追加到 logFile。
     */
    public static void ensureSshServerInstalled(Context ctx, File logFile) {
        File rootfs = ProotRunner.rootfsDir(ctx);
        if (ProotRunner.hasSshd(rootfs)) return;
        BootstrapInstaller installer = new BootstrapInstaller(ctx, new Listener() {
            @Override
            public void onStage(String stage, int percent) {
                appendLog(logFile, "[ssh] " + stage);
            }

            @Override
            public void onLog(String line) {
                appendLog(logFile, "[ssh] " + line);
            }

            @Override
            public void onDone(boolean success, String error) {
            }
        });
        try {
            installer.ensureSshServer(rootfs);
            appendLog(logFile, ProotRunner.hasSshd(rootfs)
                    ? "[ssh] openssh-server 补装完成" : "[ssh] openssh-server 仍未找到");
        } catch (Exception e) {
            appendLog(logFile, "[ssh] 安装失败（不影响 Web 服务）: " + e.getMessage());
        }
    }

    private static void appendLog(File f, String line) {
        try {
            java.io.FileOutputStream out = new java.io.FileOutputStream(f, true);
            out.write((line + "\n").getBytes(java.nio.charset.StandardCharsets.UTF_8));
            out.close();
        } catch (Exception ignored) {
            // 日志写不进就算了，不影响主流程
        }
    }

        /** Fedora 官方源带 Anubis 反爬页，部分网络无法通过；换阿里云 baseurl 并保留原 GPG 校验与密钥。 */
    private static void writeFedoraRepositories(File rootfs) throws IOException {
        File repoDir = new File(rootfs, "etc/yum.repos.d");
        if (!repoDir.isDirectory()) return;
        File[] files = repoDir.listFiles((d, name) -> name.endsWith(".repo"));
        if (files == null) return;
        for (File f : files) {
            String text = new String(Files.readAllBytes(f.toPath()), StandardCharsets.UTF_8);
            StringBuilder out = new StringBuilder();
            String section = "";
            boolean changed = false;
            for (String line : text.split("\n", -1)) {
                String trimmed = line.trim();
                if (trimmed.startsWith("[") && trimmed.endsWith("]")) section = trimmed.substring(1, trimmed.length() - 1);
                if (trimmed.startsWith("metalink=")) {
                    if ("fedora".equals(section)) {
                        out.append("baseurl=https://mirrors.aliyun.com/fedora/releases/43/Everything/aarch64/os/\n");
                        changed = true;
                    } else if ("updates".equals(section)) {
                        out.append("baseurl=https://mirrors.aliyun.com/fedora/updates/43/Everything/aarch64/\n");
                        changed = true;
                    } else {
                        out.append(line).append('\n');
                    }
                    continue;
                }
                if (trimmed.startsWith("#baseurl=") && ("fedora".equals(section) || "updates".equals(section))) {
                    continue;
                }
                out.append(line).append('\n');
            }
            if (changed) {
                Files.write(f.toPath(), out.toString().getBytes(StandardCharsets.UTF_8));
            }
        }
    }

private static void writeAlpineRepositories(File rootfs) throws IOException {
        File apkDir = new File(rootfs, "etc/apk");
        if (!apkDir.isDirectory() && !apkDir.mkdirs()) {
            throw new IOException("无法创建 apk 配置目录: " + apkDir);
        }
        String repos = DistroSpec.ALPINE_MAIN_REPO + "\n" + DistroSpec.ALPINE_COMMUNITY_REPO + "\n";
        Files.write(new File(apkDir, "repositories").toPath(), repos.getBytes(StandardCharsets.UTF_8));
    }

    private void writeContainerConfig(File rootfs) throws IOException {
        DistroSpec distro = DistroSpec.forId(prefs.getDistro());
        File etc = new File(rootfs, "etc");
        //noinspection ResultOfMethodCallIgnored
        etc.mkdirs();
        File resolv = new File(etc, "resolv.conf");
        String dns = "nameserver 223.5.5.5\nnameserver 8.8.8.8\n";
        Files.write(resolv.toPath(), dns.getBytes(StandardCharsets.UTF_8));
        if (distro.isApt()) {
            // apt 源用 http：全新 ubuntu-base 尚无 CA 证书，完整性由 InRelease 签名校验
            File sources = new File(etc, "apt");
            //noinspection ResultOfMethodCallIgnored
            sources.mkdirs();
            String list = "deb http://mirrors.ustc.edu.cn/ubuntu-ports jammy main restricted universe multiverse\n"
                    + "deb http://mirrors.ustc.edu.cn/ubuntu-ports jammy-updates main restricted universe multiverse\n"
                    + "deb http://mirrors.ustc.edu.cn/ubuntu-ports jammy-security main restricted universe multiverse\n";
            Files.write(new File(sources, "sources.list").toPath(), list.getBytes(StandardCharsets.UTF_8));
        } else if (distro.isApk()) {
            // main 提供 nodejs 24.24.0，community 提供 npm 11.x，两个源缺一不可
            writeAlpineRepositories(rootfs);
        } else if (distro.isDnf()) {
            writeFedoraRepositories(rootfs);
        }
        //noinspection ResultOfMethodCallIgnored
        new File(rootfs, "mnt/sd").mkdirs();
        //noinspection ResultOfMethodCallIgnored
        new File(rootfs, "mnt/shared").mkdirs();
        //noinspection ResultOfMethodCallIgnored
        new File(rootfs, "root").mkdirs();
        WorkspaceEnv.configure(rootfs);
        try {
            android.system.Os.chmod(new File(rootfs, "usr/local/bin/xdg-user-dir").getAbsolutePath(), 0755);
        } catch (Exception ignored) {
        }
        log("已写入 resolv.conf、" + (distro.isApt() ? "apt 源" : distro.isApk() ? "apk main/community 源" : "Fedora 镜像源与网络配置")
                + "、挂载点与默认工作区/xdg-user-dir");
    }

    /** 在容器里执行命令，日志实时回调，并解析 npm 进度粗略推进百分比。 */
    private void runInContainer(List<String> inner, int pStart, int pEnd) throws IOException, InterruptedException {
        File logFile = new File(ProotRunner.baseDir(ctx), "install.log");
        ProcessBuilder pb = new ProcessBuilder(ProotRunner.buildCommand(ctx, inner));
        ProotRunner.applyEnv(ctx, pb);
        pb.redirectErrorStream(true);
        Process p = pb.start();
        long lastDot = 0;
        int shown = pStart;
        try (InputStream in = p.getInputStream();
             OutputStream lf = new FileOutputStream(logFile, true)) {
            byte[] buf = new byte[4096];
            StringBuilder line = new StringBuilder();
            int n;
            while ((n = in.read(buf)) != -1) {
                lf.write(buf, 0, n);
                lf.flush();
                for (int i = 0; i < n; i++) {
                    char c = (char) buf[i];
                    if (c == '\n' || c == '\r') {
                        if (line.length() > 0) {
                            log(line.toString());
                            line.setLength(0);
                        }
                    } else if (line.length() < 300) {
                        line.append(c);
                    }
                }
                long now = System.currentTimeMillis();
                if (now - lastDot > 2000 && shown < pEnd) {
                    shown++;
                    lastDot = now;
                    stage(null, shown);
                }
            }
        }
        int code = p.waitFor();
        if (code != 0) {
            throw new IOException("容器命令失败(" + code + "): " + inner);
        }
    }

    /**
     * 清理上次安装尝试残留的 apt-get/dpkg 进程。
     * App 被杀时容器里的 apt-get/dpkg 会变孤儿继续运行（含其 proot 宿主进程，
     * cmdline 里带 /usr/bin/apt-get 参数），长期持有 dpkg 锁。它们与 App 同 uid，
     * 可通过 /proc 找到并直接 kill。仅在 apt 步骤开始前调用——此时本次运行
     * 尚未启动任何 apt 进程，匹配到的必然是残留。
     */
    private void killStaleAptProcesses() {
        File[] entries = new File("/proc").listFiles();
        if (entries == null) return;
        int myUid = android.os.Process.myUid();
        int myPid = android.os.Process.myPid();
        boolean killed = false;
        for (File entry : entries) {
            int pid;
            try {
                pid = Integer.parseInt(entry.getName());
            } catch (NumberFormatException e) {
                continue; // 非 PID 目录
            }
            if (pid == myPid) continue;
            try {
                String status = readProcFile(new File(entry, "status"));
                if (status == null || parseUid(status) != myUid) continue;
                String cmdline = readProcFile(new File(entry, "cmdline"));
                if (cmdline == null) continue;
                if (cmdline.contains("apt-get") || cmdline.contains("/dpkg")
                        || cmdline.contains("unattended-upgrade")) {
                    log("清理残留的包管理进程 (pid " + pid + ")");
                    android.os.Process.killProcess(pid);
                    killed = true;
                }
            } catch (Exception ignored) {
                // 进程刚好退出等情况，忽略
            }
        }
        if (killed) {
            // 等进程退出、锁文件释放
            try {
                Thread.sleep(800);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
        }
    }

    /** 读 /proc 文本文件；cmdline 的 NUL 分隔符替换为空格。失败返回 null。 */
    private static String readProcFile(File f) {
        try (InputStream in = new FileInputStream(f)) {
            return new String(readAll(in), StandardCharsets.UTF_8).replace('\0', ' ');
        } catch (IOException e) {
            return null;
        }
    }

    /** 从 /proc/PID/status 解析真实 uid（"Uid:\t10081\t..."），失败返回 -1。 */
    private static int parseUid(String status) {
        for (String line : status.split("\n")) {
            if (line.startsWith("Uid:")) {
                String[] parts = line.trim().split("\\s+");
                if (parts.length >= 2) {
                    try {
                        return Integer.parseInt(parts[1]);
                    } catch (NumberFormatException e) {
                        return -1;
                    }
                }
            }
        }
        return -1;
    }

    // ---------- 下载 ----------

    private void download(String url, File dest, int pStart, int pEnd) throws IOException {
        checkCancelled();
        File tmp = new File(dest.getParentFile(), dest.getName() + ".part");
        HttpURLConnection conn = open(url);
        long total = conn.getContentLengthLong();
        try (InputStream in = new BufferedInputStream(conn.getInputStream());
             OutputStream out = new FileOutputStream(tmp)) {
            byte[] buf = new byte[64 * 1024];
            long done = 0;
            int n;
            long lastReport = 0;
            while ((n = in.read(buf)) != -1) {
                checkCancelled();
                out.write(buf, 0, n);
                done += n;
                long now = System.currentTimeMillis();
                if (now - lastReport > 500) {
                    lastReport = now;
                    int p = total > 0
                            ? pStart + (int) ((pEnd - pStart) * done / total)
                            : pStart;
                    stage(null, Math.min(p, pEnd));
                    log(String.format("已下载 %.1f MB", done / 1048576.0));
                }
            }
        } finally {
            conn.disconnect();
        }
        if (!tmp.renameTo(dest)) {
            throw new IOException("无法写入 " + dest);
        }
    }

    private HttpURLConnection open(String url) throws IOException {
        HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
        conn.setConnectTimeout(CONNECT_TIMEOUT);
        conn.setReadTimeout(READ_TIMEOUT);
        conn.setInstanceFollowRedirects(true);
        conn.setRequestProperty("User-Agent", "dsh-mobile/1.0");
        int code = conn.getResponseCode();
        if (code >= 400) {
            throw new IOException("HTTP " + code + ": " + url);
        }
        return conn;
    }

    private String fetchText(String url) throws IOException {
        HttpURLConnection conn = open(url);
        StringBuilder sb = new StringBuilder();
        try (InputStream in = conn.getInputStream()) {
            byte[] buf = new byte[8192];
            int n;
            while ((n = in.read(buf)) != -1) {
                sb.append(new String(buf, 0, n, StandardCharsets.UTF_8));
            }
        } finally {
            conn.disconnect();
        }
        return sb.toString();
    }

    /** 从 Termux 仓库列表解析最新的指定包 aarch64 deb。 */
    private String resolveTermuxDeb(String pool, String prefix) throws IOException {
        String html = fetchText(pool);
        // href 可能是相对文件名（packages.termux.dev）也可能是绝对路径
        // （mirrors.ustc.edu.cn 的 fancyindex），统一取最后的文件名部分
        Matcher m = Pattern.compile("href=\"(?:[^\"]*/)?(" + Pattern.quote(prefix) + "[^\"]+_aarch64\\.deb)\"")
                .matcher(html);
        String latest = null;
        while (m.find()) {
            latest = m.group(1);
        }
        if (latest == null) {
            throw new IOException("未找到 " + prefix + " aarch64 包");
        }
        return pool + latest;
    }

    /** 解析 Node latest-v24.x 最新 linux-arm64 包地址。 */
    private String resolveNodeUrl() throws IOException {
        String base = prefs.getNodeMirror();
        if (base.endsWith("/")) base = base.substring(0, base.length() - 1);
        String html = fetchText(base + "/" + NODE_SERIES + "/");
        Matcher m = Pattern.compile("(node-v24\\.\\d+\\.\\d+)-linux-arm64\\.tar\\.xz").matcher(html);
        String latest = null;
        while (m.find()) {
            latest = m.group(1);
        }
        if (latest == null) {
            throw new IOException("未找到 Node linux-arm64 包");
        }
        return base + "/" + NODE_SERIES + "/" + latest + "-linux-arm64.tar.xz";
    }

    // ---------- 解包 ----------

    /**
     * 解压 tar(.gz/.xz)。
     *
     * @param gz       true 表示 gzip，false 表示 xz
     * @param stripComps 剥掉的顶层目录层数
     */
    private void extractTar(File archive, File dest, boolean gz, int stripComps) throws IOException {
        RootfsExtractor.extract(archive, dest, stripComps, name -> checkCancelled());
    }

    /** deb = ar 包，取其中 data.tar.* 里的 bin/proot 与 libexec/proot/loader(32)。 */
    private void extractProotFromDeb(File deb, File destDir) throws IOException {
        try (ArArchiveInputStream ar = new ArArchiveInputStream(
                new BufferedInputStream(new FileInputStream(deb)))) {
            ArArchiveEntry e;
            byte[] dataTar = null;
            boolean xz = true;
            while ((e = ar.getNextEntry()) != null) {
                String name = e.getName();
                if (name.startsWith("data.tar")) {
                    xz = name.endsWith(".xz");
                    dataTar = readAll(ar);
                    break;
                }
            }
            if (dataTar == null) {
                throw new IOException("deb 中未找到 data.tar");
            }
            InputStream cis = xz
                    ? new XZCompressorInputStream(new java.io.ByteArrayInputStream(dataTar))
                    : new GzipCompressorInputStream(new java.io.ByteArrayInputStream(dataTar));
            int found = 0;
            try (TarArchiveInputStream tar = new TarArchiveInputStream(cis)) {
                TarArchiveEntry te;
                while ((te = tar.getNextEntry()) != null) {
                    String name = te.getName();
                    if (te.isDirectory()) continue;
                    String outName = null;
                    if (name.endsWith("/bin/proot")) {
                        outName = "proot";
                    } else if (name.endsWith("/libexec/proot/loader")) {
                        outName = "loader";
                    } else if (name.endsWith("/libexec/proot/loader32")) {
                        outName = "loader32";
                    }
                    if (outName == null) continue;
                    try (OutputStream fos = new FileOutputStream(new File(destDir, outName))) {
                        byte[] buf = new byte[64 * 1024];
                        int n;
                        while ((n = tar.read(buf)) != -1) {
                            fos.write(buf, 0, n);
                        }
                    }
                    found++;
                }
            }
            if (found == 0) {
                throw new IOException("deb 中未找到 proot 二进制");
            }
        }
    }

    /** 从 deb 提取其中的 .so 库到 libDir（符号链接复制为实体文件）。 */
    private void extractLibsFromDeb(File deb, File libDir) throws IOException {
        java.util.Map<String, byte[]> files = new java.util.HashMap<>();
        java.util.Map<String, String> symlinks = new java.util.HashMap<>();
        try (ArArchiveInputStream ar = new ArArchiveInputStream(
                new BufferedInputStream(new FileInputStream(deb)))) {
            ArArchiveEntry e;
            byte[] dataTar = null;
            boolean xz = true;
            while ((e = ar.getNextEntry()) != null) {
                String name = e.getName();
                if (name.startsWith("data.tar")) {
                    xz = name.endsWith(".xz");
                    dataTar = readAll(ar);
                    break;
                }
            }
            if (dataTar == null) {
                throw new IOException("deb 中未找到 data.tar");
            }
            InputStream cis = xz
                    ? new XZCompressorInputStream(new java.io.ByteArrayInputStream(dataTar))
                    : new GzipCompressorInputStream(new java.io.ByteArrayInputStream(dataTar));
            try (TarArchiveInputStream tar = new TarArchiveInputStream(cis)) {
                TarArchiveEntry te;
                while ((te = tar.getNextEntry()) != null) {
                    String name = te.getName();
                    String base = name.substring(name.lastIndexOf('/') + 1);
                    if (!base.contains(".so")) continue;
                    if (te.isSymbolicLink()) {
                        String tgt = te.getLinkName();
                        symlinks.put(base, tgt.substring(tgt.lastIndexOf('/') + 1));
                    } else if (!te.isDirectory()) {
                        // TarArchiveInputStream 读到当前条目末尾即返回 -1
                        files.put(base, readAll(tar));
                    }
                }
            }
        }
        if (files.isEmpty()) {
            throw new IOException("deb 中未找到 .so 库");
        }
        for (java.util.Map.Entry<String, byte[]> en : files.entrySet()) {
            File out = new File(libDir, en.getKey());
            try (OutputStream fos = new FileOutputStream(out)) {
                fos.write(en.getValue());
            }
        }
        // 符号链接（如 libtalloc.so.2 -> libtalloc.so.2.4.3）复制为实体文件
        for (java.util.Map.Entry<String, String> en : symlinks.entrySet()) {
            byte[] target = files.get(en.getValue());
            if (target != null && !files.containsKey(en.getKey())) {
                File out = new File(libDir, en.getKey());
                try (OutputStream fos = new FileOutputStream(out)) {
                    fos.write(target);
                }
            }
        }
        log("已提取库: " + files.keySet());
    }

    /** InputStream.readAllBytes 需要 API 33+，minSdk 26 用手动读。 */
    private static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream out = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[64 * 1024];
        int n;
        while ((n = in.read(buf)) != -1) {
            out.write(buf, 0, n);
        }
        return out.toByteArray();
    }

    /**
     * 读取 64 位小端 ELF 程序头里的最大 p_align，用于判断二进制能否在
     * 16KB 页内核（部分 Android 15/16 设备）上 exec。读不出返回 -1。
     */
    static long elfMaxAlign(File f) {
        try (java.io.RandomAccessFile raf = new java.io.RandomAccessFile(f, "r")) {
            byte[] ident = new byte[6];
            raf.readFully(ident);
            if (ident[0] != 0x7F || ident[1] != 'E' || ident[2] != 'L' || ident[3] != 'F'
                    || ident[4] != 2 /* 64 位 */ || ident[5] != 1 /* 小端 */) {
                return -1;
            }
            long phoff = readLeLong(raf, 0x20);
            int phentsize = readLeShort(raf, 0x36);
            int phnum = readLeShort(raf, 0x38);
            long max = 0;
            for (int i = 0; i < phnum; i++) {
                long align = readLeLong(raf, phoff + (long) i * phentsize + 0x30);
                if (align > max) max = align;
            }
            return max;
        } catch (Exception e) {
            return -1;
        }
    }

    private static long readLeLong(java.io.RandomAccessFile raf, long off) throws IOException {
        raf.seek(off);
        long v = 0;
        for (int i = 0; i < 8; i++) {
            v |= ((long) raf.read() & 0xFF) << (8 * i);
        }
        return v;
    }

    private static int readLeShort(java.io.RandomAccessFile raf, long off) throws IOException {
        raf.seek(off);
        return (raf.read() & 0xFF) | ((raf.read() & 0xFF) << 8);
    }

    static void deleteRecursively(File f) {
        if (f == null || !f.exists()) return;
        if (f.isDirectory()) {
            File[] kids = f.listFiles();
            if (kids != null) {
                for (File k : kids) deleteRecursively(k);
            }
        }
        //noinspection ResultOfMethodCallIgnored
        f.delete();
    }
}
