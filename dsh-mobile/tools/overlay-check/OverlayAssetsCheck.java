package com.dshmobile.app;

import android.content.Context;
import android.content.res.AssetManager;

import java.io.File;
import java.io.IOException;
import java.io.UncheckedIOException;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.stream.Stream;

public final class OverlayAssetsCheck {
    public static void main(String[] args) throws Exception {
        File source = new File(args[0]);
        File destination = new File(args[1]);
        Map<String, byte[]> assets = new HashMap<>();
        try (Stream<java.nio.file.Path> paths = Files.walk(source.toPath())) {
            paths.filter(Files::isRegularFile).forEach(path -> {
                String name = "harness-overlay/" + source.toPath().relativize(path).toString().replace(File.separatorChar, '/');
                try {
                    assets.put(name, Files.readAllBytes(path));
                } catch (IOException e) {
                    throw new UncheckedIOException(e);
                }
            });
        }

        List<String[]> rows = manifestRows(source);
        if (rows.isEmpty()) throw new AssertionError("manifest.tsv is empty");
        String[] first = rows.get(0);
        String assetDir = first[0].replaceFirst("^@", "").replace('/', '-');
        String version = Files.readString(new File(source, "harness-version.txt").toPath(),
                StandardCharsets.UTF_8).trim();
        if (!first[1].equals(version)) {
            throw new AssertionError("manifest version " + first[1] + " != harness-version " + version);
        }

        Context normal = contextWith(new AssetManager(assets));
        // 模拟上一次升级残留：旧包目录、同包陈旧文件都会混入，重复展开也不能留下
        File staleOldPkg = new File(destination, "stale-old-package/lib/stale-old.js");
        File staleSamePkg = new File(destination, assetDir + "/stale-leftover.js");
        write(staleOldPkg, "old version residue");
        write(staleSamePkg, "old file residue");

        HarnessOverlayAssets.extract(normal, destination);
        Map<String, String> firstSnapshot = snapshot(destination);
        HarnessOverlayAssets.extract(normal, destination);
        assertCleanAndComplete(source, destination, rows);
        if (!firstSnapshot.equals(snapshot(destination))) {
            throw new AssertionError("Repeated extraction is not byte-for-byte identical");
        }
        assertAbsent(staleOldPkg);
        assertAbsent(staleSamePkg);
        assertNoTempSiblings(destination);

        // 模拟部分 Android 设备的怪癖：文件 list() 返回 [""] / [] / 交替，目录 list() 混入 ""
        for (int mode = 1; mode <= 3; mode++) {
            File quirkyDest = new File(destination.getParentFile(), "quirky-" + mode);
            write(new File(quirkyDest, assetDir + "/stale.js"), "stale");
            Context quirky = contextWith(new AssetManager(assets, mode));
            HarnessOverlayAssets.extract(quirky, quirkyDest);
            Map<String, String> quirkyFirst = snapshot(quirkyDest);
            HarnessOverlayAssets.extract(quirky, quirkyDest);
            assertCleanAndComplete(source, quirkyDest, rows);
            if (!quirkyFirst.equals(snapshot(quirkyDest))) {
                throw new AssertionError("Quirky repeated extraction differs (mode " + mode + ")");
            }
            assertAbsent(new File(quirkyDest, assetDir + "/stale.js"));
            assertNoTempSiblings(quirkyDest);
        }

        // 缺清单声明文件的残缺资产：必须抛 IOException，且原 destination 不被污染
        Map<String, byte[]> broken = new HashMap<>(assets);
        String missingAsset = "harness-overlay/" + assetDir + "/" + first[2];
        if (!broken.containsKey(missingAsset)) {
            throw new AssertionError("Manifest file missing from assets: " + missingAsset);
        }
        broken.remove(missingAsset);
        File guarded = new File(destination.getParentFile(), "guarded");
        write(new File(guarded, "keep.txt"), "previous good overlay");
        Context brokenContext = contextWith(new AssetManager(broken, 3));
        boolean threw = false;
        try {
            HarnessOverlayAssets.extract(brokenContext, guarded);
        } catch (IOException expected) {
            threw = expected.getMessage() != null && !expected.getMessage().isEmpty();
        }
        if (!threw) throw new AssertionError("Incomplete overlay did not throw IOException");
        if (!new File(guarded, "keep.txt").isFile() || new File(guarded, "manifest.tsv").exists()) {
            throw new AssertionError("Failed extraction polluted or deleted previous destination");
        }
        assertNoTempSiblings(guarded);

        Map<String, byte[]> noVersion = new HashMap<>(assets);
        noVersion.remove("harness-overlay/harness-version.txt");
        File noVersionDest = new File(destination.getParentFile(), "no-version");
        boolean noVersionThrew = false;
        try {
            HarnessOverlayAssets.extract(contextWith(new AssetManager(noVersion, 1)), noVersionDest);
        } catch (IOException expected) {
            noVersionThrew = true;
        }
        if (!noVersionThrew || noVersionDest.exists()) {
            throw new AssertionError("Missing harness-version.txt must fail cleanly");
        }

        // 空资产目录同样必须抛错
        File emptyDest = new File(destination.getParentFile(), "from-empty");
        boolean emptyThrew = false;
        try {
            HarnessOverlayAssets.extract(contextWith(new AssetManager(new HashMap<>())), emptyDest);
        } catch (IOException expected) {
            emptyThrew = true;
        }
        if (!emptyThrew || emptyDest.exists()) {
            throw new AssertionError("Empty assets must fail without creating destination");
        }

        System.out.println("OVERLAY_ASSETS_EXTRACT=true");
    }

    private static Context contextWith(final AssetManager manager) {
        return new Context() {
            @Override
            public AssetManager getAssets() {
                return manager;
            }
        };
    }

    private static List<String[]> manifestRows(File source) throws IOException {
        List<String[]> rows = new ArrayList<>();
        for (String line : Files.readAllLines(new File(source, "manifest.tsv").toPath(),
                StandardCharsets.UTF_8)) {
            String trimmed = line.trim();
            if (trimmed.isEmpty() || trimmed.startsWith("#")) continue;
            String[] parts = trimmed.split("\t");
            if (parts.length == 4) rows.add(parts);
        }
        return rows;
    }

    private static void assertCleanAndComplete(File source, File destination, List<String[]> rows)
            throws Exception {
        assertSame(source, destination, "manifest.tsv");
        assertSame(source, destination, "harness-version.txt");
        for (String[] row : rows) {
            String dir = row[0].replaceFirst("^@", "").replace('/', '-');
            assertSame(source, destination, dir + "/" + row[2]);
        }
    }

    private static void assertSame(File source, File destination, String path) throws IOException {
        File expected = new File(source, path.replace('/', File.separatorChar));
        File actual = new File(destination, path.replace('/', File.separatorChar));
        if (!actual.isFile() || !java.util.Arrays.equals(Files.readAllBytes(expected.toPath()), Files.readAllBytes(actual.toPath()))) {
            throw new AssertionError("Extracted asset differs: " + path);
        }
    }

    private static void assertAbsent(File f) {
        if (f.exists()) throw new AssertionError("Stale file survived clean extract: " + f);
    }

    private static void assertNoTempSiblings(File destination) {
        File parent = destination.getParentFile();
        File[] leftovers = parent.listFiles((dir, name) ->
                name.startsWith(destination.getName() + ".tmp-"));
        if (leftovers != null && leftovers.length > 0) {
            throw new AssertionError("Temporary extract dir left behind: " + leftovers[0]);
        }
    }

    private static Map<String, String> snapshot(File root) throws Exception {
        Map<String, String> out = new java.util.TreeMap<>();
        try (Stream<java.nio.file.Path> paths = Files.walk(root.toPath())) {
            for (java.nio.file.Path p : (Iterable<java.nio.file.Path>) paths::iterator) {
                if (!Files.isRegularFile(p)) continue;
                String rel = root.toPath().relativize(p).toString().replace(File.separatorChar, '/');
                out.put(rel, sha256(Files.readAllBytes(p)));
            }
        }
        return out;
    }

    private static String sha256(byte[] data) throws Exception {
        byte[] hash = java.security.MessageDigest.getInstance("SHA-256").digest(data);
        StringBuilder sb = new StringBuilder();
        for (byte b : hash) sb.append(String.format("%02x", b));
        return sb.toString();
    }

    private static void write(File f, String content) throws IOException {
        File parent = f.getParentFile();
        if (!parent.isDirectory() && !parent.mkdirs()) throw new IOException("mkdir " + parent);
        Files.write(f.toPath(), content.getBytes(StandardCharsets.UTF_8));
    }
}
