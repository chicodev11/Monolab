import { describe, expect, it } from "vitest";
import { Playback, Track, bodyTurn, turn, type Mark } from "./motion";

const mark = (at: number, x: number, more: Partial<Mark> = {}): Mark => ({ at, x, y: 0, z: 0, yaw: 0, pitch: 0, ...more });

describe("Track", () => {
  it("moves at a steady pace however unevenly the marks arrived", () => {
    const track = new Track(mark(0, 0));
    for (let at = 1; at <= 6; at++) track.push(mark(at * 100, at * 0.43));
    for (let time = 0; time <= 580; time += 20) expect(track.at(time + 20).x - track.at(time).x).toBeCloseTo(0.086, 5);
  });

  it("never runs past a place where somebody stopped", () => {
    const track = new Track(mark(0, 0));
    [0.4, 0.8, 0.8, 0.8].forEach((x, at) => track.push(mark((at + 1) * 100, x)));
    for (let time = 0; time <= 500; time += 10) expect(track.at(time).x).toBeLessThanOrEqual(0.8 + 1e-9);
  });

  it("waits in place after a long silence instead of sliding", () => {
    const track = new Track(mark(0, 0));
    track.push(mark(5000, 0.4));
    expect(track.at(4700).x).toBe(0);
    expect(track.at(4950).x).toBeGreaterThan(0);
  });

  it("jumps on a teleport and turns the short way", () => {
    const track = new Track(mark(0, 0, { yaw: 170 }));
    track.push(mark(100, 0, { yaw: -170 }));
    expect(track.at(50).yaw).toBeCloseTo(180);
    track.push(mark(200, 500));
    expect(track.at(190).x).toBe(0);
    expect(track.at(200).x).toBe(500);
  });
});

describe("Playback", () => {
  it("is not shaken by late messages", () => {
    const play = new Playback(160);
    [0, 40, 5, 60, 10].forEach((late, at) => play.heard(at * 100, 1000 + at * 100 + late));
    expect(play.time(2000)).toBeCloseTo(840, 0);
  });

  it("settles just behind a steady feed and backs off when it gets shaky", () => {
    const play = new Playback(200);
    for (let at = 0; at < 200; at++) play.heard(at * 50, 1000 + at * 50 + (at % 3));
    expect(play.period).toBe(50);
    expect(play.delay).toBeLessThan(75);
    for (let at = 200; at < 300; at++) play.heard(at * 50, 1000 + at * 50 + (at % 4 ? 0 : 80));
    expect(play.delay).toBeGreaterThan(130);
  });

  it("never plays backwards while the delay grows", () => {
    const play = new Playback(60);
    let last = -Infinity;
    for (let at = 0; at < 200; at++) {
      play.heard(at * 50, 1000 + at * 50 + (at > 100 && at % 3 ? 90 : 0));
      const now = play.time(1000 + at * 50 + 90);
      expect(now).toBeGreaterThan(last);
      last = now;
    }
  });
});

describe("bodyTurn", () => {
  it("faces the way someone walks and leaves the head free", () => {
    let body = 0;
    for (let at = 0; at < 60; at++) body = bodyTurn(body, -40, 0.07, 0.07, 16, false);
    expect(turn(body, -45)).toBeCloseTo(0, 0);
  });

  it("keeps facing forward when walking backwards", () => {
    let body = 0;
    for (let at = 0; at < 60; at++) body = bodyTurn(body, 0, 0, -0.07, 16, false);
    expect(turn(body, 0)).toBeCloseTo(0, 0);
  });

  it("follows the head only past 50 degrees while standing", () => {
    expect(bodyTurn(0, 40, 0, 0, 16, false)).toBe(0);
    expect(bodyTurn(0, 80, 0, 0, 16, false)).toBeCloseTo(30);
  });
});
