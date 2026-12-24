import * as THREE from "three";
import type { BlockBox, BlockSkins, ShotAsk } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { SIDES, cellsOf, planOf, readArea, ticksOf, type Axis, type Side, type Size } from "./shotPlan";
import { decodeCells, looksWanted } from "./tileBuild";
import { Bank, EDGE, Mesher, disposeTile, groupOf, inputOf } from "./tileMesh";

const LOOKS_AT_ONCE = 1000;
const MODS_TRIES = 8;
const MODS_MS = 1500;
const MOST_SCALE = 96;
const BACK = "#8d9aa8";
const INK = "#10151b";
const GRID = "rgba(16, 21, 27, 0.16)";
const SHEET = { width: 520, height: 480, columns: 3 };
const ALONE = { width: 1400, height: 1100, columns: 1 };
const LEFT = 48;
const TOP = 44;
const BOTTOM = 28;
const RIGHT = 14;
const TITLES: Record<Side, string> = {
  top: "TOP (north is up)",
  north: "NORTH SIDE (looking south)",
  south: "SOUTH SIDE (looking north)",
  east: "EAST SIDE (looking west)",
  west: "WEST SIDE (looking east)",
  corner: "FROM THE SOUTH-EAST, ABOVE",
};

async function skinsFor(server: string, names: string[]) {
  const skins: BlockSkins = { version: "", waiting: false, looks: {}, files: {} };
  for (let turn = 0; turn < MODS_TRIES; turn++) {
    skins.waiting = false;
    for (let at = 0; at < names.length; at += LOOKS_AT_ONCE) {
      const found = await commands.blockSkins(server, names.slice(at, at + LOOKS_AT_ONCE));
      Object.assign(skins.looks, found.looks);
      Object.assign(skins.files, found.files);
      skins.waiting ||= found.waiting;
    }
    if (!skins.waiting) break;
    await new Promise((done) => window.setTimeout(done, MODS_MS));
  }
  return skins;
}

function cameraFor(side: Side, { width, height, depth }: Size) {
  const middle = new THREE.Vector3(width / 2, height / 2, depth / 2);
  const away = width + height + depth + 10;
  const way = { top: [0, 1, 0], north: [0, 0, -1], south: [0, 0, 1], east: [1, 0, 0], west: [-1, 0, 0], corner: [1, 0.9, 1] }[side];
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, away * 3);
  camera.position.copy(middle).addScaledVector(new THREE.Vector3(...way).normalize(), away);
  if (side === "top") camera.up.set(0, 0, -1);
  camera.lookAt(middle);
  camera.updateMatrixWorld();
  const reach = new THREE.Vector2();
  for (let at = 0; at < 8; at++) {
    const point = new THREE.Vector3(at & 1 ? width : 0, at & 2 ? height : 0, at & 4 ? depth : 0).applyMatrix4(camera.matrixWorldInverse);
    reach.max(new THREE.Vector2(Math.abs(point.x), Math.abs(point.y)));
  }
  Object.assign(camera, { left: -reach.x, right: reach.x, top: reach.y, bottom: -reach.y });
  camera.updateProjectionMatrix();
  return { camera, across: reach.x * 2, down: reach.y * 2 };
}

function drawAxis(pen: CanvasRenderingContext2D, axis: Axis, scale: number, left: number, top: number, width: number, height: number, flat: boolean) {
  pen.textAlign = flat ? "center" : "right";
  for (const { value, at } of ticksOf(axis, scale, flat ? 44 : 22)) {
    pen.fillStyle = GRID;
    if (flat) pen.fillRect(left + at, top, 1, height);
    else pen.fillRect(left, top + at, width, 1);
    pen.fillStyle = INK;
    if (flat) pen.fillText(String(value), left + at, top + height + 12);
    else pen.fillText(String(value), left - 6, top + at);
  }
  pen.textAlign = "left";
  if (flat) pen.fillText(axis.name, left + width + 3, top + height + 12);
  else pen.fillText(axis.name, left - 14, top - 9);
}

export async function takeShot(ask: ShotAsk) {
  const area = ask.area as [number, number, number, number, number, number];
  const extra = [...new Set(ask.edits.map((one) => one.block))];
  const box: BlockBox = await commands.blockBox(ask.server, readArea(ask.world, area, EDGE), extra);
  const { cells, height, filled } = cellsOf(box, decodeCells(box.cells), area, ask.edits.map((one) => ({ ...one, only: one.only ?? "" })));
  if (!filled) throw new Error(box.missing ? "That place was never generated." : "There is only air in that area.");
  const size: Size = { width: area[3] - area[0] + 1, height, depth: area[5] - area[2] + 1 };
  const skins = await skinsFor(ask.server, looksWanted(box.names));
  const bank = new Bank(() => skins.files, () => {});
  const mesher = new Mesher(1);
  const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
  let group: THREE.Group | null = null;
  try {
    bank.air.full.value = 1;
    bank.air.shade.value = 0;
    bank.haze(1e6, 2e6);
    const input = inputOf({ ...box, y: area[1], height }, skins, bank);
    const { built } = await mesher.run(input, { cells, light: null });
    await bank.ready();
    group = groupOf(built, bank);
    group.position.set(-EDGE, 0, -EDGE);
    const scene = new THREE.Scene();
    scene.add(group);
    const sides = SIDES.includes(ask.view as Side) ? [ask.view as Side] : SIDES;
    const cell = sides.length > 1 ? SHEET : ALONE;
    const sheet = document.createElement("canvas");
    sheet.width = cell.width * cell.columns;
    sheet.height = cell.height * Math.ceil(sides.length / cell.columns);
    const pen = sheet.getContext("2d");
    if (!pen) throw new Error("The picture could not be drawn.");
    pen.fillStyle = BACK;
    pen.fillRect(0, 0, sheet.width, sheet.height);
    pen.textBaseline = "middle";
    renderer.setPixelRatio(1);
    renderer.setClearColor(0x000000, 0);
    sides.forEach((side, at) => {
      const x = (at % cell.columns) * cell.width;
      const y = Math.floor(at / cell.columns) * cell.height;
      const { camera, across, down } = cameraFor(side, size);
      const scale = Math.min((cell.width - LEFT - RIGHT) / across, (cell.height - TOP - BOTTOM) / down, MOST_SCALE);
      const width = Math.max(1, Math.round(across * scale));
      const tall = Math.max(1, Math.round(down * scale));
      const left = x + LEFT + Math.floor((cell.width - LEFT - RIGHT - width) / 2);
      const top = y + TOP + Math.floor((cell.height - TOP - BOTTOM - tall) / 2);
      renderer.setSize(width, tall, false);
      renderer.render(scene, camera);
      pen.drawImage(renderer.domElement, left, top);
      const plan = planOf(side, area);
      pen.font = "13px sans-serif";
      if (plan.across) drawAxis(pen, plan.across, scale, left, top, width, tall, true);
      if (plan.down) drawAxis(pen, plan.down, scale, left, top, width, tall, false);
      pen.fillStyle = INK;
      pen.textAlign = "left";
      pen.font = "bold 14px sans-serif";
      pen.fillText(TITLES[side], x + 10, y + 13);
    });
    return { image: sheet.toDataURL("image/jpeg", 0.9), missing: box.missing, plain: skins.waiting };
  } finally {
    if (group) disposeTile(group);
    mesher.dispose();
    bank.dispose();
    renderer.dispose();
    renderer.forceContextLoss();
  }
}
