import { useEffect, useRef, useState } from "react";
import type { PlayerHistory } from "../../lib/bindings";
import { tr } from "../../lib/i18n";
import { playCalendar, playLevel } from "../../lib/players/playerData";
import { playTime } from "./playerText";
import "./PlayerDetail.css";

const WEEKS = 53;

export function PlayerCalendar({ history, online }: { history: PlayerHistory; online: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  const [now] = useState(() => Date.now());
  const weeks = playCalendar(history.sessions, now, WEEKS, online ? Math.floor(now / 1000) : history.lastSeen);
  useEffect(() => {
    if (box.current) box.current.scrollLeft = box.current.scrollWidth;
  }, []);
  const month = (at: number) => new Date(at).toLocaleDateString(undefined, { month: "short" });
  return (
    <div className="play-calendar" ref={box} role="img" aria-label={tr("Play time by day")}>
      {weeks.map((days, week) => {
        const starts = week > 0 && new Date(days[0].at).getMonth() !== new Date(weeks[week - 1][0].at).getMonth();
        return (
          <div className="play-week" key={days[0].at}>
            <small>{starts ? month(days[0].at) : ""}</small>
            {days.map((day) => (
              <i
                key={day.at}
                className={day.ahead ? "ahead" : `level-${playLevel(day.seconds)}`}
                data-tip={day.ahead ? undefined : `${new Date(day.at).toLocaleDateString()}\n${day.seconds ? playTime(day.seconds) : tr("Not played")}`}
              />
            ))}
          </div>
        );
      })}
    </div>
  );
}
