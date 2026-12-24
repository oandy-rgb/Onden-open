import { useMemo } from "react";
import { createKindsFor } from "../lib/createKinds";
import type { CreateOptions } from "../hooks/useNodeCreation";
import { useOnline } from "../lib/appStore";
import { useT } from "../lib/i18n";
import { useModuleFilter } from "../hooks/useModuleFilter";
import { Button } from "./ui";
import "./NewNoteChoices.css";

// Where there is no note to show — the note pane with nothing open, an empty notes list — the ways to start one, as larger
// buttons: the create list's kinds that say `inEmptyState` (lib/createKinds), a kind with starts drawn as one button per
// start (筆記：文字 · 手寫 · 白板, then 上傳檔案). Nothing is listed here; what each button makes is the kind's own `run`.
//   <NewNoteChoices create={create} />

export default function NewNoteChoices({ create, size = "page" }: {
  /** The one create entry (hooks/useNodeCreation create); a note is asked for with how it starts. */
  create: (kind: string, options?: CreateOptions) => unknown;
  /** "page": the note pane; "panel": the narrow notes list. */
  size?: "page" | "panel";
}) {
  const t = useT();
  const online = useOnline();
  const isImported = useModuleFilter();
  const kinds = useMemo(() => createKindsFor(isImported).filter((kind) => kind.inEmptyState), [isImported]);
  return (
    <div className={`new-note-choices new-note-choices--${size}`}>
      {kinds.map((kind) => kind.starts?.length ? (
        <div key={kind.id} className="new-note-choices-row" role="group" aria-label={t(kind.label)}>
          {kind.starts.map((choice) => (
            <Button key={choice.start} className="new-note-choice" aria-label={`${t(kind.label)} · ${t(choice.label)}`}
              disabled={!online && kind.needsServer} onClick={() => void create(kind.id, { start: choice.start })}>
              <choice.Icon size={size === "page" ? 24 : 16} aria-hidden="true" />
              <span>{t(choice.label)}</span>
            </Button>
          ))}
        </div>
      ) : (
        <Button key={kind.id} className="new-note-choice new-note-choice--wide"
          disabled={!online && kind.needsServer} title={!online && kind.needsServer ? t("Needs a connection") : undefined}
          onClick={() => void create(kind.id)}>
          <kind.Icon size={size === "page" ? 24 : 16} aria-hidden="true" />
          <span>{t(kind.label)}</span>
        </Button>
      ))}
    </div>
  );
}
