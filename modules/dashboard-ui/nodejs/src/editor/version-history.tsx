import { useEffect, useState } from "react";
import type { DashboardRequests, VersionEntry } from "./dashboard-requests.js";
import type { Say } from "./editor-context.js";
import { EditorDialog } from "./editor-dialog.js";

/** Every version of a dashboard, newest first, each to be taken back as a new one. */
export function VersionHistory({ requests, name, current, say, failed, onRestore, onClose }: { requests: DashboardRequests; name: string; current: number; say: Say; failed: (error: unknown) => void; onRestore: (version: number) => void; onClose: () => void }) {
  const [versions, setVersions] = useState<readonly VersionEntry[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const read = async (cursor: string | null) => {
    try {
      const page = await requests.versions(name, cursor);
      setVersions((held) => (cursor === null ? page.versions : [...held, ...page.versions]));
      setNext(page.next);
    } catch (error) {
      failed(error);
    }
  };
  useEffect(() => void read(null), [name, current]);
  const lang = document.documentElement.lang || undefined;
  return (
    <EditorDialog title={say("history")} onClose={onClose}>
      <ol className="telo-dashboard-versions">
        {versions.map(({ version, savedAt, actor }) => (
          <li key={version}>
            <strong>{say("versionNumber", { version })}</strong>{" "}
            <time dateTime={savedAt}>{new Intl.DateTimeFormat(lang, { dateStyle: "medium", timeStyle: "short" }).format(new Date(savedAt))}</time> <span className="telo-dashboard-muted">{actor?.id ?? ""}</span>
            {version === current ? (
              <em>{say("currentVersion")}</em>
            ) : (
              <button type="button" onClick={() => onRestore(version)}>
                {say("restoreVersion", { version })}
              </button>
            )}
          </li>
        ))}
      </ol>
      <div className="telo-dashboard-buttons">
        {next !== null && (
          <button type="button" onClick={() => void read(next)}>
            {say("more")}
          </button>
        )}
        <button type="button" onClick={onClose}>
          {say("close")}
        </button>
      </div>
    </EditorDialog>
  );
}
