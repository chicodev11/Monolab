import { useHead } from "../../lib/players/heads";
import { tr } from "../../lib/i18n";

function Face({ name }: { name: string }) {
  const head = useHead(name);
  return head ? <img src={head} alt="" /> : <span className="peek-face">{name.slice(0, 1).toUpperCase()}</span>;
}

export function PlayerPeek({ names = [], online, onPick }: { names?: string[]; online: number; onPick?: (name: string) => void }) {
  if (online <= 0) return null;
  const rest = Math.max(0, online - names.length);
  return (
    <div className="player-peek" role="tooltip">
      {names.map((name) => (
        <button
          type="button"
          className="peek-row"
          key={name}
          onClick={(event) => {
            event.stopPropagation();
            onPick?.(name);
          }}
        >
          <Face name={name} />
          <span>{name}</span>
        </button>
      ))}
      {rest > 0 && <small>{names.length ? tr("+{0} more", [rest]) : tr("{0} online", [online])}</small>}
    </div>
  );
}
