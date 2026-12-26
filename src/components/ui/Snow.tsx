import { useEffect } from "react";
import { tr } from "../../lib/i18n";
import { blow, fall, makeFlake, toggleSnow, useSnow, useSnowFits, type Flake } from "../../lib/ui/snow";
import { Icon } from "./Icon";
import "./Snow.css";

const STEP_MS = 1000 / 12;
const CELL = 8;
const ROOM = 3230;
const MOST = 1500;
const LOOK_MS = 1000;
const MARGIN = 6;
const SOLID = "button, input, textarea, select, a, p, h1, h2, h3, h4, strong, small, label, code, svg, img, span, time";
const flakes: Flake[] = [];

function Flakes() {
  useEffect(() => {
    const sheet = document.createElement("canvas");
    const pen = sheet.getContext("2d");
    if (!pen) return;
    sheet.className = "snow";
    sheet.setAttribute("aria-hidden", "true");
    const covers = document.getElementsByClassName("modal-backdrop");
    const pages = document.getElementsByClassName("workspace");
    let home: Element | null = null;
    let width = 0;
    let height = 0;
    let left = 0;
    let top = 0;
    let looked = 0;
    let across = 0;
    let taken = new Uint8Array(0);
    const look = (now: number) => {
      if (!home || now - looked < LOOK_MS) return;
      looked = now;
      across = Math.ceil(width / CELL) + 1;
      taken = new Uint8Array(across * (Math.ceil(height / CELL) + 1));
      for (const one of home.querySelectorAll(SOLID)) {
        const box = one.getBoundingClientRect();
        if (!box.width || !box.height || box.width * box.height > (width * height) / 4) continue;
        const from = Math.max(0, Math.floor((box.left - left - MARGIN) / CELL));
        const to = Math.min(across - 1, Math.floor((box.right - left + MARGIN) / CELL));
        const last = Math.min(taken.length / across - 1, Math.floor((box.bottom - top + MARGIN) / CELL));
        for (let row = Math.max(0, Math.floor((box.top - top - MARGIN) / CELL)); row <= last; row++) if (to >= from) taken.fill(1, row * across + from, row * across + to + 1);
      }
    };
    const shifted = () => {
      looked = 0;
    };
    const fit = () => {
      looked = 0;
      if (!home) return;
      sheet.style.left = "0px";
      sheet.style.top = "0px";
      const from = sheet.getBoundingClientRect();
      const to = home.getBoundingClientRect();
      const ratio = window.devicePixelRatio || 1;
      width = to.width;
      height = to.height;
      left = to.left;
      top = to.top;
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
    const watch = new ResizeObserver(fit);
    const settle = () => {
      const next = covers[covers.length - 1] ?? pages[0] ?? null;
      if (next === home && sheet.parentElement === next) return;
      watch.disconnect();
      home = next;
      if (!home) return sheet.remove();
      home.append(sheet);
      watch.observe(home);
      fit();
    };
    let moved = { x: 0, y: 0, at: 0 };
    const stir = (event: PointerEvent) => {
      const since = event.timeStamp - moved.at;
      if (since < 8) return;
      if (since < 120) {
        const speedX = ((event.clientX - moved.x) / since) * 1000;
        const speedY = ((event.clientY - moved.y) / since) * 1000;
        for (const one of flakes) blow(one, Math.hypot(one.x * width - event.clientX + left, one.y * height - event.clientY + top), speedX, speedY, since);
      }
      moved = { x: event.clientX, y: event.clientY, at: event.timeStamp };
    };
    let last = performance.now();
    let frame = 0;
    const draw = (now: number) => {
      frame = requestAnimationFrame(draw);
      if (now - last < STEP_MS) return;
      const seconds = Math.min(0.25, (now - last) / 1000);
      last = now - ((now - last) % STEP_MS);
      settle();
      look(now);
      pen.clearRect(0, 0, width, height);
      pen.fillStyle = "#fff";
      for (const one of flakes) {
        fall(one, seconds, width, height);
        const column = Math.floor((one.x * width) / CELL);
        const row = Math.floor((one.y * height) / CELL);
        if (taken[row * across + column]) continue;
        pen.globalAlpha = one.light;
        pen.fillRect(column * CELL, row * CELL, one.size, one.size);
      }
    };
    settle();
    window.addEventListener("resize", fit);
    document.addEventListener("scroll", shifted, { capture: true, passive: true });
    window.addEventListener("pointermove", stir, { passive: true });
    frame = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(frame);
      watch.disconnect();
      sheet.remove();
      window.removeEventListener("resize", fit);
      document.removeEventListener("scroll", shifted, true);
      window.removeEventListener("pointermove", stir);
    };
  }, []);
  return null;
}

export function Snow() {
  const on = useSnow();
  const fits = useSnowFits();
  return on && fits ? <Flakes /> : null;
}

export function SnowButton() {
  const on = useSnow();
  const fits = useSnowFits();
  if (!fits) return null;
  return (
    <button type="button" className={`icon-button snow-button${on ? " on" : ""}`} aria-label={tr("Snow")} aria-pressed={on} data-tip={on ? tr("Stop the snow") : tr("Let it snow")} onClick={toggleSnow}>
      <Icon name="snowflake" />
    </button>
  );
}
