import { useState } from "react";
import { Icon } from "../ui/Icon";
import { tr } from "../../lib/i18n";
import { olderThan, useService } from "../../lib/service";

const SEEN_KEY = "monolab.serviceNoticeSeen";

export function ServiceBar({ appVersion }: { appVersion: string }) {
  const service = useService();
  const [seen, setSeen] = useState(() => localStorage.getItem(SEEN_KEY) ?? "");
  const old = !!appVersion && olderThan(appVersion, service.min_app);
  const notice = service.notice.trim();
  return (
    <>
      {service.maintenance && (
        <div className="monolink-bar service-bar" role="status">
          <Icon name="wrench" />
          <span>{service.message.trim() || tr("Monolink is under maintenance. Teams, sign-in and addresses will be back soon.")}</span>
        </div>
      )}
      {old && (
        <div className="monolink-bar service-bar" role="status">
          <Icon name="alert" />
          <span>{tr("This version can't use Monolink any more. Update Monolab to {0} or later.", [service.min_app])}</span>
        </div>
      )}
      {notice && notice !== seen && (
        <div className="monolink-bar service-bar" role="status">
          <Icon name="bell" />
          <span title={notice}>{notice}</span>
          <button
            type="button"
            className="button ghost small"
            onClick={() => {
              localStorage.setItem(SEEN_KEY, notice);
              setSeen(notice);
            }}
          >
            {tr("Got it")}
          </button>
        </div>
      )}
    </>
  );
}
