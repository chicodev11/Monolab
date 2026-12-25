import { useState, type ReactNode } from "react";
import type { BlockProposal } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr, trBack } from "../../lib/i18n";
import { Button, SegmentedControl, Switch } from "../primitives";
import "../studio/Studio.css";
import { ItemField, ItemPickerSource } from "../studio/StudioItemPicker";
import { requestText } from "./agentBuild";
import { MOST_SIDE, clipOf, decodeCells, holdClip, placedArea, topOf, useBlockClip } from "./blockClip";
import { MOST_BLOCKS, areaOf, blocksIn, editOf, sidesOf, type AreaAct, type Build, type BuildMode, type Cell } from "./blockBuild";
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
    <Button size="sm" icon="undo" disabled={!edits.canUndo || !!edits.work} onClick={() => void edits.undo()}>
      {tr("Undo")}
    </Button>
  );
}

const pickHelp = (build: Build) => (!build.from ? tr("Click one corner of the area.") : !build.to ? tr("Click the opposite corner.") : "");

export function BuildPanel({ build, version, edits, onBuild }: { build: Build; version: string; edits: Edits; onBuild: (next: Build) => void }) {
  const edit = editOf(build);
  const tooBig = !!edit && blocksIn([edit]) > MOST_BLOCKS;
  const help = build.mode === "place" ? tr("Click a block to place one against that side.") : build.mode === "break" ? tr("Click a block to remove it.") : pickHelp(build);
  const acts: Record<AreaAct, string> = { fill: tr("Fill"), replace: tr("Replace"), clear: tr("Clear blocks") };
  return (
    <MapPanel title={tr("Place blocks")}>
      <ItemPickerSource version={version || null} studio={[]} items={[build.block, build.only]} blocks>
        <SegmentedControl<BuildMode>
          value={build.mode}
          onChange={(mode) => onBuild({ ...build, mode })}
          options={[
            { value: "area", label: tr("Area") },
            { value: "place", label: tr("Place") },
            { value: "break", label: tr("Break") },
          ]}
        />
        {build.mode === "area" && (
          <SegmentedControl<AreaAct> value={build.act} onChange={(act) => onBuild({ ...build, act })} options={(Object.keys(acts) as AreaAct[]).map((value) => ({ value, label: acts[value] }))} />
        )}
        {build.mode === "area" && build.act === "replace" && <ItemField label={tr("Block to replace")} value={build.only} placeholder="dirt" empty={false} onChange={(only) => onBuild({ ...build, only })} />}
        {build.mode !== "break" && !(build.mode === "area" && build.act === "clear") && (
          <ItemField label={build.mode === "area" && build.act === "replace" ? tr("New block") : tr("Block")} value={build.block} placeholder="oak_stairs[facing=east]" empty={false} onChange={(block) => onBuild({ ...build, block })} />
        )}
        {help && <p>{help}</p>}
        {build.mode === "area" && <Corners build={build} onBuild={onBuild} />}
        {tooBig && <p className="build-error">{tr("This area is too big. Pick a smaller one, up to {0} blocks.", [MOST_BLOCKS.toLocaleString()])}</p>}
        <EditState edits={edits} />
        <div className="build-actions">
          <UndoButton edits={edits} />
          {build.mode === "area" && build.from && (
            <Button size="sm" variant="ghost" onClick={() => onBuild({ ...build, from: null, to: null })}>
              {tr("Pick again")}
            </Button>
          )}
          {build.mode === "area" && (
            <Button
              size="sm"
              variant="primary"
              disabled={!edit || tooBig || !!edits.work}
              onClick={() => {
                if (!edit) return;
                onBuild({ ...build, from: null, to: null });
                void edits.place([edit]);
              }}
            >
              {acts[build.act]}
            </Button>
          )}
        </div>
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
