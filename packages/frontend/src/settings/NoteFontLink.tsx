import { Type } from "lucide-react";
import { useT } from "../lib/i18n";
import type { SettingContext } from "../lib/settingsTypes";
import { DataRow } from "./DataRow";
import { noteFontName } from "./NoteFontCards";
import { useNoteFont } from "./useNoteFont";

// Settings › Appearance: one row that says which font notes use and opens the 書寫 page,
// where the font is chosen. The app's own text keeps the system font, so the font is not
// an appearance setting; this row is for whoever looks for it here first.
export default function NoteFontLink({ ctx }: { ctx: SettingContext }) {
  const t = useT();
  const font = useNoteFont();
  if (!ctx.openTab) return null;
  return <DataRow title={t("Note font")} icon={<Type size={20} />} value={noteFontName(font, t)} onOpen={() => ctx.openTab?.("notes")} />;
}
