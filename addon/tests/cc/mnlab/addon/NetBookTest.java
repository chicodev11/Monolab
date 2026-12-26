package cc.mnlab.addon;

import java.util.List;
import java.util.Map;
import java.util.Set;

final class NetBookTest {
    private NetBookTest() {}

    private static void check(boolean ok, String what) {
        if (!ok) {
            throw new AssertionError(what);
        }
    }

    private static Map<?, ?> read(String json) {
        return (Map<?, ?>) MiniJson.parse(json);
    }

    private static long number(Map<?, ?> from, String key) {
        return ((Number) from.get(key)).longValue();
    }

    private static List<?> list(Map<?, ?> from, String key) {
        return (List<?>) from.get(key);
    }

    public static void main(String[] args) {
        NetBook book = new NetBook();
        long now = 1_000_000_000L;
        book.knows("Old");
        book.second(now, List.of(new NetBook.Row("Here", "9.9.9.9", 20, 100, 100)));
        book.received(4000);
        book.sent(9000);
        Map<?, ?> got = read(book.second(now + 2000, List.of(
                new NetBook.Row("Here", "9.9.9.9", 20, 1100, 5100),
                new NetBook.Row("Old", "9.9.9.8", 30, 50, 50),
                new NetBook.Row("New", "9.9.9.7", 30, 50, 50))));
        check(number(got, "in") == 2000 && number(got, "out") == 4500, "total speed");
        Map<?, ?> first = (Map<?, ?>) list(got, "players").get(0);
        check(number(first, "in") == 500 && number(first, "out") == 2500, "player speed");
        check(list(got, "joins").size() == 2, "players already here are not joins");
        check(Boolean.FALSE.equals(((Map<?, ?>) list(got, "joins").get(0)).get("fresh")), "a known player is not new");
        check(Boolean.TRUE.equals(((Map<?, ?>) list(got, "joins").get(1)).get("fresh")), "an unknown player is new");
        check(list(got, "history").size() == 1, "one reading");

        for (int at = 0; at < 40; at++) {
            check(book.open("1.2.3.4", now + 3000), "nobody is turned away without a ban");
        }
        book.open("1.2.3.5", now + 3000);
        got = read(book.second(now + 4000, List.of()));
        Map<?, ?> visits = (Map<?, ?>) got.get("visits");
        check(number(got, "opened") == 41 && number(visits, "sources") == 2, "connections in a minute");
        check(number((Map<?, ?>) list(visits, "top").get(0), "opened") == 40, "busiest address first");

        book.banned(Set.of("1.2.3.4", "1.2.3.5"));
        check(!book.open("1.2.3.4", now + 5000), "a noisy banned address is turned away");
        check(book.open("1.2.3.5", now + 5000), "a quiet banned address still gets the ban message");

        got = read(book.second(now + 90_000, List.of()));
        check(list(got, "banned").equals(List.of("1.2.3.4", "1.2.3.5")), "blocked addresses stay listed");
        check(number(got, "opened") == 0 && list(got, "joins").isEmpty(), "a minute later it is quiet");
        check(number((Map<?, ?>) got.get("visits"), "sources") == 0, "old addresses are forgotten");

        for (int at = 0; at < 5000; at++) {
            book.open("10." + at / 250 + "." + at % 250 + ".1", now + 100_000);
        }
        got = read(book.second(now + 101_000, List.of()));
        check(number(got, "opened") == 5000 && number((Map<?, ?>) got.get("visits"), "sources") == 2000, "addresses are capped, the total is not");
        System.out.println("NetBookTest passed");
    }
}
