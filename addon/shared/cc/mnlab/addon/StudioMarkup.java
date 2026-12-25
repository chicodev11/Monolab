package cc.mnlab.addon;

import java.util.ArrayList;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

final class StudioMarkup {
    enum Kind { TEXT, SLOT, TRANSLATE, KEYBIND }

    record Look(Integer color, Boolean bold, Boolean italic, Boolean underlined, Boolean strikethrough, Boolean obfuscated,
            String click, String clickValue, List<Piece> hover, String insertion) {
        static final Look NONE = new Look(null, null, null, null, null, null, null, null, null, null);

        private Look color(int next) {
            return new Look(next, bold, italic, underlined, strikethrough, obfuscated, click, clickValue, hover, insertion);
        }

        private Look mark(char which, Boolean on) {
            return new Look(color, which == 'b' ? on : bold, which == 'i' ? on : italic, which == 'u' ? on : underlined,
                    which == 's' ? on : strikethrough, which == 'o' ? on : obfuscated, click, clickValue, hover, insertion);
        }

        private Look clicks(String action, String value) {
            return new Look(color, bold, italic, underlined, strikethrough, obfuscated, action, value, hover, insertion);
        }

        private Look hovers(List<Piece> text) {
            return new Look(color, bold, italic, underlined, strikethrough, obfuscated, click, clickValue, text, insertion);
        }

        private Look inserts(String text) {
            return new Look(color, bold, italic, underlined, strikethrough, obfuscated, click, clickValue, hover, text);
        }
    }

    record Piece(Kind kind, String text, Look look) {}

    private static final Map<String, Integer> COLORS = Map.ofEntries(
            Map.entry("black", 0x000000), Map.entry("dark_blue", 0x0000AA), Map.entry("dark_green", 0x00AA00), Map.entry("dark_aqua", 0x00AAAA),
            Map.entry("dark_red", 0xAA0000), Map.entry("dark_purple", 0xAA00AA), Map.entry("gold", 0xFFAA00), Map.entry("gray", 0xAAAAAA),
            Map.entry("grey", 0xAAAAAA), Map.entry("dark_gray", 0x555555), Map.entry("dark_grey", 0x555555), Map.entry("blue", 0x5555FF),
            Map.entry("green", 0x55FF55), Map.entry("aqua", 0x55FFFF), Map.entry("red", 0xFF5555), Map.entry("light_purple", 0xFF55FF),
            Map.entry("yellow", 0xFFFF55), Map.entry("white", 0xFFFFFF));
    private static final Set<String> CLICKS = Set.of("run_command", "suggest_command", "open_url", "copy_to_clipboard", "change_page");
    private static final int MOST_DEPTH = 64;

    private static final class Node {
        final Node parent;
        final String name;
        final List<String> args;
        final boolean off;
        final List<Object> inside = new ArrayList<>();
        final int depth;

        Node(Node parent, String name, List<String> args, boolean off) {
            this.parent = parent;
            this.name = name;
            this.args = args;
            this.off = off;
            this.depth = parent == null ? 0 : parent.depth + 1;
        }
    }

    private static final class Sweep {
        final Node node;
        final int length;
        int at;

        Sweep(Node node, int length) {
            this.node = node;
            this.length = length;
        }
    }

    private StudioMarkup() {}

    static String escape(String text) {
        return text.replace("\\", "\\\\").replace("<", "\\<");
    }

    static List<Piece> parse(String text, Set<String> slots) {
        Node top = new Node(null, "", List.of(), false);
        Node now = top;
        StringBuilder plain = new StringBuilder();
        int at = 0;
        while (at < text.length()) {
            char one = text.charAt(at);
            if (one == '\\' && at + 1 < text.length() && (text.charAt(at + 1) == '<' || text.charAt(at + 1) == '\\')) {
                plain.append(text.charAt(at + 1));
                at += 2;
                continue;
            }
            int end = one == '<' ? close(text, at) : -1;
            if (end < 0) {
                plain.append(one);
                at++;
                continue;
            }
            Node next = tag(now, text.substring(at + 1, end), slots, plain);
            if (next == null) {
                plain.append(one);
                at++;
                continue;
            }
            now = next;
            at = end + 1;
        }
        flush(now, plain);
        List<Piece> out = new ArrayList<>();
        walk(top, Look.NONE, new ArrayList<>(), slots, out);
        return out;
    }

    private static void flush(Node into, StringBuilder plain) {
        if (plain.length() > 0) {
            into.inside.add(plain.toString());
            plain.setLength(0);
        }
    }

    private static int close(String text, int from) {
        char quote = 0;
        for (int at = from + 1; at < text.length(); at++) {
            char one = text.charAt(at);
            if (quote != 0) {
                if (one == '\\') {
                    at++;
                } else if (one == quote) {
                    quote = 0;
                }
            } else if ((one == '\'' || one == '"') && text.charAt(at - 1) == ':') {
                quote = one;
            } else if (one == '>') {
                return at;
            } else if (one == '<') {
                return -1;
            }
        }
        return -1;
    }

    private static List<String> split(String text) {
        List<String> out = new ArrayList<>();
        StringBuilder part = new StringBuilder();
        char quote = 0;
        for (int at = 0; at < text.length(); at++) {
            char one = text.charAt(at);
            if (quote != 0) {
                if (one == '\\' && at + 1 < text.length() && (text.charAt(at + 1) == quote || text.charAt(at + 1) == '\\')) {
                    part.append(text.charAt(++at));
                } else if (one == quote) {
                    quote = 0;
                } else {
                    part.append(one);
                }
            } else if ((one == '\'' || one == '"') && part.length() == 0 && at > 0 && text.charAt(at - 1) == ':') {
                quote = one;
            } else if (one == ':') {
                out.add(part.toString());
                part.setLength(0);
            } else {
                part.append(one);
            }
        }
        out.add(part.toString());
        return out;
    }

    private static Integer hex(String name) {
        Integer known = COLORS.get(name);
        if (known != null) {
            return known;
        }
        if (name.length() != 7 || name.charAt(0) != '#') {
            return null;
        }
        try {
            return Integer.parseInt(name.substring(1), 16);
        } catch (NumberFormatException bad) {
            return null;
        }
    }

    private static String known(String name) {
        return switch (name) {
            case "b" -> "bold";
            case "i", "em" -> "italic";
            case "u" -> "underlined";
            case "st" -> "strikethrough";
            case "obf" -> "obfuscated";
            case "c", "colour" -> "color";
            case "insert" -> "insertion";
            case "bold", "italic", "underlined", "strikethrough", "obfuscated", "color", "insertion", "gradient", "transition", "rainbow",
                    "click", "hover", "font" -> name;
            default -> hex(name) != null ? name : null;
        };
    }

    private static Node tag(Node now, String raw, Set<String> slots, StringBuilder plain) {
        boolean closing = raw.startsWith("/");
        boolean self = !closing && raw.endsWith("/");
        List<String> parts = split(closing ? raw.substring(1) : self ? raw.substring(0, raw.length() - 1) : raw);
        String name = parts.get(0).toLowerCase(Locale.ROOT);
        List<String> args = parts.subList(1, parts.size());
        if (closing) {
            String wanted = known(name);
            for (Node up = now; wanted != null && up.parent != null; up = up.parent) {
                if (up.name.equals(wanted)) {
                    flush(now, plain);
                    return up.parent;
                }
            }
            return null;
        }
        if (slots.contains(parts.get(0)) && args.isEmpty()) {
            flush(now, plain);
            now.inside.add(new Piece(Kind.SLOT, parts.get(0), Look.NONE));
            return now;
        }
        switch (name) {
            case "newline", "br" -> {
                plain.append('\n');
                return now;
            }
            case "reset" -> {
                flush(now, plain);
                while (now.parent != null) {
                    now = now.parent;
                }
                return now;
            }
            case "lang", "tr", "translate", "key" -> {
                if (args.isEmpty()) {
                    return null;
                }
                flush(now, plain);
                now.inside.add(new Piece(name.equals("key") ? Kind.KEYBIND : Kind.TRANSLATE, String.join(":", args), Look.NONE));
                return now;
            }
            default -> {
            }
        }
        boolean off = name.startsWith("!");
        String wanted = known(off ? name.substring(1) : name);
        if (wanted == null || now.depth >= MOST_DEPTH || off && !Set.of("bold", "italic", "underlined", "strikethrough", "obfuscated").contains(wanted)) {
            return null;
        }
        boolean fits = switch (wanted) {
            case "color" -> !args.isEmpty() && hex(args.get(0).toLowerCase(Locale.ROOT)) != null;
            case "click" -> args.size() >= 2 && CLICKS.contains(args.get(0).toLowerCase(Locale.ROOT));
            case "hover" -> args.size() >= 2 && args.get(0).equalsIgnoreCase("show_text");
            case "insertion" -> !args.isEmpty();
            default -> true;
        };
        if (!fits) {
            return null;
        }
        flush(now, plain);
        if (self) {
            return now;
        }
        Node next = new Node(now, wanted, List.copyOf(args), off || !args.isEmpty() && args.get(0).equals("false"));
        now.inside.add(next);
        return next;
    }

    private static int length(Node node) {
        int out = 0;
        for (Object one : node.inside) {
            if (one instanceof String text) {
                out += text.codePointCount(0, text.length());
            } else if (one instanceof Node inner) {
                out += length(inner);
            }
        }
        return out;
    }

    private static void walk(Node node, Look look, List<Sweep> sweeps, Set<String> slots, List<Piece> out) {
        for (Object one : node.inside) {
            if (one instanceof Piece slot) {
                out.add(new Piece(slot.kind(), slot.text(), look));
            } else if (one instanceof Node inner) {
                Look next = apply(inner, look, slots);
                boolean sweeping = inner.name.equals("gradient") || inner.name.equals("rainbow");
                boolean colored = next.color() != null && !next.color().equals(look.color()) || hex(inner.name) != null || inner.name.equals("color");
                List<Sweep> theirs = colored ? new ArrayList<>() : sweeps;
                if (sweeping) {
                    theirs = new ArrayList<>(sweeps);
                    theirs.add(new Sweep(inner, length(inner)));
                }
                walk(inner, next, theirs, slots, out);
                if (colored) {
                    int skipped = length(inner);
                    sweeps.forEach(sweep -> sweep.at += skipped);
                }
            } else if (one instanceof String text) {
                if (sweeps.isEmpty()) {
                    out.add(new Piece(Kind.TEXT, text, look));
                    continue;
                }
                Sweep top = sweeps.get(sweeps.size() - 1);
                text.codePoints().forEach(point -> {
                    out.add(new Piece(Kind.TEXT, Character.toString(point), look.color(shade(top))));
                    sweeps.forEach(sweep -> sweep.at++);
                });
            }
        }
    }

    private static Look apply(Node node, Look look, Set<String> slots) {
        return switch (node.name) {
            case "bold" -> look.mark('b', !node.off);
            case "italic" -> look.mark('i', !node.off);
            case "underlined" -> look.mark('u', !node.off);
            case "strikethrough" -> look.mark('s', !node.off);
            case "obfuscated" -> look.mark('o', !node.off);
            case "color" -> look.color(hex(node.args.get(0).toLowerCase(Locale.ROOT)));
            case "click" -> look.clicks(node.args.get(0).toLowerCase(Locale.ROOT), String.join(":", node.args.subList(1, node.args.size())));
            case "hover" -> look.hovers(parse(String.join(":", node.args.subList(1, node.args.size())), Set.of()));
            case "insertion" -> look.inserts(node.args.get(0));
            case "transition" -> look.color(blend(colors(node), phase(node)));
            case "gradient", "rainbow", "font" -> look;
            default -> look.color(hex(node.name));
        };
    }

    private static List<Integer> colors(Node node) {
        List<Integer> out = new ArrayList<>();
        for (String one : node.args) {
            Integer color = hex(one.toLowerCase(Locale.ROOT));
            if (color != null) {
                out.add(color);
            }
        }
        if (out.isEmpty()) {
            out.add(0xFFFFFF);
            out.add(0x000000);
        } else if (out.size() == 1) {
            out.add(out.get(0));
        }
        return out;
    }

    private static double phase(Node node) {
        Double read = node.args.isEmpty() ? null : StudioData.parse(node.args.get(node.args.size() - 1));
        return read == null ? 0 : Math.max(-1, Math.min(1, read));
    }

    private static int shade(Sweep sweep) {
        if (sweep.node.name.equals("rainbow")) {
            String given = sweep.node.args.isEmpty() ? "" : sweep.node.args.get(0);
            boolean back = given.startsWith("!");
            Double shift = StudioData.parse(back ? given.substring(1) : given);
            double way = (double) sweep.at / Math.max(1, sweep.length);
            return rainbow((back ? 1 - way : way) + (shift == null ? 0 : shift / 10));
        }
        double phase = phase(sweep.node);
        double way = (double) sweep.at / Math.max(1, sweep.length - 1);
        List<Integer> colors = colors(sweep.node);
        if (phase < 0) {
            colors = new ArrayList<>(colors);
            java.util.Collections.reverse(colors);
            phase += 1;
        }
        way += phase;
        return blend(colors, way > 1 ? 2 - way : way);
    }

    private static int blend(List<Integer> colors, double way) {
        double spot = Math.max(0, Math.min(1, Math.abs(way))) * (colors.size() - 1);
        int from = Math.min(colors.size() - 2, (int) spot);
        double part = spot - from;
        int a = colors.get(from);
        int b = colors.get(from + 1);
        int out = 0;
        for (int shift = 16; shift >= 0; shift -= 8) {
            int start = a >> shift & 255;
            int end = b >> shift & 255;
            out |= (int) Math.round(start + (end - start) * part) << shift;
        }
        return out;
    }

    private static int rainbow(double hue) {
        double six = (hue - Math.floor(hue)) * 6;
        int rise = (int) Math.round((six - Math.floor(six)) * 255);
        int fall = 255 - rise;
        return switch ((int) six) {
            case 0 -> 0xFF0000 | rise << 8;
            case 1 -> fall << 16 | 0x00FF00;
            case 2 -> 0x00FF00 | rise;
            case 3 -> fall << 8 | 0x0000FF;
            case 4 -> rise << 16 | 0x0000FF;
            default -> 0xFF0000 | fall;
        };
    }
}
