import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { BlockBox } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import { build, dispose, makeGrid, makePainter, reducedMotion, shaded, type Painter } from "./BlockView3D";
import "./BlockView3D.css";

const TILE = 128;
const SPAN = 5;
const AT_ONCE = 3;
const FOV = 45;
export const DEEP_SPAN = 512;
const LEAVE_SPAN = DEEP_SPAN * 1.7;

type Tile = { group: THREE.Group | null; painter: Painter | null; gone: boolean };

function groundOf(box: BlockBox) {
  const raw = atob(box.cells);
  const layer = box.width * box.depth;
  let sum = 0;
  let count = 0;
  for (let column = 0; column < layer; column += 7) {
    for (let y = box.height - 1; y >= 0; y--) {
      const at = (y * layer + column) * 2;
      if (raw.charCodeAt(at) | raw.charCodeAt(at + 1)) {
        sum += y + 1;
        count++;
        break;
      }
    }
  }
  return count ? box.y + sum / count : null;
}

function distanceFor(span: number, aspect: number) {
  return span / (2 * Math.tan((FOV * Math.PI) / 360) * Math.max(aspect, 0.3));
}

export function WorldView3D({ serverId, world, center, span, onExit }: {
  serverId: string;
  world: string;
  center: { x: number; z: number };
  span: number;
  onExit: (x: number, z: number, span: number) => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  const exit = useRef(onExit);
  useEffect(() => {
    exit.current = onExit;
  }, [onExit]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [where, setWhere] = useState({ x: Math.round(center.x), z: Math.round(center.z) });

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const origin = { x: Math.round(center.x), z: Math.round(center.z) };
    const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    renderer.setPixelRatio(window.devicePixelRatio);
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    element.appendChild(renderer.domElement);
    const scene = new THREE.Scene();
    scene.add(new THREE.HemisphereLight(0xdfe8ff, 0x8c8478, 1.15));
    const reach = (TILE * SPAN * Math.SQRT2) / 2 + 16;
    const sunWay = new THREE.Vector3(-0.7, 1, 0.25).normalize();
    const sun = new THREE.DirectionalLight(0xfff6e8, 2.8);
    sun.castShadow = true;
    sun.shadow.mapSize.set(4096, 4096);
    Object.assign(sun.shadow.camera, { left: -reach, right: reach, top: reach, bottom: -reach, near: 1, far: reach * 4 });
    sun.shadow.camera.updateProjectionMatrix();
    sun.shadow.bias = -0.0005;
    sun.shadow.normalBias = 0.04;
    sun.shadow.radius = 2;
    scene.add(sun, sun.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.35);
    fill.position.set(0.6, 0.4, -0.7);
    scene.add(fill);

    const width = element.clientWidth || 1;
    const height = element.clientHeight || 1;
    const camera = new THREE.PerspectiveCamera(FOV, width / height, 0.5, 8000);
    const leaveAt = distanceFor(LEAVE_SPAN, width / height);
    const ground = { y: 64, known: false };
    camera.position.set(0, ground.y + distanceFor(span, width / height), 0.01);
    const controls = new OrbitControls(camera, renderer.domElement);
    controls.target.set(0, ground.y, 0);
    controls.enableDamping = !reducedMotion();
    controls.screenSpacePanning = false;
    controls.zoomToCursor = true;
    controls.maxPolarAngle = Math.PI * 0.47;
    controls.maxDistance = leaveAt * 1.05;
    controls.mouseButtons = { LEFT: THREE.MOUSE.PAN, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.ROTATE };
    controls.update();

    const textures = new Map<string, THREE.Texture>();
    const tiles = new Map<string, Tile>();
    let busy = 0;
    let closed = false;
    let left = false;
    let frame = 0;
    let lastPlace = "";

    const keep = () => {
      const x = controls.target.x + origin.x;
      const z = controls.target.z + origin.z;
      const tx = Math.floor(x / TILE) - (SPAN >> 1);
      const tz = Math.floor(z / TILE) - (SPAN >> 1);
      return { x, z, tx, tz };
    };
    const follow = () => {
      sun.target.position.copy(controls.target);
      sun.position.copy(controls.target).addScaledVector(sunWay, reach * 2);
    };
    const draw = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        if (controls.update()) draw();
        follow();
        renderer.render(scene, camera);
      });
    };
    const load = (key: string, tx: number, tz: number) => {
      const tile: Tile = { group: null, painter: null, gone: false };
      tiles.set(key, tile);
      busy++;
      const area = { world, x0: tx * TILE, y0: -64, z0: tz * TILE, x1: tx * TILE + TILE - 1, y1: 319, z1: tz * TILE + TILE - 1 };
      void commands
        .blockBox(serverId, area, [])
        .then(async (box) => {
          if (tile.gone || closed) return;
          const skins = await commands.blockSkins(serverId, box.names).catch(() => null);
          if (tile.gone || closed) return;
          if (!ground.known) {
            const found = groundOf(box);
            if (found !== null && Math.abs(controls.target.x + origin.x - (tx + 0.5) * TILE) <= TILE && Math.abs(controls.target.z + origin.z - (tz + 0.5) * TILE) <= TILE) {
              ground.known = true;
              const shift = found - controls.target.y;
              controls.target.y += shift;
              camera.position.y += shift;
            }
          }
          tile.painter = skins ? makePainter(box, skins, draw, textures) : null;
          const group = build(makeGrid(box, []), "after", tile.painter);
          group.position.set(box.x - origin.x, box.y, box.z - origin.z);
          tile.group = shaded(group);
          scene.add(group);
          setLoading(false);
          draw();
        })
        .catch((failure) => {
          if (!closed && !tile.gone) setError(String(failure));
        })
        .finally(() => {
          busy--;
          if (!closed) pump();
        });
    };
    const pump = () => {
      const { x, z, tx, tz } = keep();
      const wanted: { key: string; tx: number; tz: number; far: number }[] = [];
      for (let ax = tx; ax < tx + SPAN; ax++)
        for (let az = tz; az < tz + SPAN; az++) {
          const key = `${ax},${az}`;
          if (!tiles.has(key)) wanted.push({ key, tx: ax, tz: az, far: Math.hypot((ax + 0.5) * TILE - x, (az + 0.5) * TILE - z) });
        }
      for (const [key, tile] of tiles) {
        const [ax, az] = key.split(",").map(Number);
        if (ax >= tx - 1 && ax <= tx + SPAN && az >= tz - 1 && az <= tz + SPAN) continue;
        tile.gone = true;
        if (tile.group) {
          scene.remove(tile.group);
          dispose(tile.group);
        }
        tile.painter?.dispose();
        tiles.delete(key);
      }
      wanted.sort((a, b) => a.far - b.far);
      for (const one of wanted) {
        if (busy >= AT_ONCE) break;
        load(one.key, one.tx, one.tz);
      }
    };
    const moved = () => {
      draw();
      const { x, z, tx, tz } = keep();
      const place = `${tx},${tz}`;
      if (place !== lastPlace) {
        lastPlace = place;
        pump();
      }
      setWhere({ x: Math.round(x), z: Math.round(z) });
      if (!left && camera.position.distanceTo(controls.target) >= leaveAt) {
        left = true;
        exit.current(x, z, LEAVE_SPAN);
      }
    };
    controls.addEventListener("change", moved);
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
    moved();
    return () => {
      closed = true;
      watch.disconnect();
      cancelAnimationFrame(frame);
      controls.dispose();
      for (const tile of tiles.values()) tile.painter?.dispose();
      dispose(scene);
      for (const one of textures.values()) one.dispose();
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [serverId, world, center, span]);

  return (
    <div className="block-view-inline">
      <div className="block-view-bar">
        <code className="block-view-coords">{`X ${where.x} · Z ${where.z}`}</code>
        <button type="button" className="button secondary small" onClick={() => onExit(where.x, where.z, LEAVE_SPAN)}>
          <Icon name="map" />
          {tr("Back to the map")}
        </button>
      </div>
      <div className="block-view-stage">
        <div ref={host} className="block-view-canvas" />
        {error ? <p className="block-view-note">{error}</p> : loading ? <p className="block-view-note">{tr("Reading world files…")}</p> : null}
      </div>
      <footer className="block-view-foot">
        <span className="muted">{tr("Drag to move, right-drag to turn, scroll to zoom. Zoom out to go back to the map.")}</span>
      </footer>
    </div>
  );
}
