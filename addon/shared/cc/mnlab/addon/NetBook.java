package cc.mnlab.addon;

import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.LongAdder;

final class NetBook {
    static final int NOISY = 20;
    private static final int MOST = 2000;
    private static final int SHOWN = 20;
    private static final int JOINS = 60;
    private static final int KEPT = 120;
    private static final long MINUTE = 60_000;

    record Row(String name, String ip, long ping, long in, long out) {}

    private record Join(String name, String ip, long at, boolean fresh) {}

    private record Last(String ip, long in, long out) {}

    private static final class Tally {
        private static final int PARTS = 12;
        private static final long PART = MINUTE / PARTS;
        private final int[] counts = new int[PARTS];
        private final long[] stamps = new long[PARTS];

        synchronized void add(long now) {
            long stamp = now / PART;
            int at = (int) (stamp % PARTS);
            if (stamps[at] != stamp) {
                stamps[at] = stamp;
                counts[at] = 0;
            }
            counts[at]++;
        }

        synchronized int sum(long now) {
            long stamp = now / PART;
            int all = 0;
            for (int at = 0; at < PARTS; at++) {
                if (stamp - stamps[at] < PARTS) {
                    all += counts[at];
                }
            }
            return all;
        }
    }

    private final LongAdder in = new LongAdder();
    private final LongAdder out = new LongAdder();
    private final Tally opened = new Tally();
    private final Map<String, Tally> visits = new ConcurrentHashMap<>();
    private final Map<String, Last> here = new ConcurrentHashMap<>();
    private final Set<String> known = new HashSet<>();
    private final Deque<Join> joins = new ArrayDeque<>();
    private final Deque<long[]> history = new ArrayDeque<>();
    private volatile Set<String> banned = Set.of();
    private long lastIn;
    private long lastOut;
    private long lastAt;

    void knows(String name) {
        known.add(name);
    }

    void banned(Set<String> now) {
        banned = now;
    }

    void received(long bytes) {
        in.add(bytes);
    }

    void sent(long bytes) {
        out.add(bytes);
    }

    boolean open(String ip, long now) {
        Tally visit = visits.get(ip);
        if (visit == null && visits.size() < MOST) {
            visit = visits.computeIfAbsent(ip, unseen -> new Tally());
        }
        if (visit != null) {
            visit.add(now);
            if (banned.contains(ip) && visit.sum(now) > NOISY) {
                return false;
            }
        }
        opened.add(now);
        return true;
    }

    private static long rate(long bytes, long millis) {
        return millis <= 0 ? 0 : Math.max(0, bytes) * 1000 / millis;
    }

    String second(long now, List<Row> rows) {
        long took = lastAt == 0 ? 0 : now - lastAt;
        long allIn = in.sum();
        long allOut = out.sum();
        long inRate = rate(allIn - lastIn, took);
        long outRate = rate(allOut - lastOut, took);
        lastIn = allIn;
        lastOut = allOut;
        if (took > 0) {
            history.addLast(new long[] {inRate, outRate});
            while (history.size() > KEPT) {
                history.removeFirst();
            }
        }
        StringBuilder players = new StringBuilder("[");
        Set<String> names = new HashSet<>();
        for (Row row : rows) {
            names.add(row.name());
            Last before = here.put(row.name(), new Last(row.ip(), row.in(), row.out()));
            if (before == null) {
                boolean fresh = known.add(row.name());
                if (lastAt != 0) {
                    joins.addLast(new Join(row.name(), row.ip(), now, fresh));
                }
            }
            boolean same = before != null && row.in() >= before.in() && row.out() >= before.out();
            if (players.length() > 1) {
                players.append(',');
            }
            players.append(new Json()
                    .put("name", row.name())
                    .put("ip", row.ip())
                    .put("ping", row.ping())
                    .put("in", same ? rate(row.in() - before.in(), took) : 0L)
                    .put("out", same ? rate(row.out() - before.out(), took) : 0L)
                    .end());
        }
        players.append(']');
        here.keySet().retainAll(names);
        while (!joins.isEmpty() && (joins.size() > JOINS || now - joins.peekFirst().at() > MINUTE)) {
            joins.removeFirst();
        }
        lastAt = now;
        return new Json()
                .put("at", now)
                .put("in", inRate)
                .put("out", outRate)
                .put("opened", (long) opened.sum(now))
                .raw("players", players.toString())
                .raw("joins", joins(now))
                .raw("visits", visits(now))
                .put("banned", banned.stream().sorted().limit(200).toList())
                .raw("history", history())
                .end();
    }

    private String joins(long now) {
        StringBuilder all = new StringBuilder("[");
        for (Join one : joins) {
            if (all.length() > 1) {
                all.append(',');
            }
            all.append(new Json()
                    .put("name", one.name())
                    .put("ip", one.ip())
                    .put("fresh", one.fresh())
                    .put("ago", (now - one.at()) / 1000)
                    .end());
        }
        return all.append(']').toString();
    }

    private String visits(long now) {
        record Count(String ip, int opened) {}
        List<Count> counts = new ArrayList<>();
        for (Map.Entry<String, Tally> one : visits.entrySet()) {
            int sum = one.getValue().sum(now);
            if (sum == 0) {
                visits.remove(one.getKey(), one.getValue());
            } else {
                counts.add(new Count(one.getKey(), sum));
            }
        }
        counts.sort(Comparator.comparingInt(Count::opened).reversed().thenComparing(Count::ip));
        Set<String> blocked = banned;
        StringBuilder all = new StringBuilder("{\"sources\":").append(counts.size()).append(",\"top\":[");
        boolean head = true;
        for (Count one : counts.subList(0, Math.min(SHOWN, counts.size()))) {
            if (!head) {
                all.append(',');
            }
            head = false;
            all.append(new Json()
                    .put("ip", one.ip())
                    .put("opened", (long) one.opened())
                    .put("blocked", blocked.contains(one.ip()))
                    .end());
        }
        return all.append("]}").toString();
    }

    private String history() {
        StringBuilder all = new StringBuilder("[");
        for (long[] one : history) {
            if (all.length() > 1) {
                all.append(',');
            }
            all.append('[').append(one[0]).append(',').append(one[1]).append(']');
        }
        return all.append(']').toString();
    }
}
