import { useState, type CSSProperties } from "react";
import { personColor, useFaces, type Face } from "../../lib/files/people";
import { Icon } from "../ui/Icon";

function PersonFace({ who, face }: { who: string; face?: Face }) {
  const [broken, setBroken] = useState("");
  const picture = face?.avatar && face.avatar !== broken ? face.avatar : "";
  const letter = (face?.handle || who.replace(/^@/, "")).charAt(0).toUpperCase();
  return (
    <span className="person-face" style={{ "--person": personColor(who) } as CSSProperties}>
      {picture ? <img src={picture} alt="" onError={() => setBroken(picture)} /> : who === "host" && !face ? <Icon name="user" /> : letter}
    </span>
  );
}

export function FacePile({ serverId, people }: { serverId: string; people: string[] }) {
  const faces = useFaces(serverId, people.length);
  return (
    <span className="face-pile" aria-hidden>
      {people.slice(0, 3).map((who) => (
        <PersonFace key={who} who={who} face={faces.get(who)} />
      ))}
    </span>
  );
}
