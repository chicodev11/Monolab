import { useEffect, useRef, useState } from "react";
import { COPIED } from "../../lib/ui/copy";
import { Icon } from "./Icon";

export function CopyIcon({ done = false }: { done?: boolean }) {
  const icon = useRef<SVGSVGElement>(null);
  const [copied, setCopied] = useState(false);
  const [turned, setTurned] = useState(false);

  useEffect(() => {
    const button = icon.current?.closest("button");
    if (!button) return;
    let armed = false;
    let timer = 0;
    const arm = () => {
      armed = true;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => { armed = false; }, 3000);
    };
    const mark = () => {
      if (!armed) return;
      armed = false;
      setCopied(true);
      setTurned(true);
      window.clearTimeout(timer);
      timer = window.setTimeout(() => setCopied(false), 1400);
    };
    button.addEventListener("click", arm);
    window.addEventListener(COPIED, mark);
    return () => {
      window.clearTimeout(timer);
      button.removeEventListener("click", arm);
      window.removeEventListener(COPIED, mark);
    };
  }, []);

  const on = done || copied;
  return <Icon key={on ? "done" : "copy"} name={on ? "check" : "copy"} className={on || turned ? "copy-turn" : undefined} svgRef={icon} />;
}
