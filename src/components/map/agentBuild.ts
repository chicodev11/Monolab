import type { BlockEdit } from "../../lib/bindings";
import { tr } from "../../lib/i18n";

export function requestText(wish: string, world: string, area: BlockEdit["area"]) {
  const [x0, y0, z0, x1, y1, z1] = area;
  return [
    wish.trim(),
    "",
    tr("Place: {0}, X {1} ~ {2}, Z {3} ~ {4}, ground around Y {5}. Stay inside this area.", [world, x0, x1, z0, z1, Math.min(y0, y1)]),
    tr("Look at the land with read_structure and view_structure first. Tell me a short plan with the stages, then propose one stage at a time with propose_blocks and its step (such as 1/5). Wait for my answer before the next stage, and redo a stage when I ask for a change."),
  ].join("\n");
}
