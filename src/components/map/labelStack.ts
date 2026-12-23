export type Tag = { x: number; y: number; width: number; height: number; stays: boolean };

const GAP = 3;
const TALLEST = 250;

export function stack(tags: Tag[], around: Tag[] = []): (number | null)[] {
  const taken = around.map((one) => ({ left: one.x - one.width / 2, right: one.x + one.width / 2, top: one.y - one.height, bottom: one.y }));
  return tags.map((tag) => {
    const left = tag.x - tag.width / 2 - GAP;
    const right = tag.x + tag.width / 2 + GAP;
    let bottom = tag.y;
    for (;;) {
      const hit = taken.find((one) => left < one.right && right > one.left && bottom > one.top - GAP && bottom - tag.height < one.bottom + GAP);
      if (!hit) break;
      if (!tag.stays) return null;
      bottom = hit.top - GAP;
      if (tag.y - bottom > TALLEST) return null;
    }
    taken.push({ left: tag.x - tag.width / 2, right: tag.x + tag.width / 2, top: bottom - tag.height, bottom });
    return tag.y - bottom;
  });
}
