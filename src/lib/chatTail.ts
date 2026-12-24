import { useCallback, useLayoutEffect, useRef, useState, type RefObject } from "react";

const SHOWN = 60;
const STEP = 20;
const NEAR_TOP = 600;
const AT_END = 48;

export function tailStart(total: number, held: number | null) {
  const usual = Math.max(0, Math.floor((total - SHOWN) / STEP) * STEP);
  return held === null ? usual : Math.min(held, usual);
}

export function useChatTail(box: RefObject<HTMLDivElement | null>, total: number, chat: string) {
  const [held, setHeld] = useState<{ chat: string; from: number } | null>(null);
  const from = tailStart(total, held && held.chat === chat ? held.from : null);
  const last = useRef(0);
  const following = useRef(true);
  const before = useRef<{ height: number; top: number } | null>(null);
  const earlier = useCallback(
    (list: HTMLDivElement) => {
      before.current = { height: list.scrollHeight, top: list.scrollTop };
      setHeld({ chat, from: Math.max(0, from - SHOWN) });
    },
    [chat, from],
  );
  useLayoutEffect(() => {
    const list = box.current;
    if (!list) return;
    const was = before.current;
    before.current = null;
    if (was) list.scrollTo({ top: was.top + list.scrollHeight - was.height });
    if (from > 0 && list.clientHeight > 0 && list.scrollHeight <= list.clientHeight) earlier(list);
  }, [box, earlier, from]);
  const onScroll = (list: HTMLDivElement) => {
    const atEnd = list.scrollHeight - list.scrollTop - list.clientHeight < AT_END;
    const up = list.scrollTop < last.current;
    last.current = list.scrollTop;
    following.current = atEnd || (following.current && !up);
    if (atEnd) {
      if (held) setHeld(null);
    } else if (following.current) return true;
    else if (from > 0 && list.scrollTop < NEAR_TOP) earlier(list);
    else if (!held || held.chat !== chat) setHeld({ chat, from });
    return following.current;
  };
  return { from, onScroll };
}
