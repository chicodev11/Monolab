import * as RadixDialog from "@radix-ui/react-dialog";
import { useEffect } from "react";
import type { BlockProposal } from "../../lib/bindings";
import { useAlpha, useFlag } from "../../lib/alpha";
import { lookAtProposal, useBlockProposals, useLookedProposal } from "../../lib/blockProposals";
import { tr } from "../../lib/i18n";
import { jumpToMap } from "../../lib/mapJump";
import { shownServerName } from "../../lib/serverName";
import { ProposalLines, useProposalAnswer } from "../map/ProposalPanel";

export function BlockProposalAsk({ onError, onAway }: { onError: (message: string) => void; onAway: (proposal: BlockProposal) => void }) {
  const all = useBlockProposals();
  const looked = useLookedProposal();
  const alpha = useAlpha();
  const deep = useFlag("deep3d");
  const first = all[0];
  const newest = all.at(-1);
  const { busy, answer } = useProposalAnswer(first, onError);
  useEffect(() => {
    if (newest && (document.hidden || !document.hasFocus())) onAway(newest);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [newest?.id]);
  if (!first || looked === first.id) return null;
  const see = () => {
    const [x, y, z] = [0, 1, 2].map((axis) => Math.round((Math.min(...first.edits.map((one) => one.area[axis])) + Math.max(...first.edits.map((one) => one.area[axis + 3]))) / 2));
    lookAtProposal(first.id);
    jumpToMap({ server: first.server, world: first.world, x, y, z });
  };
  return (
    <RadixDialog.Root open onOpenChange={(open) => !open && !busy && void answer(false)}>
      <RadixDialog.Portal>
        <RadixDialog.Overlay className="ask-backdrop modal-backdrop" />
        <RadixDialog.Content className="ask-dialog dialog team-agent-ask proposal-ask" onInteractOutside={(event) => event.preventDefault()}>
          <RadixDialog.Title asChild>
            <h2>{tr("The agent wants to change blocks")}</h2>
          </RadixDialog.Title>
          <RadixDialog.Description asChild>
            <p className="modal-copy">
              {first.note && <span className="proposal-note">{first.note}</span>}
              {tr("{0} blocks would change on {1}. You can undo it afterwards.", [(first.blocks ?? 0).toLocaleString(), shownServerName(first.serverName)])}
            </p>
          </RadixDialog.Description>
          <ProposalLines proposal={first} />
          <div className="modal-actions">
            <button type="button" className="button secondary" disabled={busy} onClick={() => void answer(false)}>
              {tr("Deny")}
            </button>
            {alpha && deep && (
              <button type="button" className="button secondary" disabled={busy} onClick={see}>
                {tr("See it in 3D")}
              </button>
            )}
            <button type="button" className="button primary" disabled={busy} onClick={() => void answer(true)}>
              {busy ? tr("Placing blocks…") : tr("Allow")}
            </button>
          </div>
        </RadixDialog.Content>
      </RadixDialog.Portal>
    </RadixDialog.Root>
  );
}
