export type Pose = { x: number; y: number; z: number; yaw: number; pitch: number };
export type Mark = Pose & { at: number; sneak?: boolean; swing?: number; leap?: boolean };

const KEPT = 16;
const SOFT_MS = 150;
const PARTS = 12;
const STEP_MS = 100;
const REST_MS = 250;
const LEAP = 8;
const TICK_MS = 50;
const HEAD_REACH = 50;
const MOVING = 0.05;
const OFFSETS = 30;
const DRIFT_MS = 4;
const RESYNC_MS = 600;

export function turn(from: number, to: number) {
  return ((((to - from) % 360) + 540) % 360) - 180;
}

export class Track {
  private marks: Mark[] = [];

  constructor(first: Mark) {
    this.marks.push(first);
  }

  get last() {
    return this.marks[this.marks.length - 1];
  }

  push(mark: Mark) {
    const last = this.last;
    if (mark.at < last.at - RESYNC_MS * 5) {
      this.marks = [mark];
      return;
    }
    if (mark.at <= last.at) return;
    if (Math.hypot(mark.x - last.x, mark.y - last.y, mark.z - last.z) > LEAP) {
      this.marks.push({ ...mark, leap: true });
      return;
    }
    if (mark.at - last.at > REST_MS) {
      this.marks.push({ ...last, at: mark.at - STEP_MS });
    }
    this.marks.push(mark);
    if (this.marks.length > KEPT) this.marks.splice(0, this.marks.length - KEPT);
  }

  private spot(time: number, low: number, high: number): Pose {
    let next = low + 1;
    while (next <= high && this.marks[next].at <= time) next++;
    const a = this.marks[next - 1];
    if (next > high) return a;
    const b = this.marks[next];
    const t = Math.max(0, (time - a.at) / (b.at - a.at));
    const mix = (from: number, to: number) => from + (to - from) * t;
    return { x: mix(a.x, b.x), y: mix(a.y, b.y), z: mix(a.z, b.z), yaw: a.yaw + turn(a.yaw, b.yaw) * t, pitch: mix(a.pitch, b.pitch) };
  }

  at(time: number): Mark {
    const { marks } = this;
    let now = 0;
    while (now + 1 < marks.length && marks[now + 1].at <= time) now++;
    let low = now;
    while (low > 0 && !marks[low].leap) low--;
    let high = now;
    while (high + 1 < marks.length && !marks[high + 1].leap) high++;
    const here = marks[now];
    const reach = Math.min(SOFT_MS, time - marks[low].at, marks[high].at - time);
    const middle = this.spot(time, low, high);
    const found = { ...middle, at: time, sneak: here.sneak, swing: here.swing };
    if (reach <= 0) return found;
    const sum = { x: 0, y: 0, z: 0, yaw: 0, pitch: 0 };
    for (let part = 0; part < PARTS; part++) {
      const one = this.spot(time + reach * ((2 * part + 1) / PARTS - 1), low, high);
      sum.x += one.x;
      sum.y += one.y;
      sum.z += one.z;
      sum.yaw += turn(middle.yaw, one.yaw);
      sum.pitch += one.pitch;
    }
    return { ...found, x: sum.x / PARTS, y: sum.y / PARTS, z: sum.z / PARTS, yaw: middle.yaw + sum.yaw / PARTS, pitch: sum.pitch / PARTS };
  }
}

export class Playback {
  private offsets: number[] = [];
  private offset: number | null = null;

  constructor(readonly delay: number) {}

  heard(at: number, now: number) {
    this.offsets.push(now - at);
    if (this.offsets.length > OFFSETS) this.offsets.shift();
    const want = Math.min(...this.offsets);
    if (this.offset === null || Math.abs(now - at - this.offset) > RESYNC_MS) {
      this.offsets = [now - at];
      this.offset = now - at;
      return;
    }
    this.offset += Math.max(-DRIFT_MS, Math.min(DRIFT_MS, want - this.offset));
  }

  time(now: number) {
    return this.offset === null ? -Infinity : now - this.offset - this.delay;
  }
}

export function bodyTurn(body: number, yaw: number, dx: number, dz: number, ms: number, hitting: boolean) {
  const ticks = Math.max(ms, 1) / TICK_MS;
  let want = body;
  if (Math.hypot(dx, dz) / ticks > MOVING) {
    const way = (Math.atan2(dz, dx) * 180) / Math.PI - 90;
    want = Math.abs(turn(way, yaw)) > 95 ? way + 180 : way;
  }
  if (hitting) want = yaw;
  const next = body + turn(body, want) * (1 - 0.7 ** ticks);
  const off = turn(next, yaw);
  return Math.abs(off) > HEAD_REACH ? next + off - Math.sign(off) * HEAD_REACH : next;
}
