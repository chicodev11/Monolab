import { describe, expect, it } from "vitest";
import trains from "../../../src-tauri/extensions/create-trains/main.js?raw";
import claims from "../../../src-tauri/extensions/land-claims/main.js?raw";

type Shape = { kind: string; world: string; points?: number[][]; chunks?: number[][]; x?: number; y?: number; z?: number; label: string; color: string; info: string[][] };
type Layer = { name: string; shapes: Shape[] };

function run(code: string, files: Record<string, unknown>) {
  const layers: Record<string, Layer> = {};
  const fits = (pattern: string, path: string) => new RegExp(`^${pattern.replace(/[.{}]/g, "\\$&").replace(/\*/g, "[^/]*")}$`).test(path);
  const monolab = {
    language: "en",
    server: { world: "world" },
    may: () => true,
    every: () => undefined,
    files: (pattern: string) => Object.keys(files).filter((path) => fits(pattern, path)),
    readNbt: (path: string) => files[path],
    readText: (path: string) => files[path],
    readJson: (path: string) => files[path],
    layer: (id: string, layer: Layer) => {
      layers[id] = layer;
    },
  };
  new Function("monolab", code)(monolab);
  return layers;
}

const at = (x: number, z: number) => ({ D: 0, Pos: [x * 2, 128, z * 2] });
const curve = { Starts: [[0, 64, 0], [10, 64, 10]], Axes: [[1, 0, 0], [0, 0, -1]] };

describe("Create railways", () => {
  const drawn = run(trains, {
    "{world}/data/create/tracks.dat": {
      data: {
        DimensionPalette: ["minecraft:overworld"],
        RailGraphs: [
          {
            Color: -9502976,
            Nodes: [
              { Location: at(-20, 0), Connections: [{ To: 1, EdgeData: {} }] },
              { Location: at(0, 0), Connections: [{ To: 0, EdgeData: {} }, { To: 2, EdgeData: { BezierConnection: curve } }] },
              { Location: at(10, 10), Connections: [{ To: 1, EdgeData: { BezierConnection: { Starts: [...curve.Starts].reverse(), Axes: [...curve.Axes].reverse() } } }] },
            ],
            Points: { "create:station": [{ Id: [1, 2, 3, 4], Name: "Home", Position: 5, Edge: [at(-20, 0), at(0, 0)] }] },
          },
        ],
        Trains: [{ Name: "Express", Station: [1, 2, 3, 4], Speed: 0.5, Carriages: [{ FirstBogey: { Points: [{ Nodes: [at(-20, 0), at(0, 0)], Position: 12 }] } }] }],
      },
    },
  });

  it("draws every track once, with round curves", () => {
    const [straight, bend] = drawn.tracks.shapes;
    expect(drawn.tracks.shapes).toHaveLength(2);
    expect(straight.points).toEqual([[-20, 64, 0], [0, 64, 0]]);
    expect(straight.color).toBe("#6eff00");
    for (const [x, , z] of bend.points ?? []) expect(Math.hypot(x, z - 10)).toBeCloseTo(10, 1);
  });

  it("puts stations and trains where they are on the track", () => {
    expect(drawn.stations.shapes[0]).toMatchObject({ label: "Home", x: -15, z: 0, info: [["Train here", "Express"]] });
    expect(drawn.trains.shapes[0]).toMatchObject({ label: "Express", x: -8, y: 64, z: 0, info: [["Carriages", "1"], ["Speed", "10.0 blocks/s"]] });
  });
});

describe("Land claims", () => {
  it("gathers claimed chunks by owner", () => {
    const drawn = run(claims, {
      "{world}/data/openpartiesandclaims/player-claims/a.nbt": { username: "bison", dimensions: { "minecraft:overworld": { claims: [{ state: { forceloaded: 1 }, positions: [{ x: 1, z: 2 }] }, { state: { forceloaded: 0 }, positions: [{ x: 2, z: 2 }] }] } } },
      "{world}/data/openpartiesandclaims/player-claims/b.nbt": { username: '"Server"', dimensions: {} },
    });
    expect(drawn.claims.shapes).toHaveLength(1);
    expect(drawn.claims.shapes[0]).toMatchObject({ label: "bison", chunks: [[1, 2], [2, 2]], info: [["Chunks", "2"], ["Kept loaded", "1"]] });
  });

  it("reads WorldGuard regions", () => {
    const text = `# note
regions:
    spawn:
        min: {x: -10.0, y: 0.0, z: -10.0}
        max: {x: 9.0, y: 255.0, z: 9.0}
        members: {}
        flags: {greeting: 'it''s: {fine}, ok', pvp: deny}
        owners:
            unique-ids: [aaa,
                bbb]
        type: cuboid
        priority: 0
    'my:lake':
        type: poly2d
        min-y: 10
        max-y: 80
        flags: {}
        owners:
            groups: [admin]
        points:
        - {x: 0, z: 0}
        - {x: 20, z: 0}
        - {x: 20, z: 20}
    __global__:
        type: global
        flags: {}
`;
    const drawn = run(claims, { "plugins/WorldGuard/worlds/world_nether/regions.yml": text, "usercache.json": [{ uuid: "aaa", name: "bison" }] });
    const [spawn, lake] = drawn.regions.shapes;
    expect(drawn.regions.shapes).toHaveLength(2);
    expect(spawn).toMatchObject({ label: "spawn", world: "minecraft:the_nether", points: [[-10, -10], [10, -10], [10, 10], [-10, 10]], info: [["Owners", "bison, Unknown"], ["Height", "0 ~ 255"]] });
    expect(lake).toMatchObject({ label: "my:lake", points: [[0.5, 0.5], [20.5, 0.5], [20.5, 20.5]], info: [["Owners", "g:admin"], ["Height", "10 ~ 80"]] });
  });
});
