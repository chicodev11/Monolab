package cc.mnlab.addon;

import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class Wear {
    private static final Pattern KIND = Pattern.compile("^([a-z0-9_.-]+):([a-z0-9_./-]+?)_(helmet|chestplate|leggings|boots|horse_armor|nautilus_armor)$");
    private static final Pattern SAFE = Pattern.compile("[a-z0-9_.-]+:[a-z0-9_./-]+");

    private Wear() {}

    static String part(String item, String asset, int color, String pattern, String material) {
        String look = asset == null ? guess(item) : asset;
        if (look == null || !SAFE.matcher(look).matches()) {
            return "";
        }
        StringBuilder out = new StringBuilder(look);
        boolean trimmed = pattern != null && material != null && SAFE.matcher(pattern).matches() && SAFE.matcher(material).matches();
        if (color >= 0 || trimmed) {
            out.append('~').append(color < 0 ? "" : String.format("%06x", color & 0xffffff));
        }
        if (trimmed) {
            out.append('~').append(pattern).append('~').append(material);
        }
        return out.toString();
    }

    static String of(String... parts) {
        String all = String.join(",", parts);
        return all.length() < parts.length ? null : all;
    }

    private static String guess(String item) {
        if (item.equals("minecraft:elytra") || item.endsWith("_carpet") || item.endsWith("_harness")) {
            return item;
        }
        if (item.equals("minecraft:wolf_armor")) {
            return "minecraft:armadillo_scute";
        }
        Matcher found = KIND.matcher(item);
        if (!found.matches()) {
            return null;
        }
        String name = found.group(2);
        return found.group(1) + ":" + switch (name) {
            case "golden" -> "gold";
            case "turtle" -> "turtle_scute";
            default -> name;
        };
    }
}
