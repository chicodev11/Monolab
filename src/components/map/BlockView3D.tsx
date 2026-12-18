import { useEffect, useMemo, useRef, useState } from "react";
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
type Grid = { box: BlockBox; before: Uint16Array; after: Uint16Array; moved: Map<number, "break" | "place">; steps: Step[] };
const SPEEDS = ["1", "4", "16"] as const;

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
  return { box, before, after, moved, steps };
}

function cellsAt(grid: Grid, count: number): Uint16Array {
  const cells = grid.before.slice();
  for (let at = 0; at < count && at < grid.steps.length; at++) cells[grid.steps[at].cell] = grid.steps[at].to;
  return cells;
}

function cssColor(name: string, otherwise: string) {
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  try {
    return new THREE.Color(value || otherwise);
  } catch {
    return new THREE.Color(otherwise);
  }
}

function build(grid: Grid, mode: Mode, step = 0): THREE.Group {
  const { box } = grid;
  const cells = mode === "before" ? grid.before : mode === "replay" ? cellsAt(grid, step) : grid.after;
  const through = box.names.map((name) => THROUGH.some((word) => name.includes(word)));
  const colors = box.colors.map((one) => new THREE.Color().setHex(one));
  const { width: w, height: h, depth: d } = box;
  const at = (x: number, y: number, z: number) => (y * d + z) * w + x;
  const open = (x: number, y: number, z: number) => {
    if (x < 0 || y < 0 || z < 0 || x >= w || y >= h || z >= d) return true;
    const one = cells[at(x, y, z)];
    return one === 0 || through[one];
  };
  const solid: number[] = [];
  const clear: number[] = [];
  for (let y = 0; y < h; y++)
    for (let z = 0; z < d; z++)
      for (let x = 0; x < w; x++) {
        const one = cells[at(x, y, z)];
        if (!one) continue;
        const seen = open(x + 1, y, z) || open(x - 1, y, z) || open(x, y + 1, z) || open(x, y - 1, z) || open(x, y, z + 1) || open(x, y, z - 1);
        if (!seen && !(mode === "changes" && grid.moved.has(at(x, y, z)))) continue;
        (through[one] ? clear : solid).push(at(x, y, z));
      }
  const group = new THREE.Group();
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const place = (list: number[], material: THREE.Material, paint: (cell: number) => THREE.Color, grow = 1) => {
    if (!list.length) return;
    const mesh = new THREE.InstancedMesh(cube, material, list.length);
    const matrix = new THREE.Matrix4();
    list.forEach((cell, n) => {
      const x = cell % w, z = Math.floor(cell / w) % d, y = Math.floor(cell / (w * d));
      matrix.makeScale(grow, grow, grow).setPosition(x + 0.5, y + 0.5, z + 0.5);
      mesh.setMatrixAt(n, matrix);
      mesh.setColorAt(n, paint(cell));
    });
    group.add(mesh);
  };
  if (mode === "changes") {
    const broke = cssColor("--danger", "#e5484d");
    const made = cssColor("--ok", "#46a758");
    const ghost = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.1, depthWrite: false });
    const marks = [...grid.moved.keys()];
    const still = new Set(marks);
    place(solid.concat(clear).filter((cell) => !still.has(cell)), ghost, () => new THREE.Color(0x9aa0a8));
    place(marks, new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => (grid.moved.get(cell) === "break" ? broke : made), 1.02);
  } else {
    place(solid, new THREE.MeshLambertMaterial({ color: 0xffffff }), (cell) => colors[cells[cell]]);
    place(clear, new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, depthWrite: false }), (cell) => colors[cells[cell]]);
  }
  const last = mode === "replay" && step > 0 ? grid.steps[step - 1] : null;
  if (last) {
    const x = last.cell % w, z = Math.floor(last.cell / w) % d, y = Math.floor(last.cell / (w * d));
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

function clock(at: number) {
  return new Date(at).toLocaleString([], { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

export function BlockView3D({ serverId, area, changes: all, onClose }: { serverId: string; area: BlockArea; changes: BlockChange[]; onClose: () => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<BlockBox | null>(null);
  const [error, setError] = useState("");
  const [player, setPlayer] = useState("");
  const players = useMemo(() => [...new Set(all.map((one) => one.player).filter(Boolean))].sort(), [all]);
  const changes = useMemo(() => (player ? all.filter((one) => one.player === player) : all), [all, player]);
  const [mode, setMode] = useState<Mode>(all.length ? "changes" : "after");
  const [step, setStep] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<(typeof SPEEDS)[number]>("4");
  const stage = useRef<{ scene: THREE.Scene; draw: () => void; content: THREE.Group | null } | null>(null);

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

  const grid = useMemo(() => (box ? makeGrid(box, changes) : null), [box, changes]);
  const total = grid?.steps.length ?? 0;

  useEffect(() => {
    setStep(0);
    setPlaying(false);
  }, [grid]);

  useEffect(() => {
    if (!playing || mode !== "replay") return;
    if (step >= total) {
      setPlaying(false);
      return;
    }
    const timer = window.setTimeout(() => setStep((was) => Math.min(total, was + 1)), 1000 / Number(speed));
    return () => window.clearTimeout(timer);
  }, [playing, mode, step, total, speed]);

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
      for (const cell of grid.moved.keys()) sum.add(new THREE.Vector3((cell % width) + 0.5, Math.floor(cell / (width * depth)) + 0.5, (Math.floor(cell / width) % depth) + 0.5));
      focus = sum.divideScalar(grid.moved.size);
    }
    const size = Math.max(width, depth);
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 4000);
    camera.position.copy(focus).add(new THREE.Vector3(-1, 1.15, -1.25).normalize().multiplyScalar(size * 1.8));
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
    stage.current = { scene, draw, content: null };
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
      scene.traverse((one) => {
        if (one instanceof THREE.Mesh || one instanceof THREE.LineSegments) {
          one.geometry.dispose();
          (Array.isArray(one.material) ? one.material : [one.material]).forEach((material) => material.dispose());
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [grid]);

  useEffect(() => {
    const now = stage.current;
    if (!now || !grid) return;
    if (now.content) {
      now.scene.remove(now.content);
      now.content.traverse((one) => {
        if (one instanceof THREE.Mesh || one instanceof THREE.LineSegments) {
          one.geometry.dispose();
          (Array.isArray(one.material) ? one.material : [one.material]).forEach((material) => material.dispose());
        }
      });
    }
    const content = build(grid, mode, step);
    now.scene.add(content);
    now.content = content;
    now.draw();
  }, [grid, mode, step]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [onClose]);

  const shown = box;

  return (
    <div className="modal-backdrop roomy" onClick={onClose} role="presentation">
      <div className="add-modal block-view-dialog" onClick={(event) => event.stopPropagation()} role="dialog" aria-label={tr("3D view")}>
        <header>
          <h3>{tr("3D view")}</h3>
          <button className="close" aria-label={tr("Close")} onClick={onClose}>
            <Icon name="close" />
          </button>
        </header>
        <div className="block-view-bar">
          <SegmentedControl
            value={mode}
            options={[
              { value: "before", label: tr("Before") },
              { value: "changes", label: tr("Changes") },
              { value: "replay", label: tr("Replay") },
              { value: "after", label: tr("After") },
            ]}
            onChange={(next) => {
              setMode(next);
              setPlaying(false);
            }}
          />
          {players.length > 1 && (
            <Dropdown
              className="block-view-player"
              value={player}
              onChange={setPlayer}
              options={[{ value: "", label: tr("All players") }, ...players.map((name) => ({ value: name, label: name }))]}
            />
          )}
          {shown && (
            <code className="block-view-coords">
              X {shown.x} ~ {shown.x + shown.width - 1} · Y {shown.y} ~ {shown.y + shown.height - 1} · Z {shown.z} ~ {shown.z + shown.depth - 1}
            </code>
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
        {grid && mode === "replay" && (
          <div className="block-view-replay">
            <button
              type="button"
              className="icon-button"
              disabled={!total}
              aria-label={playing ? tr("Pause") : tr("Play")}
              data-tip={playing ? tr("Pause") : tr("Play")}
              onClick={() => {
                if (!playing && step >= total) setStep(0);
                setPlaying(!playing);
              }}
            >
              <Icon name={playing ? "pause" : "play"} />
            </button>
            <input
              type="range"
              min={0}
              max={total}
              value={step}
              disabled={!total}
              aria-label={tr("Replay position")}
              onChange={(event) => {
                setPlaying(false);
                setStep(Number(event.target.value));
              }}
            />
            <span className="block-view-step">
              {step} / {total}
            </span>
            <span className="block-view-now">
              {step > 0 && grid.steps[step - 1]
                ? `${grid.steps[step - 1].change.player || tr("Unknown")} · ${grid.steps[step - 1].to === 0 ? tr("Broken") : tr("Placed")} · ${clock(grid.steps[step - 1].change.at)}`
                : total
                  ? tr("Before the first change")
                  : tr("No block log changes in this area")}
            </span>
            <SegmentedControl
              className="block-view-speed"
              value={speed}
              options={SPEEDS.map((one) => ({ value: one, label: `${one}×` }))}
              onChange={setSpeed}
            />
          </div>
        )}
        <footer className="block-view-foot">
          <span className="muted">
            {shown?.missing ? tr("Some chunks here aren't saved yet, so they show as empty.") : tr("Drag to turn, right-drag to move, scroll to zoom.")}
          </span>
        </footer>
      </div>
    </div>
  );
}
