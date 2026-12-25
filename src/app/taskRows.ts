import { cancelJob } from "../lib/jobs";
import { tr } from "../lib/i18n";
import { shownServerName } from "../lib/serverName";
import { fileSize, isProxy } from "../lib/format";
import type { AppController } from "./useAppController";

export type TaskRow = {
  id: string;
  title: string;
  noun?: string;
  line: string;
  icon?: string;
  core?: string;
  percent: number | null;
  cancelling?: boolean;
  quiet?: boolean;
  onCancel?: () => void;
};

const share = (done: number, total: number) => (total > 0 ? Math.min(100, Math.round((done / total) * 100)) : null);

function createRow(app: AppController): TaskRow {
  const { cancelCreate, download, form, packCreating, percent, suggestedName } = app;
  const what = packCreating ? (download?.core ? `${download.core} ${download.version}` : "") : `${form.core} ${isProxy(form.core) ? tr("Latest stable") : form.version}`;
  const stage =
    download?.stage === "pack"
      ? tr("Downloading modpack")
      : download?.stage === "copy-mods"
        ? tr("Copying mods {0} / {1}", [download.received ?? 0, download.total ?? 0])
      : download?.stage === "copy-world"
        ? tr("Copying the world")
      : download?.stage === "mods"
        ? tr("Downloading mods {0} / {1}", [download.received ?? 0, download.total ?? 0])
        : download?.stage === "resolving"
          ? tr("Checking official downloads")
          : download?.stage === "cancelled"
            ? tr("Cancelling")
            : download?.stage === "installing"
              ? tr("Running the installer (takes a few minutes)")
              : tr("Downloading server files");
  return {
    id: "create",
    title: tr("Creating {0}", [packCreating ?? shownServerName(suggestedName)]),
    noun: shownServerName(packCreating ?? suggestedName),
    line: [what, stage].filter(Boolean).join(" · "),
    core: download?.core || form.core,
    percent: download?.stage === "installing" ? null : percent,
    cancelling: download?.stage === "cancelled",
    onCancel: () => void cancelCreate(),
  };
}

function uploadRow(app: AppController): TaskRow | null {
  const { sshUpload } = app;
  if (!sshUpload) return null;
  const noun =
    sshUpload.kind === "download"
      ? tr("Download")
      : sshUpload.kind === "backup"
        ? tr("Backup")
        : sshUpload.kind === "upgrade"
          ? tr("Core change")
          : tr("File upload");
  const counted = sshUpload.stage === "uploading" || sshUpload.stage === "downloading" || sshUpload.stage === "files";
  const title =
    sshUpload.kind === "download"
      ? tr("Downloading {0}", [sshUpload.name])
      : sshUpload.kind === "backup"
        ? tr("Backing up {0}", [sshUpload.name])
        : sshUpload.kind === "upgrade"
          ? tr("Changing the core for {0}", [sshUpload.name])
          : sshUpload.stage === "files"
            ? tr("Adding folder {0}", [sshUpload.name])
            : tr("Uploading {0} to the SSH server", [sshUpload.name]);
  const line =
    sshUpload.stage === "packing"
      ? tr("Compressing on this computer")
      : sshUpload.stage === "reading"
        ? tr("Reading the archive")
        : sshUpload.stage === "unpacking"
          ? tr("Extracting on the SSH server")
          : sshUpload.stage === "taring"
            ? tr("Compressing on the SSH server")
            : sshUpload.stage === "fetching"
              ? tr("Downloading from the provider")
              : sshUpload.stage === "swapping"
                ? tr("Replacing the core file")
                : sshUpload.stage === "files"
                  ? tr("{0} / {1} files", [sshUpload.sent, sshUpload.total])
                  : `${fileSize(sshUpload.sent)} / ${fileSize(sshUpload.total)}`;
  return { id: "ssh", title, noun: `${noun} · ${sshUpload.name}`, line, icon: "plug", percent: counted ? share(sshUpload.sent, sshUpload.total) : null, quiet: sshUpload.kind === "backup" };
}

function importRow(app: AppController): TaskRow {
  const { archive } = app;
  return {
    id: "import",
    noun: tr("Server import"),
    title: archive?.stage === "copying" ? tr("Copying the server to the app folder") : tr("Importing from archive"),
    line: archive?.total
      ? tr("{0} / {1, plural, one {# file} other {# files}}", [archive.done ?? 0, archive.total])
      : archive?.stage === "copying"
        ? tr("Counting files")
        : tr("Extracting archive"),
    icon: "archive",
    percent: share(archive?.done ?? 0, archive?.total ?? 0),
  };
}

export function taskRows(app: AppController): TaskRow[] {
  const { creating, importing, jobs } = app;
  const rows: TaskRow[] = jobs.map((job) => {
    const amount = job.total
      ? job.unit === "items"
        ? `${(job.sent ?? 0).toLocaleString()} / ${job.total.toLocaleString()}`
        : `${fileSize(job.sent ?? 0)} / ${fileSize(job.total)}`
      : "";
    return {
      id: job.id,
      title: job.cancelling ? tr("Cancelling…") : job.title,
      line: [job.detail, job.note, amount].filter(Boolean).join(" · "),
      icon: job.icon,
      percent: share(job.sent ?? 0, job.total ?? 0),
      cancelling: job.cancelling,
      quiet: true,
      onCancel: job.cancellable ? () => cancelJob(job.id) : undefined,
    };
  });
  if (creating) rows.push(createRow(app));
  const upload = uploadRow(app);
  if (upload) rows.push(upload);
  if (importing) rows.push(importRow(app));
  return rows;
}
