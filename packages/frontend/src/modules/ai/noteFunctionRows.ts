import { Sparkles } from "lucide-react";
import { t, tn } from "../../lib/i18n";
import type { NoteFunctionEnv, NoteFunctionRow } from "../types";
import { aiLabel } from "../../lib/actorLabel";
import { scrollToSuggestionBar } from "../../lib/noteChatDom";

/** AI's part of 「有關」: the places an AI proposed for this note that wait for the person (the note's suggestion bar,
 *  hooks/useAiSuggestions), and 「全部接受」 under the ＋. No waiting place, nothing. */
export default function aiNoteFunctionRows({ suggestions, canEdit, online, nav }: NoteFunctionEnv): NoteFunctionRow[] {
  if (!suggestions || suggestions.pending === 0) return [];
  const { pending, acceptAll } = suggestions;
  const status = tn("1 place waits for your decision", "{n} places wait for your decision", pending);
  return [{
    id: "ai",
    Icon: Sparkles,
    name: aiLabel(),
    related: true,
    status,
    line: [{ text: status, run: () => { nav.showContent?.(); scrollToSuggestionBar(); } }, t(".")],
    action: canEdit && online ? { label: t("Accept all"), run: acceptAll } : undefined,
  }];
}
