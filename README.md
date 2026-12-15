# Monolab

The easiest way to run a Minecraft server for your friends on Windows.

- Make a server in a few clicks (Paper, Fabric, NeoForge, Velocity, modpacks and more), start it, and copy the address friends join with.
- Everything in one place: console, players, worlds and map, files, plugins and mods, backups, and an undo timeline.
- Let friends in from anywhere with an mnlab.cc address or a VPS tunnel, share servers with your team through Monolink, and get help from an AI agent.

![The server list](docs/shots/servers.png)

![A server's overview](docs/shots/server.png)

**Download:** [latest release](https://github.com/chicodev11/Monolab/releases/latest) · **Website:** [mnlab.cc](https://mnlab.cc)

## Build

Tauri 2 (Rust) + React + TypeScript.

```
npm install
npm run tauri dev      # run
npm run build:app      # installer
npm run build:addon    # server addons (Java 25, Rust wasm32-wasip2)
npm run check          # typecheck, lint, tests
```

License: GPL-3.0-or-later
