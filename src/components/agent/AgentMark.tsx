import { useState } from "react";
import { useAcpAgents } from "../../lib/agent/acpAgents";
import { Icon } from "../ui/Icon";
import "./AgentPicker.css";

export function AgentMark({ agent }: { agent: string }) {
  const agents = useAcpAgents();
  const [broken, setBroken] = useState("");
  if (agent === "claude" || agent === "codex")
    return (
      <span className="agent-mark">
        <Icon name={agent} />
      </span>
    );
  const icon = agents.find((one) => `acp:${one.id}` === agent)?.icon ?? "";
  return (
    <span className="agent-mark">
      {icon.startsWith("https://") && broken !== icon ? <img src={icon} alt="" draggable={false} referrerPolicy="no-referrer" onError={() => setBroken(icon)} /> : <Icon name="workflow" />}
    </span>
  );
}
