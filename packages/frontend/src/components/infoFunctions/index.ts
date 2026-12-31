// The 「有關」 tab's zh-TW strings, added to the dictionary when a part that shows
// them loads (this folder's entry: importing it registers them): the panel (NoteMargin, NoteActionList), a module's rows (hooks/useNoteFunctions)
// and the ⋯ menu's word count (NoteStatsBlock). Kept out of the boot dictionary.
import { registerDictionary } from "../../lib/i18n";
import { INFO_FUNCTIONS_ZH_TW } from "./strings.zh-TW";

registerDictionary("zh-TW", INFO_FUNCTIONS_ZH_TW);
