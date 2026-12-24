import { useState } from "react";
import type { BlockProposal } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { SegmentedControl } from "../primitives";
import "../studio/Studio.css";
import { ItemField, ItemPickerSource } from "../studio/StudioItemPicker";
import { Icon } from "../ui/Icon";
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

export function BuildPanel({ build, version, edits, why, onBuild, onClose }: { build: Build; version: string; edits: ReturnType<typeof useBlockEdits>; why: string; onBuild: (next: Build) => void; onClose: () => void }) {
  const edit = editOf(build);
  const size = build.from && build.to ? sidesOf(areaOf(build.from, build.to)) : null;
  const tooBig = !!edit && blocksIn([edit]) > MOST_BLOCKS;
  const total = edits.work?.state?.total ?? 0;
  const help = build.mode === "place" ? tr("Click a block to place one against that side.") : build.mode === "break" ? tr("Click a block to remove it.") : !build.from ? tr("Click one corner of the area.") : !build.to ? tr("Click the opposite corner.") : "";
  const acts: Record<AreaAct, string> = { fill: tr("Fill"), replace: tr("Replace"), clear: tr("Clear blocks") };
  return (
    <MapPanel title={tr("Place blocks")} onClose={onClose}>
      <ItemPickerSource version={version || null} studio={[]} items={[build.block, build.only]} blocks>
        <SegmentedControl<BuildMode>
          value={build.mode}
          onChange={(mode) => onBuild({ ...build, mode })}
          options={[
            { value: "place", label: tr("Place") },
            { value: "break", label: tr("Break") },
            { value: "area", label: tr("Area") },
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
        {build.mode === "area" && build.from && build.to && size && (
          <>
            <Corner label={tr("Corner 1")} value={build.from} onChange={(from) => onBuild({ ...build, from })} />
            <Corner label={tr("Corner 2")} value={build.to} onChange={(to) => onBuild({ ...build, to })} />
            <p>{tr("Size {0}", [size.join(" × ")])}</p>
            {tooBig && <p className="build-error">{tr("This area is too big. Pick a smaller one, up to {0} blocks.", [MOST_BLOCKS.toLocaleString()])}</p>}
          </>
        )}
        {edits.work && (
          <div className="trim-progress" role="status">
            <span>{edits.work.undo ? tr("Undoing…") : tr("Placing blocks…")}</span>
            <div className="trim-bar">
              <div className="trim-bar-fill" style={{ width: `${total ? Math.min(100, ((edits.work.state?.done ?? 0) / total) * 100) : 0}%` }} />
            </div>
          </div>
        )}
        {(edits.error || why) && <p className="build-error">{edits.error || why}</p>}
        {!edits.error && edits.note && <p role="status">{edits.note}</p>}
        <div className="build-actions">
          <button type="button" className="button secondary small" disabled={!edits.canUndo || !!edits.work || !!why} onClick={() => void edits.undo()}>
            <Icon name="undo" />
            {tr("Undo")}
          </button>
          {build.mode === "area" && build.from && (
            <button type="button" className="button ghost small" onClick={() => onBuild({ ...build, from: null, to: null })}>
              {tr("Pick again")}
            </button>
          )}
          {build.mode === "area" && (
            <button
              type="button"
              className="button primary small"
              disabled={!edit || tooBig || !!edits.work || !!why}
              onClick={() => {
                if (!edit) return;
                onBuild({ ...build, from: null, to: null });
                void edits.place([edit]);
              }}
            >
              {acts[build.act]}
            </button>
          )}
        </div>
      </ItemPickerSource>
    </MapPanel>
  );
}

export function ProposalPanel({ proposal, onClose }: { proposal: BlockProposal; onClose: () => void }) {
  const [error, setError] = useState("");
  const { busy, answer } = useProposalAnswer(proposal, setError);
  return (
    <MapPanel title={tr("Blocks the agent wants to change")} onClose={onClose}>
      {proposal.note && <p className="proposal-note">{proposal.note}</p>}
      <ProposalLines proposal={proposal} />
      {!!proposal.unloaded && <p>{tr("Some of these places were never generated and will be skipped.")}</p>}
      {error && <p className="build-error">{error}</p>}
      <div className="build-actions">
        <button type="button" className="button secondary small" disabled={busy} onClick={() => void answer(false)}>
          {tr("Deny")}
        </button>
        <button type="button" className="button primary small" disabled={busy} onClick={() => void answer(true)}>
          {busy ? tr("Placing blocks…") : tr("Allow")}
        </button>
      </div>
    </MapPanel>
  );
}
