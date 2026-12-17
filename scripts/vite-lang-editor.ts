import { readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Plugin } from "vite";

type Doc = Record<string, unknown>;

const root = fileURLToPath(new URL("../src/", import.meta.url));
const langDir = join(root, "lang");
let lastWrite = 0;

function readDoc(name: string): { doc: Doc; eol: string } {
  const text = readFileSync(join(langDir, name), "utf8");
  return { doc: JSON.parse(text) as Doc, eol: text.includes("\r\n") ? "\r\n" : "\n" };
}

function writeDoc(name: string, doc: Doc, eol: string) {
  lastWrite = Date.now();
  writeFileSync(join(langDir, name), (JSON.stringify(doc, null, 2) + "\n").replace(/\n/g, eol));
}

function tables(doc: Doc): Record<string, unknown>[] {
  return [doc, ...Object.values(doc).filter((one): one is Record<string, unknown> => typeof one === "object" && one !== null)];
}

function lookup(doc: Doc, key: string): string | null {
  for (const table of tables(doc)) if (typeof table[key] === "string") return table[key] as string;
  return null;
}

function rename(table: Record<string, unknown>, from: string, to: string, value: string) {
  const entries = Object.entries(table);
  for (const name of Object.keys(table)) delete table[name];
  let placed = false;
  for (const [name, one] of entries) {
    if (name === to && from !== to) continue;
    if (name === from) {
      if (!placed) table[to] = value;
      placed = true;
    } else table[name] = one;
  }
}

function setValue(doc: Doc, from: string, to: string, value: string) {
  let found = false;
  for (const table of tables(doc)) {
    if (typeof table[from] === "string") {
      rename(table, from, to, value);
      found = true;
    }
  }
  if (!found) doc[to] = value;
}

function codeFiles(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name !== "lang") codeFiles(path, out);
    } else if (/\.tsx?$/.test(name) && !name.endsWith(".test.ts") && !path.endsWith(join("lib", "bindings.ts"))) out.push(path);
  }
  return out;
}

function replaceInCode(from: string, to: string): number {
  const before = JSON.stringify(from);
  const after = JSON.stringify(to);
  let changed = 0;
  for (const file of codeFiles(root)) {
    const text = readFileSync(file, "utf8");
    if (!text.includes(before)) continue;
    writeFileSync(file, text.split(before).join(after));
    changed++;
  }
  return changed;
}

function body(req: NodeJS.ReadableStream): Promise<string> {
  return new Promise((done, fail) => {
    let text = "";
    req.on("data", (chunk) => (text += chunk));
    req.on("end", () => done(text));
    req.on("error", fail);
  });
}

export function langEditor(): Plugin {
  return {
    name: "monolab-lang-editor",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/__lang/get", (req, res) => {
        res.setHeader("Content-Type", "application/json");
        const key = new URL(req.url ?? "", "http://x").searchParams.get("key") ?? "";
        try {
          const en = lookup(readDoc("en.json").doc, key);
          const ko = lookup(readDoc("ko.json").doc, key);
          res.end(JSON.stringify({ keyed: en !== null, en: en ?? key, ko }));
        } catch (error) {
          res.statusCode = 500;
          res.end(JSON.stringify({ message: String(error) }));
        }
      });
      server.middlewares.use("/__lang/set", (req, res) => {
        const reply = (status: number, payload: object) => {
          res.statusCode = status;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify(payload));
        };
        if (req.method !== "POST") return reply(405, { message: "POST only" });
        void body(req).then((text) => {
          try {
            const { key, en, ko } = JSON.parse(text) as { key: unknown; en: unknown; ko: unknown };
            if (typeof key !== "string" || typeof en !== "string" || typeof ko !== "string" || !key || !en.trim()) return reply(400, { message: "bad entry" });
            const english = readDoc("en.json");
            const korean = readDoc("ko.json");
            const keyed = lookup(english.doc, key) !== null;
            let files = 0;
            let next = key;
            if (keyed) {
              setValue(english.doc, key, key, en);
              writeDoc("en.json", english.doc, english.eol);
            } else if (en !== key) {
              files = replaceInCode(key, en);
              if (!files) return reply(404, { message: "not found in code" });
              next = en;
            }
            setValue(korean.doc, key, next, ko);
            writeDoc("ko.json", korean.doc, korean.eol);
            reply(200, { key: next, files });
          } catch (error) {
            reply(500, { message: String(error) });
          }
        });
      });
    },
    handleHotUpdate(ctx) {
      if (ctx.file.replace(/\\/g, "/").includes("/src/lang/") && Date.now() - lastWrite < 3000) return [];
    },
  };
}
