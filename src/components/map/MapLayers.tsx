import { useEffect, useLayoutEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { tr } from "../../lib/i18n";
import { Switch } from "../primitives";
import { Icon } from "../ui/Icon";
import { drawLabels, geoOf, layersIn, num, type LabelItem, type LayerView, type ShapeHit } from "./extLayers";
import { MapPanel } from "./MapPanel";
import type { MapExtensions } from "./useMapExtensions";
import { packName } from "./packWords";

const ROOM_FOR_NAME = 44;
const CARD_WIDE = 280;

export function LayerCanvas({ layers, corner, bpp, size, names }: { layers: LayerView[]; corner: { x: number; z: number }; bpp: number; size: { w: number; h: number }; names: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const element = canvas.current;
    if (!element || !size.w) return;
    const ratio = window.devicePixelRatio || 1;
    const [wide, high] = [Math.round(size.w * ratio), Math.round(size.h * ratio)];
    if (element.width !== wide || element.height !== high) Object.assign(element, { width: wide, height: high });
    const pen = element.getContext("2d");
    if (!pen) return;
    pen.setTransform(ratio, 0, 0, ratio, 0, 0);
    pen.clearRect(0, 0, size.w, size.h);
    const left = (x: number) => (x - corner.x) / bpp;
    const top = (z: number) => (z - corner.z) / bpp;
    const [endX, endZ] = [corner.x + size.w * bpp, corner.z + size.h * bpp];
    const seen = layers.flatMap((view) => view.layer.shapes).filter((shape) => {
      const { box } = geoOf(shape);
      return box[2] >= corner.x && box[3] >= corner.z && box[0] <= endX && box[1] <= endZ;
    });
    const labels: LabelItem[] = [];
    pen.lineCap = "round";
    pen.lineJoin = "round";
    for (const shape of seen) {
      if (shape.kind !== "area" && shape.kind !== "chunks") continue;
      const { edges, runs, box, middle } = geoOf(shape);
      pen.fillStyle = `${shape.color}40`;
      pen.beginPath();
      if (shape.kind === "area") for (let at = 0; at < edges.length; at += 4) pen[at ? "lineTo" : "moveTo"](left(edges[at]), top(edges[at + 1]));
      for (let at = 0; at < runs.length; at += 4) {
        const [x, y] = [Math.round(left(runs[at])), Math.round(top(runs[at + 1]))];
        pen.rect(x, y, Math.max(2, Math.round(left(runs[at + 2])) - x), Math.max(2, Math.round(top(runs[at + 3])) - y));
      }
      pen.fill();
      pen.beginPath();
      for (let at = 0; at < edges.length; at += 4) {
        pen.moveTo(left(edges[at]), top(edges[at + 1]));
        pen.lineTo(left(edges[at + 2]), top(edges[at + 3]));
      }
      pen.strokeStyle = shape.color;
      pen.lineWidth = 2;
      pen.stroke();
      if ((box[2] - box[0]) / bpp >= ROOM_FOR_NAME) labels.push({ x: left(middle.x), y: top(middle.z), text: shape.label, color: shape.color, dot: false });
    }
    const lines = seen.filter((shape) => shape.kind === "line");
    for (const edge of [true, false]) {
      for (const shape of lines) {
        pen.beginPath();
        for (let at = 0; at + 1 < shape.at.length; at += 2) pen[at ? "lineTo" : "moveTo"](left(num(shape.at, at)), top(num(shape.at, at + 1)));
        pen.strokeStyle = edge ? "rgba(0, 0, 0, 0.7)" : shape.color;
        pen.lineWidth = shape.width + (edge ? 2.5 : 0);
        pen.stroke();
      }
    }
    for (const shape of seen) if (shape.kind === "point") labels.unshift({ x: left(num(shape.at, 0)), y: top(num(shape.at, 1)), text: shape.label, color: shape.color, dot: true });
    drawLabels(pen, names ? labels : labels.map((one) => ({ ...one, text: "" })), size.w, size.h);
  }, [layers, corner.x, corner.z, bpp, size.w, size.h, names]);
  return <canvas ref={canvas} className="map-chunks" style={{ width: `${size.w}px`, height: `${size.h}px` }} />;
}

export function LayerCard({ hit, x, y, onClose }: { hit: ShapeHit; x: number; y: number; onClose: () => void }) {
  useEffect(() => {
    const leave = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", leave, true);
    return () => window.removeEventListener("keydown", leave, true);
  }, [onClose]);
  const { shape, view } = hit;
  const spot = shape.kind === "point" ? [num(shape.at, 0), ...(shape.high.length ? [num(shape.high, 0)] : []), num(shape.at, 1)].map(Math.floor).join(", ") : "";
  return createPortal(
    <div
      className="layer-card map-float-box"
      role="dialog"
      aria-label={shape.label || view.layer.name}
      style={{ left: `${Math.max(8, Math.min(x + 12, window.innerWidth - CARD_WIDE - 8))}px`, top: `${Math.max(8, Math.min(y + 12, window.innerHeight - 90 - shape.info.length * 24))}px` }}
    >
      <div className="map-area-head">
        <span>
          <strong>{shape.label || view.layer.name}</strong>
          <small>{[shape.label ? view.layer.name : "", spot].filter(Boolean).join(" · ")}</small>
        </span>
        <button className="map-tool" aria-label={tr("Close")} data-tip={tr("Close")} onClick={onClose}>
          <Icon name="close" />
        </button>
      </div>
      {shape.info.length > 0 && (
        <dl>
          {shape.info.map(([name, value], at) => (
            <div key={at}>
              <dt>{name}</dt>
              <dd>{value}</dd>
            </div>
          ))}
        </dl>
      )}
    </div>,
    document.body,
  );
}

export function LayersPanel({ extensions, world, onGo }: { extensions: MapExtensions; world: string; onGo: (view: LayerView) => void }) {
  const { packs, layers, hidden, problems, flip, reload } = extensions;
  const broken = packs.filter((one) => problems[one.id]);
  if (!layers.length && !broken.length) return null;
  const here = new Set(layersIn(layers, world).map((one) => one.key));
  return (
    <MapPanel title={tr("Extension layers")}>
      {layers.map((view) => (
        <div className="dock-row map-layer" key={view.key}>
          <span>
            <strong>{view.layer.name}</strong>
            <small>{here.has(view.key) ? view.layer.note : tr("Nothing in this dimension")}</small>
          </span>
          <button type="button" className="world-side-icon" disabled={!here.has(view.key)} data-tip={tr("Show on the map")} aria-label={tr("Show {0} on the map", [view.layer.name])} onClick={() => onGo(view)}>
            <Icon name="compass" />
          </button>
          <Switch checked={!hidden.includes(view.key)} aria-label={view.layer.name} onChange={() => flip(view.key)} />
        </div>
      ))}
      {broken.map((one) => (
        <div className="dock-row" key={one.id}>
          <span>
            <strong>{packName(one)}</strong>
            <small>{problems[one.id]}</small>
          </span>
          <button type="button" className="world-side-icon" data-tip={tr("Try again")} aria-label={tr("Try again")} onClick={reload}>
            <Icon name="refresh" />
          </button>
        </div>
      ))}
    </MapPanel>
  );
}
