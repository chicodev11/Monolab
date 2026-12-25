import { useState, type ReactNode } from "react";
import type { BlockProposal } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Button, IconButton, SegmentedControl, Switch } from "../primitives";
import { Icon } from "../ui/Icon";
import "../studio/Studio.css";
import { ItemField, ItemPickerSource } from "../studio/StudioItemPicker";
import { PaletteRow, StateRows, useProps, type Palette } from "./BlockPalette";
import { SHAPES, type Shape } from "./placing";
import { requestText } from "./agentBuild";
import { MOST_SIDE, clipOf, decodeCells, holdClip, placedArea, topOf, useBlockClip } from "./blockClip";
import { MOST_BLOCKS, areaOf, blocksIn, editsIn, sidesOf, type AreaAct, type Build, type BuildMode, type Cell } from "./blockBuild";
import { MapPanel } from "./MapPanel";
import { ProposalLines, useProposalAnswer } from "./ProposalPanel";
import type { useBlockEdits } from "./useBlockEdits";

const AXES = ["X", "Y", "Z"];

function Corner({ label, value, onChange }: { label: string; value: Cell; onChange: (next: Cell) => void }) {
  return (
    <div className="build-corner">
      <span>{label}</span>
      {value.map((one, axis) => (
        <input
          key={axis}
          type="number"
          value={one}
          aria-label={`${label} ${AXES[axis]}`}
          onChange={(event) => {
            const typed = Math.round(Number(event.target.value));
            if (Number.isFinite(typed)) onChange(value.map((was, at) => (at === axis ? typed : was)) as Cell);
          }}
        />
      ))}
    </div>
  );
}

export type Craft = "blocks" | "copy" | "agent";
type Edits = ReturnType<typeof useBlockEdits>;

export function BuildDock({ craft, onCraft, agent, why, children }: { agent: boolean; craft: Craft; onCraft: (next: Craft) => void; why: string; children: ReactNode }) {
  return (
    <>
      <SegmentedControl<Craft>
        value={craft}
        onChange={onCraft}
        options={[
          { value: "blocks", label: tr("Blocks") },
          { value: "copy", label: tr("Copy") },
          ...(agent ? [{ value: "agent" as const, label: tr("Agent") }] : []),
        ]}
      />
      {why ? <p className="world-side-empty">{why}</p> : children}
    </>
  );
}

function Corners({ build, onBuild }: { build: Build; onBuild: (next: Build) => void }) {
  if (!build.from || !build.to) return null;
  return (
    <>
      <Corner label={tr("Corner 1")} value={build.from} onChange={(from) => onBuild({ ...build, from })} />
      <Corner label={tr("Corner 2")} value={build.to} onChange={(to) => onBuild({ ...build, to })} />
      <p>{tr("Size {0}", [sidesOf(areaOf(build.from, build.to)).join(" × ")])}</p>
    </>
  );
}

function EditState({ edits }: { edits: Edits }) {
  const total = edits.work?.state?.total ?? 0;
  return (
    <>
      {edits.work && (
        <div className="trim-progress" role="status">
          <span>{edits.work.undo ? tr("Undoing…") : tr("Placing blocks…")}</span>
          <div className="trim-bar">
            <div className="trim-bar-fill" style={{ width: `${total ? Math.min(100, ((edits.work.state?.done ?? 0) / total) * 100) : 0}%` }} />
          </div>
        </div>
      )}
      {edits.error ? <p className="build-error">{edits.error}</p> : edits.note && <p role="status">{edits.note}</p>}
    </>
  );
}

function UndoButton({ edits }: { edits: Edits }) {
  return (
    <span className="build-undo">
      <IconButton icon="undo" label={tr("Undo (Ctrl+Z)")} disabled={!edits.canUndo || !!edits.work} onClick={() => void edits.undo()} />
      <IconButton icon="redo" label={tr("Redo (Ctrl+Y)")} disabled={!edits.canRedo || !!edits.work} onClick={() => void edits.redo()} />
    </span>
  );
}

function HeightRow({ build, onBuild }: { build: Build; onBuild: (next: Build) => void }) {
  if (!build.from || !build.to) return null;
  return (
    <div className="dock-row">
      <span>
        <strong>{tr("Height")}</strong>
        <small>{sidesOf(areaOf(build.from, build.to))[1]}</small>
      </span>
      <span className="build-steps">
        <IconButton icon="minus" label={tr("Lower (Page Down)")} onClick={() => onBuild(raised(build, -1))} />
        <IconButton icon="plus" label={tr("Higher (Page Up)")} onClick={() => onBuild(raised(build, 1))} />
      </span>
    </div>
  );
}

function Keys({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="build-keys">
      {rows.map(([keys, what]) => (
        <div key={keys}>
          <dt>
            <kbd>{keys}</kbd>
          </dt>
          <dd>{what}</dd>
        </div>
      ))}
    </dl>
  );
}

const pickHelp = (build: Build) => (!build.from ? tr("Click one corner of the area.") : !build.to ? tr("Click the opposite corner.") : "");

export function raised(build: Build, by: number): Build {
  if (!build.from || !build.to) return build;
  return { ...build, to: [build.to[0], build.to[1] + by, build.to[2]] };
}

export function BuildPanel({ build, serverId, version, edits, palette, onBuild, onPick }: { build: Build; serverId: string; version: string; edits: Edits; palette: Palette; onBuild: (next: Build) => void; onPick: (at: number) => void }) {
  const all = editsIn(build);
  const tooBig = all.length > 0 && blocksIn(all) > MOST_BLOCKS;
  const props = useProps(serverId, build.block);
  const help = build.mode === "place" ? tr("Click a block to place one against that side. Hold Shift and drag to place many.") : build.mode === "break" ? tr("Click a block to remove it. Hold Shift and drag to remove many.") : !build.from ? tr("Click one corner of the area, or hold Shift and drag across it.") : pickHelp(build);
  const acts: Record<AreaAct, string> = { fill: tr("Fill"), replace: tr("Replace"), clear: tr("Clear blocks") };
  const shapes: Record<Shape, string> = { box: tr("Solid"), walls: tr("Walls"), hollow: tr("Hollow box"), cylinder: tr("Cylinder"), sphere: tr("Sphere"), line: tr("Line") };
  const area = build.mode === "area";
  const usesBlock = build.mode !== "break" && !(area && build.act === "clear");
  return (
    <MapPanel title={tr("Place blocks")}>
      <ItemPickerSource version={version || null} studio={[]} items={[build.block.split("[")[0], build.only, ...palette.blocks.map((one) => one.split("[")[0])]} blocks server={serverId}>
        <SegmentedControl<BuildMode>
          value={build.mode}
          onChange={(mode) => onBuild({ ...build, mode })}
          options={[
            { value: "place", label: tr("Place") },
            { value: "break", label: tr("Break") },
            { value: "area", label: tr("Area") },
          ]}
        />
        {usesBlock && <PaletteRow palette={palette} onPick={onPick} />}
        {area && (
          <>
            <SegmentedControl<AreaAct> value={build.act} onChange={(act) => onBuild({ ...build, act })} options={(Object.keys(acts) as AreaAct[]).map((value) => ({ value, label: acts[value] }))} />
            <div className="build-shapes" role="radiogroup" aria-label={tr("Shape")}>
              {SHAPES.map((one) => (
                <button key={one} type="button" role="radio" aria-checked={one === build.shape} className={`icon-button${one === build.shape ? " on" : ""}`} data-tip={shapes[one]} aria-label={shapes[one]} onClick={() => onBuild({ ...build, shape: one })}>
                  <Icon name={`shape-${one}`} />
                </button>
              ))}
              <span>{shapes[build.shape]}</span>
            </div>
          </>
        )}
        {area && build.act === "replace" && <ItemField label={tr("Block to replace")} value={build.only} placeholder="dirt" empty={false} onChange={(only) => onBuild({ ...build, only })} />}
        {usesBlock && (
          <>
            <ItemField label={area && build.act === "replace" ? tr("New block") : tr("Block")} value={build.block} placeholder="oak_stairs" empty={false} onChange={(block) => onBuild({ ...build, block })} />
            <StateRows block={build.block} props={props} auto={build.mode === "place"} onChange={(block) => onBuild({ ...build, block })} />
          </>
        )}
        {help && <p>{help}</p>}
        {area && <Corners build={build} onBuild={onBuild} />}
        {area && <HeightRow build={build} onBuild={onBuild} />}
        {tooBig && <p className="build-error">{tr("This area is too big. Pick a smaller one, up to {0} blocks.", [MOST_BLOCKS.toLocaleString()])}</p>}
        <EditState edits={edits} />
        <div className="build-actions">
          <UndoButton edits={edits} />
          {area && build.from && (
            <Button size="sm" variant="ghost" onClick={() => onBuild({ ...build, from: null, to: null })}>
              {tr("Pick again")}
            </Button>
          )}
          {area && (
            <Button
              size="sm"
              variant="primary"
              disabled={!all.length || tooBig || !!edits.work}
              onClick={() => {
                onBuild({ ...build, from: null, to: null });
                void edits.place(all);
              }}
            >
              {acts[build.act]}
            </Button>
          )}
        </div>
        <Keys
          rows={[
            ["1 – 9", tr("Switch blocks")],
            ["Alt", tr("Hold and click to pick a block from the map")],
            ["R", tr("Turn the block")],
            ...(area ? ([["Enter", tr("Apply")], ["Esc", tr("Pick again")]] as [string, string][]) : []),
          ]}
        />
      </ItemPickerSource>
    </MapPanel>
  );
}

export function CopyPanel({
  why, serverId, serverName, world, build, edits, planned, onBuild }: {
  why: string; serverId: string; serverName: string; world: string; build: Build; edits: Edits; planned: BlockProposal["edits"]; onBuild: (next: Build) => void }) {
  const clip = useBlockClip();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const pasting = build.mode === "paste" && !!clip;
  const area = build.from && build.to ? areaOf(build.from, build.to) : null;
  const wide = area ? Math.max(...sidesOf(area).filter((_, axis) => axis !== 1)) : 0;
  const read = async (take: (box: Awaited<ReturnType<typeof commands.blockBox>>, cells: Uint16Array) => void) => {
    if (!area || busy) return;
    setBusy(true);
    setError("");
    try {
      const box = await commands.blockBox(serverId, { world, x0: area[0], y0: area[1], z0: area[2], x1: area[3], y1: area[4], z1: area[5], deep: true }, []);
      take(box, decodeCells(box.cells));
    } catch (cause) {
      setError(trBack(String(cause)));
    } finally {
      setBusy(false);
    }
  };
  const copy = () =>
    read((box, cells) => {
      if (!area) return;
      const next = clipOf(serverName, box, cells, area);
      if (!next.blocks) {
        setError(tr("There are no blocks in this area."));
        return;
      }
      holdClip(next);
      onBuild({ ...build, mode: "paste", from: null, to: null, turn: 0 });
    });
  const reachTop = () =>
    read((box, cells) => {
      if (area) onBuild({ ...build, from: [area[0], area[1], area[2]], to: [area[3], Math.max(area[1], topOf(box, cells)), area[5]] });
    });
  if (pasting) {
    const size = build.from && sidesOf(placedArea(clip, build.from, build.turn));
    return (
      <MapPanel title={tr("Paste")}>
        <p>
          {[clip.width, clip.height, clip.depth].join(" × ")} · {clip.server}
        </p>
        {!build.from && <p>{tr("Click where it should go. You can open another server's map and paste it there too.")}</p>}
        {build.from && (
          <>
            <Corner label={tr("Position")} value={build.from} onChange={(from) => onBuild({ ...build, from })} />
            <div className="dock-row">
              <span>
                <strong>{tr("Direction")}</strong>
                <small>{size?.join(" × ")}</small>
              </span>
              <Button size="sm" icon="redo" onClick={() => onBuild({ ...build, turn: (build.turn + 1) % 4 })}>
                {tr("Turn 90°")}
              </Button>
            </div>
          </>
        )}
        <div className="dock-row">
          <span>
            <strong>{tr("Clear the space first")}</strong>
            <small>{tr("Also removes blocks where the copy is empty.")}</small>
          </span>
          <Switch checked={build.clear} aria-label={tr("Clear the space first")} onChange={(event) => onBuild({ ...build, clear: event.target.checked })} />
        </div>
        <p className="muted">{tr("Chest contents and sign text aren't copied.")}</p>
        {why && <p className="build-error">{why}</p>}
        <Button size="sm" icon="copy" onClick={() => onBuild({ ...build, mode: "pick", from: null, to: null })}>
          {tr("Copy another")}
        </Button>
        <EditState edits={edits} />
        <div className="build-actions">
          <UndoButton edits={edits} />
          <Button
            size="sm"
            variant="primary"
            disabled={!!why || !build.from || !!edits.work}
            onClick={() => {
              onBuild({ ...build, from: null });
              void edits.place(planned);
            }}
          >
            {tr("Paste")}
          </Button>
        </div>
      </MapPanel>
    );
  }
  return (
    <MapPanel title={tr("Copy a building")}>
      <p>{pickHelp(build) || tr("Check the height, then copy.")}</p>
      <Corners build={build} onBuild={onBuild} />
      {wide > MOST_SIDE && <p className="build-error">{tr("This area is too big. Up to {0} blocks per side can be copied.", [MOST_SIDE])}</p>}
      {error && <p className="build-error">{error}</p>}
      <EditState edits={edits} />
      <div className="build-actions">
        <UndoButton edits={edits} />
        {area && (
          <Button size="sm" variant="ghost" disabled={busy || wide > MOST_SIDE} onClick={() => void reachTop()}>
            {tr("Up to the top")}
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={!area || busy || wide > MOST_SIDE} onClick={() => void copy()}>
          {busy ? tr("Reading world files…") : tr("Copy")}
        </Button>
      </div>
      {clip && !area && (
        <Button size="sm" icon="paste" onClick={() => onBuild({ ...build, mode: "paste", from: null, to: null })}>
          {tr("Paste what you copied")}
        </Button>
      )}
    </MapPanel>
  );
}

export function AgentBuildPanel({ world, build, onBuild, onAsk }: { world: string; build: Build; onBuild: (next: Build) => void; onAsk: (text: string) => void }) {
  const [wish, setWish] = useState("");
  const area = build.from && build.to ? areaOf(build.from, build.to) : null;
  return (
    <MapPanel title={tr("Have the agent build")}>
      <p>{tr("Pick the land and write what you want. The agent shows each stage here in 3D, and nothing is built until you allow it.")}</p>
      <textarea className="dock-wish" rows={4} value={wish} placeholder={tr("A small medieval village with a market square")} aria-label={tr("What to build")} onChange={(event) => setWish(event.target.value)} />
      {!area && <p>{pickHelp(build)}</p>}
      <Corners build={build} onBuild={onBuild} />
      <div className="build-actions">
        {build.from && (
          <Button size="sm" variant="ghost" onClick={() => onBuild({ ...build, from: null, to: null })}>
            {tr("Pick again")}
          </Button>
        )}
        <Button size="sm" variant="primary" disabled={!wish.trim() || !area} onClick={() => area && onAsk(requestText(wish, world, area))}>
          {tr("Write it to the agent")}
        </Button>
      </div>
      <p className="muted">{tr("The request opens in the agent chat. Read it over and send it.")}</p>
    </MapPanel>
  );
}

export function ProposalPanel({ proposal, onClose }: { proposal: BlockProposal; onClose: () => void }) {
  const [error, setError] = useState("");
  const [reply, setReply] = useState<string | null>(null);
  const { busy, answer } = useProposalAnswer(proposal, setError);
  return (
    <MapPanel title={proposal.step || tr("Blocks the agent wants to change")} onClose={onClose}>
      {proposal.note && <p className="proposal-note">{proposal.note}</p>}
      <ProposalLines proposal={proposal} />
      {!!proposal.unloaded && <p>{tr("Some of these places were never generated and will be skipped.")}</p>}
      {error && <p className="build-error">{error}</p>}
      {reply !== null && <textarea className="dock-wish" rows={3} autoFocus value={reply} placeholder={tr("Make the roof darker and the door wider")} aria-label={tr("What to change")} onChange={(event) => setReply(event.target.value)} />}
      <div className="build-actions">
        {reply === null ? (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void answer(false)}>
              {tr("Deny")}
            </Button>
            <Button size="sm" disabled={busy} onClick={() => setReply("")}>
              {tr("Ask for changes")}
            </Button>
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void answer(true)}>
              {busy ? tr("Placing blocks…") : tr("Allow")}
            </Button>
          </>
        ) : (
          <>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setReply(null)}>
              {tr("Cancel")}
            </Button>
            <Button size="sm" variant="primary" disabled={busy || !reply.trim()} onClick={() => void answer(false, reply)}>
              {tr("Send")}
            </Button>
          </>
        )}
      </div>
    </MapPanel>
  );
}
