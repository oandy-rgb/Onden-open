import { Suspense } from "react";
import { Maximize2 } from "lucide-react";
import type { ContentNode } from "../lib/api";
import { useT } from "../lib/i18n";
import type { NoteFunctionRow } from "../modules";
import { Button } from "./ui";
import "./infoFunctions";
import "./NoteMargin.css";

// What the ＋ of 「有關」 opens: the things that can be done with this note, one line each. A function that draws its
// own place (the website's status and buttons) is shown as it draws it. Drawn in the page, not floating, so that a
// dialog opened from it is not closed by the press inside it.

/** The grey line under an action: the function's name, unless the label already says it (「＋ 任務」, 「播放簡報」), then its state. */
function actionNote(label: string, row: NoteFunctionRow): string {
  const name = label.includes(row.name) ? "" : row.name;
  return row.related ? name : [name, row.status].filter(Boolean).join(" · ");
}

type Props = { node: ContentNode; rows: readonly NoteFunctionRow[]; onOpenFullRelations: (id: string) => void };

export default function NoteActionList({ node, rows, onOpenFullRelations }: Props) {
  const t = useT();
  return (
    <ul className="note-margin-actions" aria-label={t("Actions for this note")}>
      {rows.map((row) => (row.Custom ? (
        <li key={row.id}><Suspense fallback={null}><row.Custom node={node} readOnly={false} /></Suspense></li>
      ) : row.action ? (
        <li key={row.id}>
          <Button variant="ghost" size="sm" className="note-margin-action" onClick={() => void row.action!.run()}>
            <row.Icon size={16} aria-hidden="true" />
            <span className="note-margin-action-label">{row.action.label}{actionNote(row.action.label, row) && <span className="note-margin-action-name">{actionNote(row.action.label, row)}</span>}</span>
          </Button>
        </li>
      ) : null))}
      <li>
        <Button variant="ghost" size="sm" className="note-margin-action" onClick={() => onOpenFullRelations(node.id)}>
          <Maximize2 size={16} aria-hidden="true" />
          <span className="note-margin-action-label">{t("Full relations")}</span>
        </Button>
      </li>
    </ul>
  );
}
