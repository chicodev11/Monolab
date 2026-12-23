import type { WatchSound } from "../../lib/bindings";
import { commands } from "../../lib/ipc";

const LOUDNESS = 0.6;
const HEARD = 16;
const LATE_MS = 1500;
const AT_ONCE = 24;

type Take = { buffer: AudioBuffer; volume: number; pitch: number };
export type Ear = { x: number; y: number; z: number; yaw: number };

export function heardAt(ear: Ear, spot: [number, number, number] | null, volume: number): { gain: number; pan: number } {
  const loud = Math.min(1, volume);
  if (!spot) return { gain: loud, pan: 0 };
  const [dx, dy, dz] = [spot[0] - ear.x, spot[1] - ear.y, spot[2] - ear.z];
  const far = Math.hypot(dx, dy, dz);
  const gain = loud * Math.max(0, 1 - far / (HEARD * Math.max(1, volume)));
  if (far < 0.5) return { gain, pan: 0 };
  const yaw = (ear.yaw * Math.PI) / 180;
  const right = (-Math.cos(yaw) * dx - Math.sin(yaw) * dz) / far;
  return { gain, pan: right * 0.8 };
}

function bytesOf(data: string): ArrayBuffer {
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let at = 0; at < raw.length; at += 1) bytes[at] = raw.charCodeAt(at);
  return bytes.buffer;
}

export class EyesSound {
  muted = false;
  private context: AudioContext | null = null;
  private takes = new Map<string, Promise<Take[]>>();
  private last = -1;
  private playing = 0;

  constructor(private version: () => string) {}

  start() {
    this.last = -1;
    if (!this.context) this.context = new AudioContext();
    void this.context.resume().catch(() => undefined);
  }

  stop() {
    void this.context?.suspend().catch(() => undefined);
  }

  close() {
    void this.context?.close().catch(() => undefined);
    this.context = null;
  }

  private load(id: string): Promise<Take[]> {
    const had = this.takes.get(id);
    if (had) return had;
    const context = this.context;
    const made = commands
      .gameSounds(this.version(), [id])
      .then((found) => Promise.all((found[id] ?? []).map(async (one) => ({ buffer: await context!.decodeAudioData(bytesOf(one.data)), volume: one.volume ?? 1, pitch: one.pitch ?? 1 }))))
      .catch(() => {
        this.takes.delete(id);
        return [];
      });
    this.takes.set(id, made);
    return made;
  }

  hear(sounds: WatchSound[], uuid: string, ear: () => Ear | null, entity: (id: number) => [number, number, number] | null) {
    const newest = Math.max(0, ...sounds.map((one) => one.seq ?? 0));
    const from = this.last;
    this.last = newest;
    if (from < 0 || newest < from || this.muted || !this.context || !this.version()) return;
    for (const one of sounds) if ((one.seq ?? 0) > from && one.uuid === uuid) void this.play(one, ear, entity);
  }

  private async play(one: WatchSound, ear: () => Ear | null, entity: (id: number) => [number, number, number] | null) {
    const asked = performance.now();
    const all = await this.load(one.id);
    const context = this.context;
    const place = ear();
    if (!all.length || !context || !place || this.muted || this.playing >= AT_ONCE || performance.now() - asked > LATE_MS) return;
    const take = all[Math.floor(Math.random() * all.length)];
    const at = one.spot;
    const spot: [number, number, number] | null = at ? [at.x ?? 0, at.y ?? 0, at.z ?? 0] : one.entity === null ? null : entity(one.entity);
    const { gain, pan } = heardAt(place, spot, one.volume ?? 1);
    if (gain < 0.003) return;
    const source = context.createBufferSource();
    source.buffer = take.buffer;
    source.playbackRate.value = Math.min(2, Math.max(0.5, (one.pitch ?? 1) * take.pitch));
    const level = context.createGain();
    level.gain.value = gain * take.volume * LOUDNESS;
    const side = context.createStereoPanner();
    side.pan.value = Math.min(1, Math.max(-1, pan));
    source.connect(level).connect(side).connect(context.destination);
    this.playing += 1;
    source.onended = () => {
      this.playing -= 1;
    };
    source.start();
  }
}
