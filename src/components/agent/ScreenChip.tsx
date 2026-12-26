import { dropAgentScreen, screenName, type AgentScreen } from "../../lib/agent/agentScreen";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";

export function ScreenChip({ screen }: { screen: AgentScreen }) {
  return (
    <span className="chat-file" data-tip={tr("The agent is told what you're looking at: {0}", [screen.player || screen.file || screen.label])}>
      <Icon name="eye" />
      <span>{screenName(screen)}</span>
      <button type="button" aria-label={tr("Don't send this")} onClick={dropAgentScreen}>
        <Icon name="close" />
      </button>
    </span>
  );
}
