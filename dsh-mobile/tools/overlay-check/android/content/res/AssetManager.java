package android.content.res;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.TreeSet;

/**
 * Host stub for Android AssetManager. In quirky mode it reproduces ROM behavior:
 * files can report list() == [""] or list() == [], and directories may include
 * an empty child entry alongside real children.
 */
public final class AssetManager {
    private final Map<String, byte[]> assets;
    private final int fileListMode;

    public AssetManager(Map<String, byte[]> assets) {
        this(assets, 0);
    }

    public AssetManager(Map<String, byte[]> assets, int fileListMode) {
        this.assets = assets;
        this.fileListMode = fileListMode;
    }

    public InputStream open(String path) throws IOException {
        byte[] content = assets.get(path);
        if (content == null) throw new IOException("Asset not found: " + path);
        return new ByteArrayInputStream(content);
    }

    public String[] list(String path) throws IOException {
        String prefix = path + "/";
        Set<String> children = new TreeSet<>();
        for (String asset : assets.keySet()) {
            if (!asset.startsWith(prefix)) continue;
            String remainder = asset.substring(prefix.length());
            int slash = remainder.indexOf('/');
            children.add(slash < 0 ? remainder : remainder.substring(0, slash));
        }
        if (assets.containsKey(path)) {
            if (fileListMode == 1) return new String[]{""};
            if (fileListMode == 2) return new String[0];
            if (fileListMode == 3) return (path.hashCode() & 1) == 0 ? new String[]{""} : new String[0];
            return new String[0];
        }
        if (children.isEmpty()) throw new IOException("Asset directory not found: " + path);
        List<String> out = new ArrayList<>(children);
        if (fileListMode == 3) out.add("");
        return out.toArray(new String[0]);
    }
}
