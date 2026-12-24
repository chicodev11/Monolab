import { tr } from "../../lib/i18n";
import { Dropdown } from "../ui/Dropdown";
import { Icon } from "../ui/Icon";
import { METRICS, metricLabel, type Metric } from "./chunkStats";

export type DeepTool = "fly" | "build" | "entities" | "height" | "xray" | "past" | "packs";
export type MapTool = DeepTool | "view" | "bright" | "pins" | "cross" | "grid" | "chunks" | "shot" | "sound";
export type ToolUse = { on?: boolean; open?: boolean; disabled?: boolean; tip?: string; label?: string; icon?: string; onClick: () => void };

const looks = (): [MapTool, string, string][] => [
  ["view", "box", tr("3D view")],
  ["fly", "ghost", tr("Fly around")],
  ["build", "blocks", tr("Place blocks")],
  ["entities", "paw", tr("Entities")],
  ["bright", "sun", tr("Full bright")],
  ["pins", "users", tr("Name tags")],
  ["height", "arrow-up-down", tr("Height")],
  ["xray", "pickaxe", tr("X-ray")],
  ["cross", "portal", tr("Nether")],
  ["grid", "chunk-grid", tr("Chunk borders")],
  ["chunks", "grid", tr("Loaded chunks")],
  ["past", "history", tr("Past terrain")],
  ["packs", "layers", tr("Resource packs")],
  ["shot", "image", tr("Save picture")],
  ["sound", "volume", tr("Sound")],
];

export function MapRail({ tools }: { tools: Partial<Record<MapTool, ToolUse | null | false>> }) {
  const bare = window.matchMedia("(max-width: 1280px)").matches;
  return (
    <div className="map-float map-float-layers map-float-box">
      {looks().map(([id, icon, name]) => {
        const use = tools[id];
        if (!use) return null;
        const label = use.label ?? name;
        return (
          <button
            key={id}
            className={`map-tool ${use.on || use.open ? "on" : ""}`}
            aria-label={label}
            aria-pressed={use.on}
            aria-expanded={use.open}
            data-tip={use.tip ?? (bare ? label : undefined)}
            disabled={use.disabled}
            onClick={use.onClick}
          >
            <Icon name={use.icon ?? icon} />
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

export function MapViewPick({ value, onChange }: { value: Metric | null; onChange: (next: Metric | null) => void }) {
  return (
    <div className="map-float-box map-view-box">
      <Dropdown
        className="map-view-pick"
        value={value ?? "map"}
        options={[{ value: "map", label: tr("Terrain") }, ...METRICS.map((one) => ({ value: one, label: metricLabel(one) }))]}
        onChange={(next) => onChange(next === "map" ? null : (next as Metric))}
      />
    </div>
  );
}
