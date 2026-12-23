import * as THREE from "three";

export const XRAY_REACH = 80;
const STEP = 32;
const SAVED = "monolab-map-xray";

export type XrayKind = "diamond" | "debris" | "emerald" | "gold" | "iron" | "copper" | "lapis" | "redstone" | "coal" | "quartz" | "chest" | "spawner";

const both = (name: string) => [`minecraft:${name}_ore`, `minecraft:deepslate_${name}_ore`];

export const XRAY: Record<XrayKind, { color: number; names: string[] }> = {
  diamond: { color: 0x4aedd9, names: both("diamond") },
  debris: { color: 0xa9705a, names: ["minecraft:ancient_debris"] },
  emerald: { color: 0x2fdc62, names: both("emerald") },
  gold: { color: 0xfcd34b, names: [...both("gold"), "minecraft:nether_gold_ore", "minecraft:raw_gold_block"] },
  iron: { color: 0xd8af93, names: [...both("iron"), "minecraft:raw_iron_block"] },
  copper: { color: 0xe77c56, names: [...both("copper"), "minecraft:raw_copper_block"] },
  lapis: { color: 0x3f6fe0, names: both("lapis") },
  redstone: { color: 0xf0302a, names: both("redstone") },
  coal: { color: 0x7d7d7d, names: both("coal") },
  quartz: { color: 0xe8e0d6, names: ["minecraft:nether_quartz_ore"] },
  chest: { color: 0xf0a030, names: ["minecraft:chest", "minecraft:trapped_chest", "minecraft:barrel"] },
  spawner: { color: 0xc06cf0, names: ["minecraft:spawner", "minecraft:trial_spawner", "minecraft:vault"] },
};

export const XRAY_KINDS = Object.keys(XRAY) as XrayKind[];

export function readPicks(text: string | null): XrayKind[] {
  if (text === null) return ["diamond"];
  const kept = text.split(",");
  return XRAY_KINDS.filter((one) => kept.includes(one));
}

export function savedPicks(): XrayKind[] {
  try {
    return readPicks(localStorage.getItem(SAVED));
  } catch {
    return readPicks(null);
  }
}

export function savePicks(picks: XrayKind[]) {
  try {
    localStorage.setItem(SAVED, picks.join(","));
  } catch {
    return;
  }
}

export function wantedOf(picks: XrayKind[]) {
  const names: string[] = [];
  const colors: number[] = [];
  for (const kind of picks)
    for (const name of XRAY[kind].names) {
      names.push(name);
      colors.push(XRAY[kind].color);
    }
  return { names, colors };
}

export function xrayArea(x: number, z: number) {
  const cx = Math.round(x / STEP) * STEP;
  const cz = Math.round(z / STEP) * STEP;
  return { key: `${cx},${cz}`, x0: cx - XRAY_REACH, z0: cz - XRAY_REACH, x1: cx + XRAY_REACH - 1, z1: cz + XRAY_REACH - 1 };
}

export class XrayView {
  readonly group = new THREE.Group();
  private box = new THREE.BoxGeometry(1, 1, 1);
  private ghost = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.45, depthTest: false, depthWrite: false, toneMapped: false });
  private solid = new THREE.MeshBasicMaterial({ transparent: true, opacity: 0.6, depthWrite: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  private meshes: THREE.InstancedMesh[] = [];

  constructor(private origin: { x: number; z: number }) {}

  show(spots: number[][], colors: number[]) {
    this.clear();
    if (!spots.length) return;
    const place = new THREE.Matrix4();
    const tone = new THREE.Color();
    for (const material of [this.ghost, this.solid]) {
      const mesh = new THREE.InstancedMesh(this.box, material, spots.length);
      spots.forEach(([x, y, z, kind], at) => {
        mesh.setMatrixAt(at, place.makeTranslation(x + 0.5 - this.origin.x, y + 0.5, z + 0.5 - this.origin.z));
        mesh.setColorAt(at, tone.setHex(colors[kind] ?? 0xffffff));
      });
      mesh.frustumCulled = false;
      mesh.renderOrder = 6;
      this.meshes.push(mesh);
      this.group.add(mesh);
    }
  }

  clear() {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
    this.meshes = [];
  }

  dispose() {
    this.clear();
    this.box.dispose();
    this.ghost.dispose();
    this.solid.dispose();
  }
}
