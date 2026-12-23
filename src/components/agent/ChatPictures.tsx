import * as RadixDialog from "@radix-ui/react-dialog";
import { useState } from "react";
import { tr } from "../../lib/i18n";
import { Icon } from "../ui/Icon";
import "./ChatExtras.css";

export function ChatPictures({ urls }: { urls: string[] }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="chat-shots">
      {urls.map((url, at) => (
        <button key={at} type="button" className="chat-shot" aria-label={tr("Open the image")} data-tip={tr("Open the image")} onClick={() => setOpen(url)}>
          <img src={url} alt="" />
        </button>
      ))}
      <RadixDialog.Root open={open !== null} onOpenChange={(next) => !next && setOpen(null)}>
        <RadixDialog.Portal>
          <RadixDialog.Overlay className="chat-shot-back" />
          <RadixDialog.Content className="chat-shot-view" aria-describedby={undefined} onClick={() => setOpen(null)}>
            <RadixDialog.Title className="sr-only">{tr("Image")}</RadixDialog.Title>
            {open && <img src={open} alt="" onClick={(event) => event.stopPropagation()} />}
            <RadixDialog.Close asChild>
              <button type="button" className="close" aria-label={tr("Close")}>
                <Icon name="close" />
              </button>
            </RadixDialog.Close>
          </RadixDialog.Content>
        </RadixDialog.Portal>
      </RadixDialog.Root>
    </div>
  );
}
