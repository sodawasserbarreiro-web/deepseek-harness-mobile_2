package com.dshmobile.app;

import java.util.List;
import java.util.Map;

/** 从 GitHub release JSON 中挑选可用的 APK 下载链接（纯 java.*，可离线 javac 测试）。 */
public final class ReleaseAssetPicker {
    public static final String LATEST_RELEASE_URL =
            "https://github.com/Ajwyunsx/deepseek-harness-mobile/releases/latest";
    public static final String FIXED_ASSET_NAME = "dsh-mobile.apk";

    public static final class Release {
        public final String tagName;
        public final String body;
        public final String htmlUrl;
        public final String downloadUrl;

        Release(String tagName, String body, String htmlUrl, String downloadUrl) {
            this.tagName = tagName;
            this.body = body;
            this.htmlUrl = htmlUrl;
            this.downloadUrl = downloadUrl;
        }
    }

    private ReleaseAssetPicker() {
    }

    public static Release parseRelease(String releaseJson) {
        Map<String, Object> root;
        try {
            root = MiniJson.asObject(MiniJson.parse(releaseJson));
        } catch (Exception e) {
            root = null;
        }
        if (root == null) {
            return new Release("", "", LATEST_RELEASE_URL, LATEST_RELEASE_URL);
        }
        String tag = nonEmpty(MiniJson.string(root, "tag_name"));
        String body = nonEmpty(MiniJson.string(root, "body"));
        String html = nonEmpty(MiniJson.string(root, "html_url"));
        String htmlOrFallback = html != null ? html : LATEST_RELEASE_URL;

        List<Object> assets = MiniJson.asArray(root.get("assets"));
        String exact = null;
        String prefixedApk = null;
        String anyApk = null;
        if (assets != null) {
            for (Object item : assets) {
                Map<String, Object> asset = MiniJson.asObject(item);
                if (asset == null) continue;
                String name = MiniJson.string(asset, "name");
                String url = nonEmpty(MiniJson.string(asset, "browser_download_url"));
                if (name == null || url == null) continue;
                if (FIXED_ASSET_NAME.equals(name) && exact == null) exact = url;
                String lower = name.toLowerCase(java.util.Locale.ROOT);
                if (lower.endsWith(".apk")) {
                    if (name.startsWith("dsh-mobile-") && prefixedApk == null) prefixedApk = url;
                    if (anyApk == null) anyApk = url;
                }
            }
        }
        String download = exact != null ? exact
                : prefixedApk != null ? prefixedApk
                : anyApk != null ? anyApk
                : htmlOrFallback;
        return new Release(tag != null ? tag : "", body != null ? body : "", htmlOrFallback, download);
    }

    public static String pickDownloadUrl(String releaseJson) {
        String url = parseRelease(releaseJson).downloadUrl;
        return url != null && !url.isEmpty() ? url : LATEST_RELEASE_URL;
    }

    private static String nonEmpty(String s) {
        return s == null || s.trim().isEmpty() ? null : s.trim();
    }
}
