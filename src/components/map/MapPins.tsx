import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import type { MapPin } from "./pins";

export function pinClass(pin: MapPin) {
  return `map-pin ${pin.kind} ${pin.icon ? "has-face" : ""} ${pin.kind === "player" && !pin.online ? "away" : ""}`;
}

export function deathName(pin: MapPin) {
  return [tr("{0} died here", [pin.label]), pin.note].filter(Boolean).join(". ");
}

export function PlayerHead({ name, icon }: { name: string; icon?: string | null }) {
  return (
    <>
      {icon ? <img src={icon} alt="" /> : <Icon name="user" />}
      <strong>{name}</strong>
    </>
  );
}

export function PinBody({ pin }: { pin: MapPin }) {
  return (
    <>
      {pin.kind === "death" ? (
        <span className="map-death">{pin.icon ? <img src={pin.icon} alt="" /> : <Icon name="skull" />}</span>
      ) : pin.kind === "mark" ? (
        <span className="map-mark" aria-hidden />
      ) : pin.kind === "player" ? (
        <span className={`map-face ${pin.online ? "on" : "off"}`} data-tip={pin.online ? tr("Online now") : tr("Offline")}>
          {pin.icon ? <img src={pin.icon} alt="" /> : <i />}
          <em />
        </span>
      ) : (
        <i />
      )}
      <b>{pin.label}</b>
    </>
  );
}