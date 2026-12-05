import fs from "node:fs";
import path from "node:path";
import postcss from "postcss";

const root = path.resolve(import.meta.dirname, "..");
const baselineFile = path.join(root, "scripts/css-check-baseline.json");
const update = process.argv.includes("--update");

const appEntry = path.join(root, "src/App.css");
const chain = [...fs.readFileSync(appEntry, "utf8").matchAll(/@import\s+"([^"]+)"/g)].map((m) => path.resolve(path.dirname(appEntry), m[1]));
const walk = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(dir, e.name)) : e.name.endsWith(".css") ? [path.join(dir, e.name)] : []));
const groups = [chain, ...walk(path.join(root, "src/components")).map((f) => [f])];

const normSel = (s) => s.replace(/\s+/g, " ").replace(/\s*([>~])\s*/g, "$1").trim();
const ctxOf = (node) => {
  const parts = [];
  for (let p = node.parent; p && p.type !== "root"; p = p.parent) parts.unshift(p.type === "atrule" ? "@" + p.name + " " + p.params.replace(/\s+/g, " ").trim() : "&" + p.selector);
  return parts.join("|");
};
const where = (node) => path.relative(root, node.source.input.file).replaceAll("\\", "/") + ":" + node.source.start.line;

const dead = [];
let duplicates = 0;
const duplicateList = [];
for (const files of groups) {
  const entries = [];
  const seen = new Map();
  for (const file of files) {
    postcss.parse(fs.readFileSync(file, "utf8"), { from: file }).walkRules((rule) => {
      if (rule.parent?.type === "atrule" && /keyframes/.test(rule.parent.name)) return;
      const ctx = ctxOf(rule);
      const sels = rule.selectors.map(normSel);
      const key = ctx + "##" + sels.join(",");
      if (seen.has(key)) {
        duplicates++;
        const id = path.relative(root, file).replaceAll("\\", "/") + " " + (ctx ? ctx + " " : "") + sels.join(", ");
        duplicateList.push({ id, line: where(rule) + " repeats " + seen.get(key) + "  " + rule.selector.replace(/\s+/g, " ") });
      } else seen.set(key, where(rule));
      rule.each((n) => {
        if (n.type === "decl") entries.push({ n, ctx, sels, prop: n.prop.toLowerCase(), imp: !!n.important });
      });
    });
  }
  const best = new Map();
  for (let i = entries.length - 1; i >= 0; i--) {
    const e = entries[i];
    const winners = e.sels.map((s) => best.get(e.ctx + "##" + s + "##" + e.prop));
    if (winners.every((w) => w && (w.imp || !e.imp))) dead.push(where(e.n) + " " + e.prop + " is always overridden by " + where(winners[0].n));
    for (const s of e.sels) {
      const k = e.ctx + "##" + s + "##" + e.prop;
      const w = best.get(k);
      if (!w || e.imp || !w.imp) best.set(k, e);
    }
  }
}

const codeFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? codeFiles(path.join(dir, e.name)) : /\.(tsx?|mts)$/.test(e.name) ? [path.join(dir, e.name)] : []));
const code = [...codeFiles(path.join(root, "src")), path.join(root, "index.html")].filter((f) => fs.existsSync(f)).map((f) => fs.readFileSync(f, "utf8")).join("\n");
const tokens = new Set(code.match(/[A-Za-z][\w-]*/g));
const prefixes = [...new Set([...code.matchAll(/([A-Za-z][\w-]*)\$\{/g)].map((m) => m[1]))];
const usedClass = (c) => !c.includes("-") || tokens.has(c) || prefixes.some((p) => c.startsWith(p));
const unused = [];
for (const file of [...chain, ...walk(path.join(root, "src/components"))]) {
  postcss.parse(fs.readFileSync(file, "utf8"), { from: file }).walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes/.test(rule.parent.name)) return;
    for (const s of rule.selectors) {
      const outer = s.replace(/:(not|is|where|has|matches)\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\)/g, "");
      const gone = (outer.match(/\.[A-Za-z][\w-]*/g) || []).map((x) => x.slice(1)).filter((c) => !usedClass(c));
      if (gone.length) unused.push(where(rule) + " " + s.replace(/\s+/g, " ") + "  (" + gone.join(", ") + ")");
    }
  });
}

const stored = fs.existsSync(baselineFile) ? JSON.parse(fs.readFileSync(baselineFile, "utf8")) : null;
const allowed = Array.isArray(stored) ? new Set(stored) : null;
if (update) {
  fs.writeFileSync(baselineFile, JSON.stringify([...new Set(duplicateList.map((d) => d.id))].sort(), null, 2) + "\n");
  console.log("Recorded " + duplicates + " repeated selectors as known.");
}
let failed = false;
if (dead.length) {
  failed = true;
  console.log("Declarations that never apply (edit the rule that wins instead of adding another):");
  for (const line of dead) console.log("  - " + line);
}
if (unused.length) {
  failed = true;
  console.log("Selectors for classes no component uses (delete them):");
  for (const line of unused) console.log("  - " + line);
}
const fresh = allowed && !update ? duplicateList.filter((d) => !allowed.has(d.id)) : [];
if (fresh.length) {
  failed = true;
  console.log("New repeated selectors. Add to the existing rule instead of repeating the selector:");
  for (const d of fresh) console.log("  - " + d.line);
}
if (process.argv.includes("--list")) for (const d of duplicateList) console.log("  = " + d.line);
console.log("css check: " + dead.length + " dead declarations, " + unused.length + " unused selectors, " + duplicates + " repeated selectors, " + fresh.length + " new");
if (failed) process.exit(1);
