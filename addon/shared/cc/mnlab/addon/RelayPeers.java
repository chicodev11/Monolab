package cc.mnlab.addon;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.FileTime;
import java.util.Map;

final class RelayPeers {
    private final Path file;
    private FileTime read;
    private long size;
    private Map<?, ?> known = Map.of();

    RelayPeers(Path folder) {
        file = folder.resolve("relay-ips.json");
    }

    synchronized String realAddress(String from) {
        if (from == null || !from.startsWith("127.") || from.equals("127.0.0.1")) return null;
        try {
            FileTime now = Files.getLastModifiedTime(file);
            long length = Files.size(file);
            if (!now.equals(read) || length != size) {
                if (!(MiniJson.parse(Files.readString(file)) instanceof Map<?, ?> map)) return null;
                known = map;
                read = now;
                size = length;
            }
        } catch (IOException | RuntimeException missing) {
            return null;
        }
        return known.get(from) instanceof String real && real.matches("[0-9a-fA-F.:]{2,45}") ? real : null;
    }
}
