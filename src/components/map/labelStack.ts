export type Tag = { x: number; y: number; width: number; height: number; stays: boolean };

const GAP = 3;

export function stack(tags: Tag[]): (number | null)[] {
  const taken: { left: number; right: number; top: number; bottom: number }[] = [];
  return tags.map((tag) => {
    const left = tag.x - tag.width / 2 - GAP;
    const right = tag.x + tag.width / 2 + GAP;
    let bottom = tag.y;
    for (;;) {
      const hit = taken.find((one) => left < one.right && right > one.left && bottom > one.top - GAP && bottom - tag.height < one.bottom + GAP);
      if (!hit) break;
      if (!tag.stays) return null;
      bottom = hit.top - GAP;
    }
    taken.push({ left: tag.x - tag.width / 2, right: tag.x + tag.width / 2, top: bottom - tag.height, bottom });
    return tag.y - bottom;
  });
}
