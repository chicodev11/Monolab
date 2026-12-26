import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { pickFiles } from "../../lib/files/pickFile";
import { Icon } from "../ui/Icon";
import { CoreIcon } from "../ui/CoreIcon";
import { SegmentedControl } from "../primitives";
import "./IconMaker.css";

type Kind = "symbol" | "text" | "core" | "image";
type Recipe = { kind: Kind; symbol: string; text: string; back: [string, string]; ink: string; size: number };

const SYMBOLS = ["sword", "pickaxe", "axe", "shield", "skull", "mountain", "compass", "ghost", "wand", "gamepad", "coins", "heart", "hammer", "globe", "leaf", "sun", "moon", "bone", "paw", "sparkles", "package", "factory", "truck", "car", "blocks", "puzzle", "home", "users", "map", "utensils"];
const BACKS: [string, string][] = [
  ["#3a3a3a", "#1c1c1c"], ["#f2f2f2", "#c9c9c9"], ["#57b46a", "#256b3c"], ["#4f8fe0", "#24508f"], ["#d9604f", "#8a2b25"],
  ["#e0a43a", "#94601a"], ["#8a63d2", "#4a2f86"], ["#3fb0ac", "#1c6663"], ["#d66aa1", "#863560"], ["#8b6a4c", "#4d3826"],
];
const INKS = ["#ffffff", "#1c1c1c", "#ffd866", "#a9dc76", "#78dce8", "#ff8f8f"];
const SIDE = 256;
const KEY = "monolab-icon-recent";

const anyOf = <T,>(list: readonly T[]) => list[Math.floor(Math.random() * list.length)];

function readRecent(): { recipe: Recipe; url: string }[] {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(kept) ? kept.slice(0, 8) : [];
  } catch {
    return [];
  }
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((done, fail) => {
    const image = new Image();
    image.crossOrigin = "anonymous";
    image.onload = () => done(image);
    image.onerror = () => fail(new Error(tr("Couldn't read this picture.")));
    image.src = src;
  });
}

function svgUrl(node: SVGElement, ink: string) {
  const copy = node.cloneNode(true) as SVGElement;
  copy.setAttribute("xmlns", "http://www.w3.org/2000/svg");
  copy.setAttribute("width", String(SIDE));
  copy.setAttribute("height", String(SIDE));
  copy.setAttribute("style", `color:${ink}`);
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(copy))}`;
}

function paint(canvas: HTMLCanvasElement, recipe: Recipe, art: HTMLImageElement | null) {
  const pen = canvas.getContext("2d");
  if (!pen) return;
  pen.clearRect(0, 0, SIDE, SIDE);
  const fill = pen.createLinearGradient(0, 0, 0, SIDE);
  fill.addColorStop(0, recipe.back[0]);
  fill.addColorStop(1, recipe.back[1]);
  pen.fillStyle = fill;
  pen.fillRect(0, 0, SIDE, SIDE);
  const room = (SIDE * recipe.size) / 100;
  if (recipe.kind === "text") {
    const word = recipe.text.trim() || "A";
    pen.font = `800 ${SIDE}px "Inter Variable", "Segoe UI", sans-serif`;
    const wide = pen.measureText(word).width;
    const px = Math.min(room * 1.1, (SIDE * room) / wide);
    pen.font = `800 ${px}px "Inter Variable", "Segoe UI", sans-serif`;
    pen.fillStyle = recipe.ink;
    pen.textAlign = "center";
    pen.textBaseline = "alphabetic";
    const box = pen.measureText(word);
    pen.fillText(word, SIDE / 2, SIDE / 2 + (box.actualBoundingBoxAscent - box.actualBoundingBoxDescent) / 2);
    return;
  }
  if (!art) return;
  const scale = recipe.kind === "image" ? Math.max(room / art.width, room / art.height) : Math.min(room / art.width, room / art.height);
  const width = art.width * scale;
  const height = art.height * scale;
  pen.imageSmoothingQuality = "high";
  pen.drawImage(art, (SIDE - width) / 2, (SIDE - height) / 2, width, height);
}

function Small({ from, side, stamp }: { from: HTMLCanvasElement | null; side: number; stamp: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !from) return;
    pen.clearRect(0, 0, side, side);
    pen.imageSmoothingQuality = "high";
    pen.drawImage(from, 0, 0, side, side);
  }, [from, side, stamp]);
  return <canvas ref={canvas} width={side} height={side} style={{ width: side, height: side }} />;
}

export function IconMaker({ server, onClose, onDone }: { server: { id: string; name: string; core: string }; onClose: () => void; onDone: (icon: string) => void }) {
  const [recipe, setRecipe] = useState<Recipe>({ kind: "symbol", symbol: "sword", text: server.name.trim().slice(0, 1).toUpperCase() || "A", back: BACKS[0], ink: INKS[0], size: 60 });
  const [art, setArt] = useState<HTMLImageElement | null>(null);
  const [upload, setUpload] = useState<HTMLImageElement | null>(null);
  const [recent, setRecent] = useState(readRecent);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [stamp, setStamp] = useState(0);
  const [board, setBoard] = useState<HTMLCanvasElement | null>(null);
  const source = useRef<HTMLSpanElement>(null);
  const change = (part: Partial<Recipe>) => setRecipe((now) => ({ ...now, ...part }));

  useEffect(() => {
    if (recipe.kind !== "symbol" && recipe.kind !== "core") return;
    let gone = false;
    const svg = source.current?.querySelector("svg");
    const pictures = [...(source.current?.querySelectorAll("img") ?? [])];
    const src = pictures.length ? (pictures.find((one) => one.classList.contains("on-dark")) ?? pictures[0]).src : svg ? svgUrl(svg, recipe.ink) : "";
    if (!src) return;
    loadImage(src).then(
      (image) => !gone && setArt(image),
      (cause) => !gone && setError(String(cause instanceof Error ? cause.message : cause)),
    );
    return () => {
      gone = true;
    };
  }, [recipe.kind, recipe.symbol, recipe.ink]);

  useLayoutEffect(() => {
    if (!board) return;
    paint(board, recipe, recipe.kind === "image" ? upload : art);
    setStamp((now) => now + 1);
  }, [board, recipe, art, upload]);

  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      onClose();
    };
    document.addEventListener("keydown", key, true);
    return () => document.removeEventListener("keydown", key, true);
  }, [onClose]);

  const choosePicture = async () => {
    const [file] = await pickFiles("image/png,image/jpeg,image/webp");
    if (!file) return;
    try {
      setError("");
      setUpload(await loadImage(`data:image/*;base64,${file.data}`));
      change({ kind: "image", size: 100 });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const pickKind = (kind: Kind) => {
    if (kind === "image" && !upload) void choosePicture();
    else change({ kind, size: kind === "image" ? 100 : kind === "core" ? 70 : 60 });
  };

  const shuffle = () => {
    const back = anyOf(BACKS.filter((one) => one !== recipe.back));
    change({ kind: "symbol", symbol: anyOf(SYMBOLS.filter((one) => one !== recipe.symbol)), back, ink: back === BACKS[1] ? INKS[1] : INKS[0], size: 60 });
  };

  const save = async () => {
    if (!board) return;
    setBusy(true);
    setError("");
    try {
      const url = board.toDataURL("image/png");
      const made = await commands.setServerIconUpload(server.id, "icon.png", url.slice(url.indexOf(",") + 1));
      if (recipe.kind !== "image") {
        const small = document.createElement("canvas");
        small.width = small.height = 64;
        small.getContext("2d")?.drawImage(board, 0, 0, 64, 64);
        const same = JSON.stringify(recipe);
        const next = [{ recipe, url: small.toDataURL("image/png") }, ...recent.filter((one) => JSON.stringify(one.recipe) !== same)].slice(0, 8);
        setRecent(next);
        try {
          localStorage.setItem(KEY, JSON.stringify(next));
        } catch {}
      }
      onDone(made);
      onClose();
    } catch (cause) {
      setError(trBack(String(cause)));
    } finally {
      setBusy(false);
    }
  };

  const tinted = recipe.kind === "symbol" || recipe.kind === "text";
  return createPortal(
    <div className="modal-backdrop roomy" onClick={() => !busy && onClose()}>
      <div className="add-modal icon-maker" role="dialog" aria-modal="true" aria-label={tr("Make an icon")} onClick={(event) => event.stopPropagation()}>
        <div className="tool-top">
          <p><strong>{tr("Make an icon")}</strong> · {server.name}</p>
          <button className="close in-flow" aria-label={tr("Close")} disabled={busy} onClick={onClose}><Icon name="close" /></button>
        </div>
        <div className="im-body">
          <div className="im-look">
            <canvas ref={setBoard} className="im-board" width={SIDE} height={SIDE} role="img" aria-label={tr("Preview")} />
            <div className="im-sizes">
              {[64, 32, 16].map((side) => (
                <figure key={side}>
                  <Small from={board} side={side} stamp={stamp} />
                  <figcaption>{side}px</figcaption>
                </figure>
              ))}
            </div>
            <button type="button" className="button secondary" onClick={shuffle}><Icon name="refresh" />{tr("Surprise me")}</button>
          </div>
          <div className="im-controls">
            <section>
              <h4>{tr("Picture")}</h4>
              <SegmentedControl
                value={recipe.kind}
                onChange={pickKind}
                options={[
                  { value: "symbol", label: tr("Symbol") },
                  { value: "text", label: tr("Letters") },
                  { value: "core", label: tr("Core logo") },
                  { value: "image", label: tr("Image") },
                ]}
              />
              {recipe.kind === "symbol" && (
                <div className="im-symbols">
                  {SYMBOLS.map((one) => (
                    <button key={one} type="button" className={recipe.symbol === one ? "on" : ""} aria-label={one} aria-pressed={recipe.symbol === one} onClick={() => change({ symbol: one })}>
                      <Icon name={one} />
                    </button>
                  ))}
                </div>
              )}
              {recipe.kind === "text" && <input className="im-text" aria-label={tr("Letters")} maxLength={4} value={recipe.text} onChange={(event) => change({ text: event.target.value })} />}
              {recipe.kind === "image" && (
                <button type="button" className="button secondary" onClick={() => void choosePicture()}><Icon name="image" />{tr("Choose another image")}</button>
              )}
            </section>
            <section>
              <h4>{tr("Background")}</h4>
              <div className="im-swatches">
                {BACKS.map((one) => (
                  <button key={one[0]} type="button" className={recipe.back[0] === one[0] && recipe.back[1] === one[1] ? "on" : ""} aria-label={one[0]} aria-pressed={recipe.back[0] === one[0]} style={{ background: `linear-gradient(${one[0]}, ${one[1]})` }} onClick={() => change({ back: one })} />
                ))}
                <label className="im-custom" data-tip={tr("Pick a color")}>
                  <Icon name="plus" />
                  <input type="color" aria-label={tr("Pick a color")} value={recipe.back[0]} onChange={(event) => change({ back: [event.target.value, event.target.value] })} />
                </label>
              </div>
            </section>
            {tinted && (
              <section>
                <h4>{tr("Picture color")}</h4>
                <div className="im-swatches">
                  {INKS.map((one) => (
                    <button key={one} type="button" className={recipe.ink === one ? "on" : ""} aria-label={one} aria-pressed={recipe.ink === one} style={{ background: one }} onClick={() => change({ ink: one })} />
                  ))}
                  <label className="im-custom" data-tip={tr("Pick a color")}>
                    <Icon name="plus" />
                    <input type="color" aria-label={tr("Pick a color")} value={recipe.ink} onChange={(event) => change({ ink: event.target.value })} />
                  </label>
                </div>
              </section>
            )}
            <section>
              <h4>{tr("Size")}</h4>
              <input className="memory-slider im-size" type="range" min={30} max={100} step={5} aria-label={tr("Size")} value={recipe.size} onChange={(event) => change({ size: Number(event.target.value) })} />
            </section>
            {recent.length > 0 && (
              <section>
                <h4>{tr("Recently made")}</h4>
                <div className="im-recent">
                  {recent.map((one, at) => (
                    <button key={at} type="button" aria-label={tr("Use again")} data-tip={tr("Use again")} onClick={() => setRecipe(one.recipe)}><img src={one.url} alt="" /></button>
                  ))}
                </div>
              </section>
            )}
          </div>
        </div>
        {error && <p className="modal-error">{error}</p>}
        <div className="modal-actions">
          <button type="button" className="button ghost" disabled={busy} onClick={onClose}>{tr("Cancel")}</button>
          <button type="button" className="button primary" disabled={busy} onClick={() => void save()}>{tr("Use this icon")}</button>
        </div>
        <span ref={source} className="im-source" aria-hidden>{recipe.kind === "core" ? <CoreIcon core={server.core} /> : <Icon name={recipe.symbol} />}</span>
      </div>
    </div>,
    document.body,
  );
}
