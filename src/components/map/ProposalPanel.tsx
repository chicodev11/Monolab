import { useState } from "react";
import type { BlockProposal } from "../../lib/bindings";
import { commands } from "../../lib/ipc";
import { tr } from "../../lib/i18n";
import { isAir, sidesOf } from "./blockBuild";
import { blockName } from "./rollback";
import { editError } from "./useBlockEdits";
const SHOWN = 6;

function lineOf(edit: BlockProposal["edits"][number]) {
  const size = sidesOf(edit.area);
  const spot = `${edit.area[0]}, ${edit.area[1]}, ${edit.area[2]}`;
  const block = blockName(edit.block);
  const box = size.some((side) => side > 1) ? ` · ${size.join(" × ")}` : "";
  const what = edit.only ? `${blockName(edit.only)} → ${isAir(edit.block) ? "air" : block}` : isAir(edit.block) ? tr("Remove") : block;
  return { what, spot: spot + box };
}

export function ProposalLines({ proposal }: { proposal: BlockProposal }) {
  const [all, setAll] = useState(false);
  const shown = all ? proposal.edits : proposal.edits.slice(0, SHOWN);
  return (
    <>
      <ul className="proposal-lines">
        {shown.map((one, at) => {
          const { what, spot } = lineOf(one);
          return (
            <li key={at}>
              <i className={isAir(one.block) ? "break" : "place"} />
              <code>{what}</code>
              <span>{spot}</span>
            </li>
          );
        })}
      </ul>
      {proposal.edits.length > SHOWN && (
        <button type="button" className="link-button" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? tr("Show fewer") : tr("More")}
        </button>
      )}
    </>
  );
}

export function useProposalAnswer(proposal: BlockProposal | undefined, onError: (message: string) => void) {
  const [busy, setBusy] = useState(false);
  const answer = async (allow: boolean, reply = "") => {
    if (!proposal || busy) return;
    setBusy(true);
    try {
      await commands.answerBlockProposal(proposal.id, allow, reply);
    } catch (cause) {
      onError(editError(cause));
    } finally {
      setBusy(false);
    }
  };
  return { busy, answer };
}
