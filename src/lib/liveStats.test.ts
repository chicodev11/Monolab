import { afterEach, describe, expect, it, vi } from "vitest";
import { clearStats, readStats, setLoads, setSeats, watchStats } from "./liveStats";

const load = (cpuPercent: number) => ({ cpuPercent, memoryMib: 100, diskFreeMib: 1, diskTotalMib: 2 });

afterEach(clearStats);

describe("live stats", () => {
  it("tells no one when the numbers stay the same", () => {
    setLoads({ a: load(1) });
    const tell = vi.fn();
    const stop = watchStats(tell);
    setLoads({ a: load(1) });
    clearStats();
    clearStats();
    expect(tell).toHaveBeenCalledTimes(1);
    stop();
    setLoads({ a: load(2) });
    expect(tell).toHaveBeenCalledTimes(1);
  });

  it("keeps the same object for a server that didn't change", () => {
    setLoads({ a: load(1), b: load(2) });
    const before = readStats().loads.a;
    setLoads({ a: load(1), b: load(3) });
    expect(readStats().loads.a).toBe(before);
    expect(readStats().loads.b.cpuPercent).toBe(3);
  });

  it("forgets a server that is gone", () => {
    setLoads({ a: load(1), b: load(2) });
    setLoads({ b: load(2) });
    setSeats({});
    expect(Object.keys(readStats().loads)).toEqual(["b"]);
  });
});
