import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "../ui/Icon";
import { tr } from "../../lib/i18n";
import { olderThan, useService } from "../../lib/team/service";

const SEEN_KEY = "monolab.serviceNoticeSeen";

export function TopBars({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const element = box.current;
    const frame = element?.closest<HTMLElement>(".app-frame");
    if (!element || !frame) return;
    const sync = () => frame.style.setProperty("--bars-h", `${element.offsetHeight}px`);
    sync();
    const watch = new ResizeObserver(sync);
    watch.observe(element);
    return () => {
      watch.disconnect();
      frame.style.removeProperty("--bars-h");
    };
  }, []);
  return (
    <div className={`top-bars${open ? " open" : ""}`} ref={box}>
      {children}
      <button type="button" className="bars-more" aria-expanded={open} aria-label={open ? tr("Collapse") : tr("Show all notices")} data-tip={open ? tr("Collapse") : tr("Show all notices")} onClick={() => setOpen(!open)}>
        <Icon name="chevron" />
      </button>
    </div>
  );
}

export function ServiceBar({ appVersion }: { appVersion: string }) {
  const service = useService();
  const [seen, setSeen] = useState(() => localStorage.getItem(SEEN_KEY) ?? "");
  const old = !!appVersion && olderThan(appVersion, service.min_app);
  const notice = service.notice.trim();
  return (
    <>
      {service.maintenance && (
        <div className="service-bar maintenance" role="alert">
          <Icon name="wrench" />
          <strong>{tr("Maintenance")}</strong>
          <span>{service.message.trim() || tr("Monolink is under maintenance. Teams, sign-in and addresses will be back soon.")}</span>
        </div>
      )}
      {old && (
        <div className="service-bar outdated" role="alert">
          <Icon name="alert" />
          <strong>{tr("Update needed")}</strong>
          <span>{tr("This version can't use Monolink any more. Update Monolab to {0} or later.", [service.min_app])}</span>
        </div>
      )}
      {notice && notice !== seen && (
        <div className="service-bar notice" role="status">
          <Icon name="bell" />
          <strong>{tr("Notice")}</strong>
          <span>{notice}</span>
          <button
            type="button"
            className="button small"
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
