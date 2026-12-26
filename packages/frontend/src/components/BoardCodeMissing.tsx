import { t } from "../lib/i18n";
import { missingPartMessage } from "./OptionalPartBoundary";
import ReloadPart from "./ReloadPart";
import "./BoardCodeMissing.css";

/** What did not load, then why: the right-click menu says the same, where "this part" alone would not say which. */
export function boardMissingMessage(): string {
  return t("The whiteboard didn't load. {why}", { why: missingPartMessage() });
}

/** Where the board would be when its code did not load: why, and the way to get it. */
export default function BoardCodeMissing() {
  return (
    <div className="board-code-missing" role="alert">
      <p>{boardMissingMessage()}</p>
      <ReloadPart />
    </div>
  );
}
