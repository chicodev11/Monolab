import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { BlockArea, BlockBox, BlockChange } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { SegmentedControl } from "../primitives";
import { Dropdown } from "../ui/Dropdown";
import "./BlockView3D.css";

type Mode = "before" | "changes" | "replay" | "after";
type Step = { cell: number; to: number; change: BlockChange };
type Grid = { box: BlockBox; before: Uint16Array; after: Uint16Array; moved: Map<number, "break" | "place">; steps: Step[]; touched: Set<number> };
type PlayerMove = { at: number; player: string; x: number; y: number; z: number; yaw: number };
type Stage = { scene: THREE.Scene; draw: () => void; base: THREE.Group | null; live: THREE.Group | null; people: THREE.Group };
const SPEEDS = ["1", "4", "16", "64"] as const;
const LEAD = 2000;
const GAP = 4000;
const STALE = 60_000;

const THROUGH = ["water", "glass", "ice", "leaves", "lava", "bubble_column", "barrier", "light"];
const reducedMotion = () => typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches === true;

function bare(state: string) {
  const name = state.split("[")[0].trim();
  return !name ? "minecraft:air" : name.includes(":") ? name : `minecraft:${name}`;
}

function decode(cells: string) {
  const raw = atob(cells);
  const out = new Uint16Array(raw.length >> 1);
  for (let at = 0; at < out.length; at++) out[at] = raw.charCodeAt(at * 2) | (raw.charCodeAt(at * 2 + 1) << 8);
  return out;
}

function makeGrid(box: BlockBox, changes: BlockChange[]): Grid {
  const now = decode(box.cells);
  const index = new Map(box.names.map((name, at) => [name, at]));
  const id = (state: string) => {
    const name = bare(state);
    return name === "minecraft:air" || name === "minecraft:cave_air" || name === "minecraft:void_air" ? 0 : (index.get(name) ?? 0);
  };
  const spot = (one: BlockChange) => {
    const x = one.x - box.x, y = one.y - box.y, z = one.z - box.z;
    if (x < 0 || y < 0 || z < 0 || x >= box.width || y >= box.height || z >= box.depth) return -1;
    return (y * box.depth + z) * box.width + x;
  };
  const sorted = changes.filter((one) => spot(one) >= 0).sort((a, b) => a.at - b.at);
  const after = now.slice();
  for (const one of sorted) after[spot(one)] = id(one.to);
  const before = after.slice();
  for (let at = sorted.length - 1; at >= 0; at--) before[spot(sorted[at])] = id(sorted[at].from);
  const moved = new Map<number, "break" | "place">();
  for (const one of sorted) {
    const at = spot(one);
    if (before[at] === after[at]) moved.delete(at);
    else moved.set(at, after[at] === 0 ? "break" : "place");
  }
  const steps = sorted.map((change) => ({ cell: spot(change), to: id(change.to), change }));
  return { box, before, after, moved, steps, touched: new Set(steps.map((one) => one.cell)) };
}

function cssColor(name: string, otherwise: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  try {
    return new THREE.Color(value || otherwise);
  } catch {
    return new THREE.Color(otherwise);
  }
}

function dispose(group: THREE.Object3D) {
  group.traverse((one) => {
    if (one instanceof THREE.Mesh || one instanceof THREE.LineSegments || one instanceof THREE.Sprite) {
      one.geometry.dispose();
      const materials = Array.isArray(one.material) ? one.material : [one.material];
      for (const material of materials) {
        (material as THREE.SpriteMaterial).map?.dispose();
        material.dispose();
      }
    }
  });
}

function where(box: BlockBox, cell: number) {
  return { x: cell % box.width, z: Math.floor(cell / box.width) % box.depth, y: Math.floor(cell / (box.width * box.depth)) };
}

function cubes(box: BlockBox, list: number[], material: THREE.Material, paint: (cell: number) => THREE.Color, grow = 1) {
  const mesh = new THREE.InstancedMesh(new THREE.BoxGeometry(1, 1, 1), material, Math.max(1, list.length));
  mesh.count = list.length;
  const matrix = new THREE.Matrix4();
  list.forEach((cell, n) => {
    const { x, y, z } = where(box, cell);
    matrix.makeScale(grow, grow, grow).setPosition(x + 0.5, y + 0.5, z + 0.5);
    mesh.setMatrixAt(n, matrix);
    mesh.setColorAt(n, paint(cell));
  });
  return mesh;
}

function build(grid: Grid, mode: Mode): THREE.Group {
  const { box } = grid;
  const replay = mode === "replay";
  const cells = mode === "before" || replay ? grid.before : grid.after;
  const through = box.names.map((name) => THROUGH.some((word) => name.includes(word)));
  const colors = box.colors.map((one) => new THREE.Color().setHex(one));
  const { width: w, height: h, depth: d } = box;
  const at = (x: number, y: number, z: number) => (y * d + z) * w + x;
  const open = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= d) return true;
    const cell = at(x, y, z);
    if (replay && grid.touched.has(cell)) return true;
    const one = cells[cell];
    return one === 0 || through[one];
  };
  const solid: number[] = [];
  const clear: number[] = [];
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const cell = at(x, y, z);
        const one = cells[cell];
        if (!one || (replay && grid.touched.has(cell))) continue;
        const seen = open(x + 1, y, z) || open(x - 1, y, z) || open(x, y + 1, z) || open(x, y - 1, z) || open(x, y, z + 1) || open(x, y, z - 1);
        if (!seen && !(mode === "changes" && grid.moved.has(cell))) continue;
        (through[one] ? clear : solid).push(cell);
      }
  const group = new THREE.Group();
  if (mode === "changes") {
    const broke = cssColor("--danger", "#e5484d");
    const made = cssColor("--ok", "#46a758");
    const ghost = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, depthWrite: false });
    const still = new Set(grid.moved.keys());
    const rest = solid.concat(clear).filter((cell) => !still.has(cell));
    if (rest.length) group.add(cubes(box, rest, ghost, () => new THREE.Color(0x9aa0a8)));
    if (still.size) group.add(cubes(box, [...still], new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => (grid.moved.get(cell) === "break" ? broke : made), 1.02));
  } else {
    if (solid.length) group.add(cubes(box, solid, new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => colors[cells[cell]]));
    if (clear.length) group.add(cubes(box, clear, new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false }), (cell) => colors[cells[cell]]));
  }
  return group;
}

function buildLive(grid: Grid, count: number): THREE.Group {
  const { box } = grid;
  const state = new Map<number, number>();
  for (const cell of grid.touched) state.set(cell, grid.before[cell]);
  for (let at = 0; at < count && at < grid.steps.length; at++) state.set(grid.steps[at].cell, grid.steps[at].to);
  const colors = box.colors.map((one) => new THREE.Color().setHex(one));
  const shown = [...state].filter(([, one]) => one !== 0);
  const group = new THREE.Group();
  if (shown.length) group.add(cubes(box, shown.map(([cell]) => cell), new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => colors[state.get(cell) ?? 0]));
  const last = count > 0 ? grid.steps[count - 1] : null;
  if (last) {
    const { x, y, z } = where(box, last.cell);
    const tone = last.to === 0 ? cssColor("--danger", "#e5484d") : cssColor("--ok", "#46a758");
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1.08, 1.08, 1.08)), new THREE.LineBasicMaterial({ color: tone }));
    edges.position.set(x + 0.5, y + 0.5, z + 0.5);
    group.add(edges);
    if (last.to === 0) {
      const ghost = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial({ color: tone, transparent: true, opacity: 0.25, depthWrite: false }));
      ghost.position.copy(edges.position);
      group.add(ghost);
    }
  }
  return group;
}

function nameTag(name: string) {
  const canvas = document.createElement("canvas");
  const paint = canvas.getContext("2d");
  const font = "600 28px sans-serif";
  if (paint) paint.font = font;
  const width = Math.ceil((paint?.measureText(name).width ?? 80) + 24);
  canvas.width = width;
  canvas.height = 40;
  if (paint) {
    paint.font = font;
    paint.fillStyle = "rgba(0,0,0,0.6)";
    paint.fillRect(0, 0, width, 40);
    paint.fillStyle = "#ffffff";
    paint.textBaseline = "middle";
    paint.fillText(name, 12, 21);
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas), depthTest: false, sizeAttenuation: false }));
  sprite.scale.set((width / 40) * 0.035, 0.035, 1);
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 2;
  return sprite;
}

function personColor(name: string) {
  const hash = [...name].reduce((sum, one) => (sum * 31 + one.charCodeAt(0)) >>> 0, 7);
  return new THREE.Color().setHSL((hash % 360) / 360, 0.45, 0.62);
}

function makePerson(name: string, grow: number) {
  const person = new THREE.Group();
  const body = new THREE.Group();
  body.scale.setScalar(grow);
  const material = new THREE.MeshLambertMaterial({ color: personColor(name) });
  const legs = new THREE.Mesh(new THREE.BoxGeometry(0.5, 1.2, 0.3), material);
  legs.position.y = 0.6;
  const head = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), material);
  head.position.y = 1.5;
  const nose = new THREE.Mesh(new THREE.BoxGeometry(0.12, 0.12, 0.2), new THREE.MeshLambertMaterial({ color: 0x222222 }));
  nose.position.set(0, 1.5, 0.3);
  body.add(legs, head, nose);
  const tag = nameTag(name);
  tag.position.y = 2 * grow;
  person.add(body, tag);
  return person;
}

function placeAt(moves: PlayerMove[], time: number): PlayerMove | null {
  let low = 0;
  let high = moves.length - 1;
  if (high < 0 || moves[0].at > time) return null;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (moves[mid].at <= time) low = mid;
    else high = mid - 1;
  }
  const was = moves[low];
  if (time - was.at > STALE) return null;
  const next = moves[low + 1];
  if (!next || next.at - was.at > GAP) return was;
  const t = (time - was.at) / (next.at - was.at);
  const turn = ((((next.yaw - was.yaw) % 360) + 540) % 360) - 180;
  return { ...was, x: was.x + (next.x - was.x) * t, y: was.y + (next.y - was.y) * t, z: was.z + (next.z - was.z) * t, yaw: was.yaw + turn * t };
}

function clock(at: number) {
  return new Date(at).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

function dayOf(at: number) {
  const day = new Date(at);
  return `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, "0")}-${String(day.getDate()).padStart(2, "0")}`;
}

export function BlockView3D({
  serverId,
  area,
  changes: all,
  onClose,
  inline = false,
}: {
  serverId: string;
  area: BlockArea;
  changes: BlockChange[];
  onClose: () => void;
  inline?: boolean;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<BlockBox | null>(null);
  const [error, setError] = useState("");
  const [player, setPlayer] = useState("");
  const [moves, setMoves] = useState<PlayerMove[]>([]);
  const players = useMemo(() => [...new Set(all.map((one) => one.player).concat(moves.map((one) => one.player)).filter(Boolean))].sort(), [all, moves]);
  const changes = useMemo(() => (player ? all.filter((one) => one.player === player) : all), [all, player]);
  const [mode, setMode] = useState<Mode>(all.length && !inline ? "changes" : "after");
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>("4");
  const stage = useRef<Stage | null>(null);

  useEffect(() => {
    let gone = false;
    const extra = [...new Set(all.flatMap((one) => [bare(one.from), bare(one.to)]))];
    setBox(null);
    setError("");
    commands
      .blockBox(serverId, area, extra)
      .then((found) => !gone && setBox(found))
      .catch((failure) => !gone && setError(String(failure)));
    return () => {
      gone = true;
    };
  }, [serverId, area, all]);

  const span = useMemo(() => {
    if (!all.length) return null;
    const times = all.map((one) => one.at);
    return { from: Math.min(...times) - LEAD, to: Math.max(...times) + LEAD };
  }, [all]);

  useEffect(() => {
    if (!span || !box) {
      setMoves([]);
      return;
    }
    let gone = false;
    const days = [...new Set([dayOf(span.from), dayOf(span.to)])];
    commands
      .playerMoves(serverId, area.world, days, { x0: box.x, z0: box.z, x1: box.x + box.width - 1, z1: box.z + box.depth - 1, from: span.from, to: span.to })
      .then((found) => !gone && setMoves(found.map((one) => ({ at: one.at, player: one.player, x: one.x ?? 0, y: one.y ?? 0, z: one.z ?? 0, yaw: one.yaw ?? 0 }))))
      .catch(() => !gone && setMoves([]));
    return () => {
      gone = true;
    };
  }, [serverId, area.world, span, box]);

  const grid = useMemo(() => (box ? makeGrid(box, changes) : null), [box, changes]);
  const paths = useMemo(() => {
    const out = new Map<string, PlayerMove[]>();
    for (const one of moves) {
      if (player && one.player !== player) continue;
      const list = out.get(one.player) ?? [];
      list.push(one);
      out.set(one.player, list);
    }
    return out;
  }, [moves, player]);
  const events = useMemo(
    () => [...(grid?.steps.map((one) => one.change.at) ?? []), ...[...paths.values()].flatMap((list) => list.map((one) => one.at))].sort((a, b) => a - b),
    [grid, paths],
  );
  const count = useMemo(() => {
    if (!grid) return 0;
    let low = 0;
    let high = grid.steps.length;
    while (low < high) {
      const mid = (low + high) >> 1;
      if (grid.steps[mid].change.at <= time) low = mid + 1;
      else high = mid;
    }
    return low;
  }, [grid, time]);
  const total = grid?.steps.length ?? 0;

  useEffect(() => {
    setTime(span?.from ?? 0);
    setPlaying(false);
  }, [grid, span]);

  useEffect(() => {
    if (!playing || mode !== "replay" || !span) return;
    let last = performance.now();
    let frame = 0;
    const tick = (now: number) => {
      const passed = (now - last) * Number(speed);
      last = now;
      setTime((was) => {
        let next = was + passed;
        const ahead = events.find((one) => one > was);
        if (ahead !== undefined && ahead - was > GAP && next < ahead - 500) next = ahead - 500;
        if (next >= span.to) {
          setPlaying(false);
          return span.to;
        }
        return next;
      });
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, mode, span, speed, events]);

  useEffect(() => {
    const element = host.current;
    if (!element || !grid) return;
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.AmbientLight(0xffffff, 1.5));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(0.5, 1, 0.3);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xffffff, 0.5);
    fill.position.set(-0.6, 0.4, -0.8);
    scene.add(fill);
    const people = new THREE.Group();
    scene.add(people);
    const { width, height, depth } = grid.box;
    const cells = grid.after;
    let ground = 0;
    let columns = 0;
    for (let z = 0; z < depth; z++)
      for (let x = 0; x < width; x++)
        for (let y = height - 1; y >= 0; y--)
          if (cells[(y * depth + z) * width + x]) {
            ground += y + 1;
            columns++;
            break;
          }
    let focus = new THREE.Vector3(width / 2, columns ? ground / columns : height / 2, depth / 2);
    if (grid.moved.size) {
      const sum = new THREE.Vector3();
      for (const cell of grid.moved.keys()) {
        const spot = where(grid.box, cell);
        sum.add(new THREE.Vector3(spot.x + 0.5, spot.y + 0.5, spot.z + 0.5));
      }
      focus = sum.divideScalar(grid.moved.size);
    }
    const size = Math.max(width, depth);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 8000);
    camera.position.copy(focus).add(new THREE.Vector3(-1, 1.15, -1.25).normalize().multiplyScalar(size * (size > 96 ? 1.1 : 1.8)));
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = !reducedMotion();
    controls.target.copy(focus);
    controls.update();
    let frame = 0;
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (controls.update()) draw();
        renderer.render(scene, camera);
      });
    };
    controls.addEventListener("change", draw);
    stage.current = { scene, draw, base: null, live: null, people };
    const fit = () => {
      const w = element.clientWidth || 1;
      const h = element.clientHeight || 1;
      renderer.setSize(w, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      draw();
    };
    const watch = new ResizeObserver(fit);
    watch.observe(element);
    fit();
    return () => {
      stage.current = null;
      watch.disconnect();
      cancelAnimationFrame(frame);
      controls.dispose();
      dispose(scene);
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [grid]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid) return;
    if (now.base) {
      now.scene.remove(now.base);
      dispose(now.base);
    }
    now.base = build(grid, mode);
    now.scene.add(now.base);
    now.draw();
  }, [grid, mode]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid) return;
    if (now.live) {
      now.scene.remove(now.live);
      dispose(now.live);
      now.live = null;
    }
    if (mode === "replay") {
      now.live = buildLive(grid, count);
      now.scene.add(now.live);
    }
    now.draw();
  }, [grid, mode, count]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid) return;
    const bodies = new Map(now.people.children.map((one) => [one.name, one]));
    for (const [name, list] of paths) {
      const spot = mode === "replay" ? placeAt(list, time) : null;
      let body = bodies.get(name);
      if (!spot) {
        if (body) body.visible = false;
        continue;
      }
      if (!body) {
        body = makePerson(name, Math.max(1, Math.max(grid.box.width, grid.box.depth) / 64));
        body.name = name;
        now.people.add(body);
      }
      body.visible = true;
      body.position.set(spot.x - grid.box.x, spot.y - grid.box.y, spot.z - grid.box.z);
      body.rotation.y = (-spot.yaw * Math.PI) / 180;
    }
    for (const [name, body] of bodies) if (!paths.has(name)) body.visible = false;
    now.draw();
  }, [grid, mode, time, paths]);

  useEffect(() => {
    if (inline) return;
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose, inline]);

  const last = count > 0 && grid ? grid.steps[count - 1] : null;
  const canReplay = !!span;
  const modes: { value: Mode; label: string }[] = canReplay
    ? [
        { value: "before", label: tr("Before") },
        { value: "changes", label: tr("Changes") },
        { value: "replay", label: tr("Replay") },
        { value: "after", label: tr("After") },
      ]
    : [];

  const body: ReactNode = (
    <>
      <div className="block-view-bar">
        {modes.length > 0 && (
          <SegmentedControl
            value={mode}
            options={modes}
            onChange={(next) => {
              setMode(next);
              setPlaying(false);
            }}
          />
        )}
        {players.length > 1 && (
          <Dropdown
            className="block-view-player"
            value={player}
            onChange={setPlayer}
            options={[{ value: "", label: tr("All players") }, ...players.map((name) => ({ value: name, label: name }))]}
          />
        )}
        {box && (
          <code className="block-view-coords">
            X {box.x} ~ {box.x + box.width - 1} · Y {box.y} ~ {box.y + box.height - 1} · Z {box.z} ~ {box.z + box.depth - 1}
          </code>
        )}
        {inline && (
          <button type="button" className="button secondary small" onClick={onClose}>
            <Icon name="map" />
            {tr("Back to the map")}
          </button>
        )}
      </div>
      <div className="block-view-stage">
        {error ? (
          <p className="block-view-note">{error}</p>
        ) : !grid ? (
          <p className="block-view-note">{tr("Reading world files…")}</p>
        ) : null}
        <div ref={host} className="block-view-canvas" />
        {grid && mode === "changes" && (
          <div className="block-view-legend">
            <span>
              <i className="break" />
              {tr("Broken")}
            </span>
            <span>
              <i className="place" />
              {tr("Placed")}
            </span>
            {!grid.moved.size && <span className="muted">{tr("No block log changes in this area")}</span>}
          </div>
        )}
      </div>
      {grid && span && mode === "replay" && (
        <div className="block-view-replay">
          <button
            type="button"
            className="icon-button"
            aria-label={playing ? tr("Pause") : tr("Play")}
            data-tip={playing ? tr("Pause") : tr("Play")}
            onClick={() => {
              if (!playing && time >= span.to) setTime(span.from);
              setPlaying(!playing);
            }}
          >
            <Icon name={playing ? "pause" : "play"} />
          </button>
          <input
            type="range"
            min={span.from}
            max={span.to}
            step={100}
            value={Math.round(time)}
            aria-label={tr("Replay position")}
            onChange={(event) => {
              setPlaying(false);
              setTime(Number(event.target.value));
            }}
          />
          <span className="block-view-step">
            {count} / {total}
          </span>
          <span className="block-view-now">
            {clock(time)}
            {last ? ` · ${last.change.player || tr("Unknown")} ${last.to === 0 ? tr("Broken") : tr("Placed")}` : ""}
          </span>
          <SegmentedControl className="block-view-speed" value={speed} options={SPEEDS.map((one) => ({ value: one, label: `${one}×` }))} onChange={setSpeed} />
        </div>
      )}
      <footer className="block-view-foot">
        <span className="muted">
          {box?.missing ? tr("Some chunks here aren't saved yet, so they show as empty.") : tr("Drag to turn, right-drag to move, scroll to zoom.")}
        </span>
      </footer>
    </>
  );

  if (inline) return <div className="block-view-inline">{body}</div>;
  return (
    <div className="modal-backdrop roomy" onClick={onClose} role="presentation">
      <div className="add-modal block-view-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-label={tr("3D view")}>
        <header>
          <h3>{tr("3D view")}</h3>
          <button className="close" aria-label={tr("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        {body}
      </div>
    </div>
  );
}
