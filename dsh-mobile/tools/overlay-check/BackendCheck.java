package com.dshmobile.app;

import java.io.File;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.List;
import java.util.Map;

/** 离线纯 JDK 后端回归断言，由 dsh-mobile/tools/verify-java-backend.mjs 编译运行。 */
public final class BackendCheck {

    private static int passed;

    public static void main(String[] args) throws Exception {
        File work = new File(args[0]);
        File ociArchive = new File(args[1]);
        File plainTarGz = new File(args[2]);
        File nodeTarXz = new File(args[3]);

        checkMiniJsonAndReleasePicker();
        checkDistroSpecs();
        checkWorkspaceEnv(new File(work, "workspace-rootfs"));
        checkRootfsExtraction(work, ociArchive, plainTarGz, nodeTarXz);

        System.out.println("BACKEND_CHECK_PASSED=" + passed);
    }

    private static void checkMiniJsonAndReleasePicker() {
        Object parsed = MiniJson.parse("{\"a\":[1,true,null,{\"s\":\"括号 } ] \\\" 中文 \\u4e2d\"}],\"n\":-12.5}");
        Map<String, Object> root = MiniJson.asObject(parsed);
        List<Object> arr = MiniJson.asArray(root.get("a"));
        check(arr != null && arr.size() == 4, "MiniJson 解析嵌套数组/转义/unicode");
        Map<String, Object> inner = MiniJson.asObject(arr.get(3));
        check("括号 } ] \" 中文 中".equals(MiniJson.string(inner, "s")), "MiniJson 字符串含嵌套括号不截断");

        String html = "https://github.com/Ajwyunsx/deepseek-harness-mobile/releases/tag/mobile-v1.0.44";
        String fixedUrl = "https://github.com/Ajwyunsx/deepseek-harness-mobile/releases/download/mobile-v1.0.44/dsh-mobile.apk";
        String versionedUrl = "https://github.com/Ajwyunsx/deepseek-harness-mobile/releases/download/mobile-v1.0.44/dsh-mobile-1.0.44.apk";
        String otherApkUrl = "https://example.com/files/other-1.0.44.apk";

        String jsonAll = "{\"tag_name\":\"mobile-v1.0.44\",\"html_url\":\"" + html
                + "\",\"body\":\"release { body } with \\\"quotes\\\"\\nline2\",\"assets\":["
                + "{\"name\":\"dsh-mobile-1.0.44.apk\",\"browser_download_url\":\"" + versionedUrl + "\"},"
                + "{\"name\":\"dsh-mobile.apk\",\"browser_download_url\":\"" + fixedUrl + "\"}]}";
        ReleaseAssetPicker.Release r1 = ReleaseAssetPicker.parseRelease(jsonAll);
        check(fixedUrl.equals(r1.downloadUrl) && fixedUrl.equals(ReleaseAssetPicker.pickDownloadUrl(jsonAll)),
                "#25 优先精确 dsh-mobile.apk browser_download_url");
        check("mobile-v1.0.44".equals(r1.tagName) && r1.body.contains("line2"), "#25 tag_name 与含嵌套括号的 body 解析");

        String jsonPrefixed = "{\"tag_name\":\"v1.0.44\",\"html_url\":\"" + html + "\",\"assets\":["
                + "{\"name\":\"random.apk\",\"browser_download_url\":\"" + otherApkUrl + "\"},"
                + "{\"name\":\"dsh-mobile-1.0.44.apk\",\"browser_download_url\":\"" + versionedUrl + "\"}]}";
        check(versionedUrl.equals(ReleaseAssetPicker.pickDownloadUrl(jsonPrefixed)),
                "#25 无固定名时优先 dsh-mobile- 前缀 APK");

        String jsonOther = "{\"tag_name\":\"v1.0.44\",\"html_url\":\"" + html + "\",\"assets\":["
                + "{\"name\":\"other.apk\",\"browser_download_url\":\"" + otherApkUrl + "\"}]}";
        check(otherApkUrl.equals(ReleaseAssetPicker.pickDownloadUrl(jsonOther)),
                "#25 其次任意 .apk 资产");

        String jsonHtmlOnly = "{\"tag_name\":\"v1.0.44\",\"html_url\":\"" + html
                + "\",\"assets\":[{\"name\":\"notes.txt\",\"browser_download_url\":\"https://example.com/n.txt\"}]}";
        check(html.equals(ReleaseAssetPicker.pickDownloadUrl(jsonHtmlOnly)),
                "#25 无 APK 资产时回退 release html_url");

        check(ReleaseAssetPicker.LATEST_RELEASE_URL.equals(ReleaseAssetPicker.pickDownloadUrl("{}")),
                "#25 无 html_url 时回退固定 latest release 页面常量");
        check(!ReleaseAssetPicker.pickDownloadUrl("not json").contains("/releases/latest/download/"),
                "#25 绝不返回 /releases/latest/download/ 硬编码地址");
    }

    private static void checkDistroSpecs() throws Exception {
        DistroSpec ubuntu = DistroSpec.forId("ubuntu");
        DistroSpec fedora = DistroSpec.forId("fedora");
        DistroSpec alpine = DistroSpec.forId("alpine");
        check(ubuntu == DistroSpec.forId(null) && ubuntu == DistroSpec.forId("bogus"),
                "DistroSpec 默认回退 ubuntu");
        check("https://mirrors.ustc.edu.cn/ubuntu-cdimage/ubuntu-base/releases/22.04/release/ubuntu-base-22.04.5-base-arm64.tar.gz"
                        .equals(ubuntu.getDefaultRootfsUrl()), "Ubuntu 默认 rootfs URL");
        check("https://mirrors.aliyun.com/fedora/releases/43/Container/aarch64/images/Fedora-Container-Base-Generic-43-1.6.aarch64.oci.tar.xz"
                        .equals(fedora.getDefaultRootfsUrl()), "Fedora OCI rootfs URL");
        check("https://mirrors.aliyun.com/alpine/v3.24/releases/aarch64/alpine-minirootfs-3.24.4-aarch64.tar.gz"
                        .equals(alpine.getDefaultRootfsUrl()), "Alpine 3.24 rootfs URL");
        check("Ubuntu 22.04".equals(ubuntu.getDisplayName()) && "Fedora 43".equals(fedora.getDisplayName())
                && "Alpine 3.24".equals(alpine.getDisplayName()), "三个发行版显示名称");

        check(ubuntu.isApt() && ubuntu.usesOfficialNodeTar()
                && "openssh-server".equals(ubuntu.getOpensshPackage()), "Ubuntu apt / 官方 Node / openssh 映射");
        List<List<String>> ubuntuSteps = ubuntu.toolchainInstallSteps();
        check(containsCommand(ubuntuSteps, "apt-get") && containsCommand(ubuntuSteps, "dpkg"),
                "Ubuntu 工具链含 apt-get update/install 与 dpkg --configure");

        check(fedora.isDnf() && fedora.usesOfficialNodeTar()
                && "openssh-server".equals(fedora.getOpensshPackage()), "Fedora dnf / 官方 Node / openssh-server 映射");
        List<List<String>> fedoraSteps = fedora.toolchainInstallSteps();
        check(fedoraSteps.size() == 1 && String.join(" ", fedoraSteps.get(0)).contains("command -v dnf")
                        && String.join(" ", fedoraSteps.get(0)).contains("dnf5")
                        && containsWord(fedoraSteps.get(0), "gcc-c++")
                        && containsWord(fedoraSteps.get(0), "git-core")
                        && !containsCommand(fedoraSteps, "apt-get") && !containsCommand(fedoraSteps, "dpkg"),
                "Fedora 工具链用 dnf/dnf5 + gcc-c++/git-core，绝不含 apt/dpkg");

        check(alpine.isApk() && !alpine.usesOfficialNodeTar(), "Alpine 跳过官方 glibc Node tar");
        List<List<String>> alpineNode = alpine.nodeInstallSteps();
        check(alpineNode.size() == 1
                        && String.join(" ", alpineNode.get(0)).contains(
                                "apk add --no-cache bash python3 make g++ git ca-certificates nodejs npm"),
                "Alpine apk add --no-cache bash python3 make g++ git ca-certificates nodejs npm 精确命令");
        List<List<String>> alpineTools = alpine.toolchainInstallSteps();
        check(alpineTools.size() == 1 && containsWord(alpineTools.get(0), "g++")
                        && containsWord(alpineTools.get(0), "python3") && containsWord(alpineTools.get(0), "git")
                        && containsWord(alpineTools.get(0), "ca-certificates")
                        && String.join(" ", alpineTools.get(0)).contains("--no-cache"),
                "Alpine 工具链 apk add --no-cache bash 依赖包");
        check("openssh-server".equals(alpine.getOpensshPackage())
                        && containsWord(alpine.opensshInstallSteps().get(0), "openssh-server"),
                "Alpine openssh 用 openssh-server 包");
        check("adduser -D -h /home/dsh -s /bin/sh dsh".equals(alpine.getUserAddCommand())
                        && "useradd -m -d /home/dsh -s /bin/bash dsh".equals(ubuntu.getUserAddCommand())
                        && "useradd -m -d /home/dsh -s /bin/bash dsh".equals(fedora.getUserAddCommand()),
                "Alpine adduser 与其它发行版 useradd 命令区分");
        check(DistroSpec.ALPINE_MAIN_REPO.equals("https://mirrors.aliyun.com/alpine/v3.24/main")
                        && DistroSpec.ALPINE_COMMUNITY_REPO.equals("https://mirrors.aliyun.com/alpine/v3.24/community"),
                "Alpine main + community 仓库 URL");
    }

    private static void checkWorkspaceEnv(File rootfs) throws Exception {
        WorkspaceEnv.configure(rootfs);
        File documents = new File(rootfs, "home/dsh/Documents");
        File defaultWs = new File(rootfs, "home/dsh/Documents/deepseek-harness");
        check(documents.isDirectory() && defaultWs.isDirectory(), "#22 创建 Documents 与默认 deepseek-harness 工作区目录");

        File script = new File(rootfs, "usr/local/bin/xdg-user-dir");
        String scriptText = new String(Files.readAllBytes(script.toPath()), StandardCharsets.UTF_8);
        check(WorkspaceEnv.XDG_USER_DIR_SCRIPT.equals(scriptText)
                        && scriptText.equals("#!/bin/sh\nif [ \"$1\" = \"DOCUMENTS\" ]; then echo /home/dsh/Documents; else echo /home/dsh; fi\n"),
                "#22 xdg-user-dir 脚本内容精确匹配");
        boolean posixExec = true;
        try {
            posixExec = Files.getPosixFilePermissions(script.toPath()).contains(
                    java.nio.file.attribute.PosixFilePermission.OTHERS_EXECUTE);
        } catch (Exception ignored) {
        }
        check(script.canExecute() && posixExec && (scriptText.length() > 0), "#22 xdg-user-dir 具备可执行权限");

        String homeDirs = new String(Files.readAllBytes(
                new File(rootfs, "home/dsh/.config/user-dirs.dirs").toPath()), StandardCharsets.UTF_8);
        String etcDirs = new String(Files.readAllBytes(
                new File(rootfs, "etc/xdg/user-dirs.dirs").toPath()), StandardCharsets.UTF_8);
        check(homeDirs.contains("XDG_DOCUMENTS_DIR=\"/home/dsh/Documents\"")
                        && etcDirs.contains("XDG_DOCUMENTS_DIR=\"/home/dsh/Documents\""),
                "#22 两处 user-dirs.dirs 均指向 /home/dsh/Documents");

        File keep = new File(defaultWs, "keep.txt");
        Files.write(keep.toPath(), "existing".getBytes(StandardCharsets.UTF_8));
        WorkspaceEnv.configure(rootfs);
        check(keep.isFile(), "#22 configure 幂等，重复执行不破坏已有工作区文件");
    }

    private static void checkRootfsExtraction(File work, File ociArchive, File plainTarGz, File nodeTarXz)
            throws Exception {
        File ociRootfs = new File(work, "oci-rootfs");
        RootfsExtractor.extract(ociArchive, ociRootfs);
        check(new File(ociRootfs, "bin/sh").isFile(), "#24 OCI rootfs 真实解出 bin/sh");
        check("fedora-layer1\n".equals(read(ociRootfs, "etc/release-name"))
                        && "layer2-ok\n".equals(read(ociRootfs, "etc/layer2.txt")),
                "#24 OCI 两层 layer 按顺序合并内容正确");
        check("v2-binary\n".equals(read(ociRootfs, "usr/bin/hello")), "#24 OCI 后层覆盖前层同名文件");
        check(!new File(ociRootfs, "etc/obsolete.txt").exists(), "#24 OCI whiteout .wh. 删除前层文件");
        check(Files.isSymbolicLink(new File(ociRootfs, "usr/bin/sh-link").toPath()), "#24 OCI 符号链接保留");
        File hard = new File(ociRootfs, "etc/release-copy");
        if (hard.exists()) {
            check("fedora-layer1\n".equals(read(ociRootfs, "etc/release-copy")), "#24 OCI 硬链接容错可读");
        } else {
            check(true, "#24 OCI 硬链接容错跳过不中断");
        }
        check(!new File(work, "evil-escape.txt").exists() && !new File(ociRootfs, "../../evil-escape.txt").exists(),
                "#24 tar 条目 .. 目录穿越被拦截");
        File[] tmpLeft = work.listFiles((dir, name) -> name.contains(".oci-tmp-"));
        check(tmpLeft == null || tmpLeft.length == 0, "#24 OCI 外层临时目录解完已清理");

        File plainRootfs = new File(work, "plain-rootfs");
        RootfsExtractor.extract(plainTarGz, plainRootfs);
        check("ubuntu-plain\n".equals(read(plainRootfs, "etc/os-release-test")), "#24 普通 tar.gz rootfs 解压正常");

        File nodeDir = new File(work, "node-strip");
        RootfsExtractor.extract(nodeTarXz, nodeDir, 1);
        check(new File(nodeDir, "bin/node").isFile(), "#24 官方 Node tar.xz stripComponents=1 解压正常");
    }

    private static String read(File root, String rel) throws Exception {
        return new String(Files.readAllBytes(new File(root, rel).toPath()), StandardCharsets.UTF_8);
    }

    private static boolean containsCommand(List<List<String>> steps, String needle) {
        for (List<String> cmd : steps) {
            String joined = String.join(" ", cmd);
            if (joined.contains(needle)) return true;
        }
        return false;
    }

    private static boolean containsWord(List<String> cmd, String needle) {
        for (String part : cmd) if (part.equals(needle)) return true;
        return false;
    }

    private static void check(boolean condition, String label) {
        if (!condition) throw new AssertionError("断言失败: " + label);
        passed++;
        System.out.println("  ✓ " + label);
    }
}
