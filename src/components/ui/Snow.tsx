import { useEffect, useRef } from "react";
import { tr } from "../../lib/i18n";
import { fall, makeFlake, snowFits, toggleSnow, useSnow, type Flake } from "../../lib/snow";
import { Icon } from "./Icon";
import "./Snow.css";

const DOT = 32;
const ROOM = 8500;
const MOST = 320;
const flakes: Flake[] = [];

function softDot() {
  const dot = document.createElement("canvas");
  dot.width = DOT;
  dot.height = DOT;
  const pen = dot.getContext("2d");
  if (pen) {
    const glow = pen.createRadialGradient(DOT / 2, DOT / 2, 0, DOT / 2, DOT / 2, DOT / 2);
    glow.addColorStop(0, "rgba(255, 255, 255, 1)");
    glow.addColorStop(0.35, "rgba(255, 255, 255, 0.85)");
    glow.addColorStop(1, "rgba(255, 255, 255, 0)");
    pen.fillStyle = glow;
    pen.fillRect(0, 0, DOT, DOT);
  }
  return dot;
}

function Flakes() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const sheet = canvas.current;
    const home = sheet?.parentElement;
    const pen = sheet?.getContext("2d");
    if (!sheet || !home || !pen) return;
    const dot = softDot();
    let width = 0;
    let height = 0;
    const fit = () => {
      sheet.style.left = "0px";
      sheet.style.top = "0px";
      const from = sheet.getBoundingClientRect();
      const to = home.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      width = to.width;
      height = to.height;
      sheet.style.left = `${to.left - from.left}px`;
      sheet.style.top = `${to.top - from.top}px`;
      sheet.style.width = `${width}px`;
      sheet.style.height = `${height}px`;
      sheet.width = Math.round(width * ratio);
      sheet.height = Math.round(height * ratio);
      pen.setTransform(ratio, 0, 0, ratio, 0, 0);
      const want = Math.min(MOST, Math.round((width * height) / ROOM));
      while (flakes.length < want) flakes.push(makeFlake());
      flakes.length = want;
    };
    let last = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      const seconds = Math.min(0.1, Math.max(0, now - last) / 1000);
      last = now;
      pen.clearRect(0, 0, width, height);
      for (const one of flakes) {
        fall(one, seconds, height);
        pen.globalAlpha = one.light;
        pen.drawImage(dot, one.x * width + Math.sin(now / 2600 + one.phase) * one.sway, one.y * height, one.size, one.size);
      }
    };
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(home);
    window.addEventListener("resize", fit);
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      window.removeEventListener("resize", fit);
    };
  }, []);
  return <canvas ref={canvas} className="snow" aria-hidden="true" />;
}

export function Snow() {
  return useSnow() && snowFits() ? <Flakes /> : null;
}

export function SnowButton() {
  const on = useSnow();
  if (!snowFits()) return null;
  return (
    <button type="button" className={`icon-button snow-button${on ? " on" : ""}`} aria-label={tr("Snow")} aria-pressed={on} data-tip={on ? tr("Stop the snow") : tr("Let it snow")} onClick={toggleSnow}>
      <Icon name="snowflake" />
    </button>
  );
}
