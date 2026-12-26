import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";
import { readdirSync, readFileSync } from "node:fs";
import { langEditor } from "./scripts/vite-lang-editor";

const appVersion: string = JSON.parse(
  readFileSync(new URL("./src-tauri/tauri.conf.json", import.meta.url), "utf8"),
).version;

const langs = new URL("./src/lang/", import.meta.url);
const unreadyLangs = readdirSync(langs)
  .filter((name) => /^[^.]+\.json$/.test(name) && JSON.parse(readFileSync(new URL(name, langs), "utf8")).ready === false)
  .map((name) => name.replace(".json", ""));

function woff2Only(): Plugin {
  return {
    name: "woff2-only",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      for (const [name, file] of Object.entries(bundle)) {
        if (name.endsWith(".woff")) delete bundle[name];
        else if (file.type === "asset" && name.endsWith(".css") && typeof file.source === "string")
          file.source = file.source.replace(/,\s*url\([^)]*\.woff\)\s*format\(["']?woff["']?\)/g, "");
      }
    },
  };
}

const host = (globalThis as { process?: { env: Record<string, string | undefined> } }).process?.env.TAURI_DEV_HOST;

export default defineConfig(async () => ({
  plugins: [react(), woff2Only(), langEditor()],
  define: { __APP_VERSION__: JSON.stringify(appVersion), __UNREADY_LANGS__: JSON.stringify(unreadyLangs) },

  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host
      ? {
          protocol: "ws",
          host,
          port: 1421,
        }
      : undefined,
    watch: {
      ignored: ["**/src-tauri/**", "**/target/**", "**/scratchpad/**"],
    },
  },
}));
