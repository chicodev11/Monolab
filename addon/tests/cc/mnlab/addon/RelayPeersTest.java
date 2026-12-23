package cc.mnlab.addon;

import java.nio.file.Files;
import java.nio.file.Path;

public final class RelayPeersTest {
    public static void main(String[] args) throws Exception {
        Path folder = Files.createTempDirectory("monolab-peers");
        Path file = folder.resolve("relay-ips.json");
        RelayPeers peers = new RelayPeers(folder);
        same(null, peers.realAddress("127.70.1.2"));
        Files.writeString(file, "{\"127.70.1.2\":\"203.0.113.7\",\"127.70.1.3\":\"not an address\"}");
        same("203.0.113.7", peers.realAddress("127.70.1.2"));
        same(null, peers.realAddress("127.70.1.3"));
        same(null, peers.realAddress("127.0.0.1"));
        same(null, peers.realAddress("198.51.100.4"));
        Files.writeString(file, "{\"127.70.1.2\":\"203.0.113.7\",\"127.70.1.4\":\"2001:db8::1\"}");
        same("2001:db8::1", peers.realAddress("127.70.1.4"));
        Files.delete(file);
        Files.delete(folder);
        System.out.println("RelayPeersTest passed");
    }

    private static void same(String wanted, String got) {
        if (!java.util.Objects.equals(wanted, got)) throw new AssertionError("wanted " + wanted + ", got " + got);
    }
}
