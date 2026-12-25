package cc.mnlab.addon;

import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;

final class StudioMarkupTest {
    private static int failed;

    private static void same(String what, Object seen, Object wanted) {
        if (!wanted.equals(seen)) {
            failed++;
            System.err.println("FAILED " + what + "\n  wanted " + wanted + "\n  seen   " + seen);
        }
    }

    private static String say(String text) {
        StringBuilder out = new StringBuilder();
        for (StudioMarkup.Piece one : StudioMarkup.parse(text, Set.of("message"))) {
            StudioMarkup.Look look = one.look();
            out.append(one.kind() == StudioMarkup.Kind.TEXT ? "" : one.kind() + ":").append(one.text());
            if (look.color() != null) {
                out.append('#').append(String.format("%06x", look.color()));
            }
            out.append(Boolean.TRUE.equals(look.bold()) ? "+b" : Boolean.FALSE.equals(look.bold()) ? "-b" : "");
            out.append(look.click() == null ? "" : "(" + look.click() + "=" + look.clickValue() + ")");
            out.append(look.hover() == null ? "" : "{" + look.hover().get(0).text() + "}");
            out.append('|');
        }
        return out.toString();
    }

    public static void main(String[] args) throws Exception {
        same("colors nest and close", say("<red>a<bold>b</bold>c</red>d"), "a#ff5555|b#ff5555+b|c#ff5555|d|");
        same("hex and aliases", say("<#12ab34>x<b>y<!b>z"), "x#12ab34|y#12ab34+b|z#12ab34-b|");
        same("reset ends everything", say("<gold><b>a<reset>b"), "a#ffaa00+b|b|");
        same("unknown tags stay", say("a <b2> 1 < 2 </red>"), "a <b2> 1 < 2 </red>|");
        same("escapes", say("\\<red>x"), "<red>x|");
        same("escape round trip", say("<red>" + StudioMarkup.escape("<bold>\\ hi")), "<bold>\\ hi#ff5555|");
        same("slots keep the look", say("<gray><message> !"), "SLOT:message#aaaaaa| !#aaaaaa|");
        same("click and hover", say("<click:open_url:'https://a.b/c'><hover:show_text:'<red>it\\'s'>go"), "go(open_url=https://a.b/c){it's}|");
        same("command keeps colons", say("<click:run_command:/give @s minecraft:stone>go"), "go(run_command=/give @s minecraft:stone)|");
        same("gradient", say("<gradient:#000000:#0000ff>abc"), "a#000000|b#000080|c#0000ff|");
        same("color inside gradient", say("<gradient:#000000:#0000ff>a<red>b</red>c"), "a#000000|b#ff5555|c#0000ff|");
        same("rainbow", say("<rainbow>abc"), "a#ff0000|b#00ff00|c#0000ff|");
        same("newline", say("a<newline>b<br>c"), "a\nb\nc|");

        Path root = Files.createTempDirectory("monolab-vars");
        UUID who = UUID.randomUUID();
        StudioVars vars = new StudioVars(root, (text, error) -> {
            throw new IllegalStateException(text, error);
        });
        vars.change("coins", "player", who, "add", "5");
        vars.change("coins", "player", who, "subtract", "2");
        vars.change("motto", "server", null, "set", "hi \"you\"");
        same("variables fill in", vars.fill("<red><pvar:coins> <var:motto> <var:none> <player>", who), "<red>3 hi \"you\" 0 <player>");
        vars.save();
        StudioVars again = new StudioVars(root, (text, error) -> {
            throw new IllegalStateException(text, error);
        });
        same("variables survive a restart", again.fill("<pvar:coins> <var:motto>", who), "3 hi \"you\"");
        same("compare", List.of(StudioData.compare(3.0, ">=", "3"), StudioData.compare("Red", "=", "red"), StudioData.compare(null, "!=", "x")), List.of(true, true, true));
        same("announcement schedule", StudioAnnouncements.schedule(Map.of()), "every");
        if (failed > 0) {
            throw new AssertionError(failed + " studio checks failed");
        }
        System.out.println("studio markup ok");
    }
}
