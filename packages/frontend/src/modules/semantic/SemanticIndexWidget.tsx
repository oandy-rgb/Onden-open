import { useCallback, useEffect, useState } from "react";
import { Button } from "../../components/ui";
import { useWorkspaceId } from "../../lib/appStore";
import { useIsOwner } from "../../lib/capabilities";
import { reads, semanticWriter, writeErrors } from "../../lib/data";
import { useT } from "../../lib/i18n";
import type { SettingContext } from "../../lib/settingsTypes";
import "./semantic.css";

// Settings › Modules › Semantic search — the model's download (the owner's one
// click) and how many of your notes are ready to be found by meaning, in words a
// person reads ("12 of 40"). The server prepares the notes by itself; this only
// shows how far it has got, counting the notes this reader can read.

const POLL_MS = 4000;

type Progress = Awaited<ReturnType<typeof reads.modules.semantic.status>>;

const mb = (bytes: number) => Math.round(bytes / 1_000_000);

export default function SemanticIndexWidget({ ctx }: { ctx: SettingContext }) {
  const t = useT();
  const isOwner = useIsOwner();
  const workspaceId = useWorkspaceId();
  const [progress, setProgress] = useState<Progress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setProgress(await reads.modules.semantic.status()); } catch { /* keep the last count */ }
  }, []);
  const moving = progress?.working === true || progress?.model?.state === "downloading";
  useEffect(() => {
    if (!ctx.online) return;
    void load();
    // Keeps reading while the model is downloading or notes are being prepared.
    const timer = setInterval(() => { if (moving) void load(); }, POLL_MS);
    return () => clearInterval(timer);
  }, [ctx.online, load, moving]);

  const download = async () => {
    setError(null);
    try {
      await semanticWriter.downloadModel(workspaceId);
      await load();
    } catch (err) {
      setError(writeErrors.requestMessage(err, t("Download failed")));
    }
  };

  if (!ctx.online) return <p className="settings-hint">{t("Connect to see how many notes are ready.")}</p>;
  if (!progress) return null;
  const model = progress.model;
  const failure = model?.reason === "disk_full" ? t("Download failed: the server's disk is full")
    : model?.reason === "no_network" ? t("Download failed: the server could not reach the download site") : t("Download failed");
  return (
    <>
      {progress.searching && (
        <p className="settings-hint" role="status">
          {progress.total === 0
            ? t("You have no notes to prepare yet.")
            : progress.working
              ? t("Preparing your notes… {ready} of {total} are ready.", { ready: progress.ready, total: progress.total })
              : progress.ready >= progress.total
                ? t("All {total} notes are ready to be found by meaning.", { total: progress.total })
                : t("{ready} of {total} notes are ready to be found by meaning.", { ready: progress.ready, total: progress.total })}
        </p>
      )}
      {model?.state === "downloading" && (
        <p className="settings-hint">
          <progress className="semantic-download" max={model.total} value={model.received} aria-label={t("Downloading the model")} />{" "}
          {t("{done} of {total} MB", { done: mb(model.received), total: mb(model.total) })}
        </p>
      )}
      {model?.state === "failed" && <p className="settings-hint" role="alert">{failure}</p>}
      {model?.reason === "cannot_load" && (
        <p className="settings-hint" role="alert">{t("The model is downloaded, but the server cannot run it. It may be short of memory. It tries again later.")}</p>
      )}
      {error && <p className="settings-hint" role="alert">{error}</p>}
      {isOwner && (model?.state === "absent" || model?.state === "failed") && (
        <p>
          <Button size="sm" onClick={() => void download()}>
            {model.state === "failed" ? t("Try again") : t("Download model ({size} MB)", { size: mb(model.total) })}
          </Button>
        </p>
      )}
    </>
  );
}
