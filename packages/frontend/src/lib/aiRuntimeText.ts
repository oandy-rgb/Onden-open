// The words for an AI role's ways of running (GET /api/ai/roles, panel-chat roles): its name, why it cannot be
// used, how it is doing. The server computes every "available" from facts; this file only words them. Used by
// the owner's settings (settings/spacesAndMembers) and the info panel's 「AI」 tab.
import { t, useT } from "./i18n";

// The server's runtime kinds: api and mcp.
export type RuntimeKind = "api" | "mcp" | (string & {});
/** `answering`: something is there to answer a request now (the server's answering program rule; absent from an older server). */
export type RuntimeEntry = { kind: RuntimeKind; available: boolean; unavailable_reason: string | null; answering?: boolean; answerer_seen_at?: string | null };

/** Why a request for an AI of the owner's own would not be answered now. The one sentence for it, wherever an AI is
 *  picked, mentioned or waited for. About the answering program only: the AI's own program may well be using Onden. */
export const notAnsweringText = (): string => t("The program that answers for this AI has not connected lately. It may be off, or its key may no longer work.");
/** The same in a few words, for a menu row or a one-row bar. */
export const notAnsweringShort = (): string => t("Waiting — the answering program is not connected");

/** The words for a way of running: its name, why it cannot be used, and how it is doing. */
export function useRuntimeText() {
  const t = useT();
  const label = (kind: RuntimeKind) =>
    kind === "api" ? t("API (runs on your server with your key)") : t("Your own AI (MCP)");
  const reason = (code: string | null) => ({
    no_model: t("Choose a model."), model_retired: t("The model was retired. Choose another."), cap_unanswered: t("Choose a monthly limit."),
    cap_reached: t("This month's limit is used up."),
    external_ai_off: t("No space lets this AI read and edit with AI allowed."), agent_disabled: t("Paused."), no_token: t("No key for your own AI yet."),
    no_key: t("No API key."), key_unchosen: t("Choose an API key."),
  } as Record<string, string>)[code ?? ""] ?? t("Not available right now.");
  /** One sentence on how a way of running is doing. */
  const status = (entry: RuntimeEntry) => {
    if (!entry.available) return reason(entry.unavailable_reason);
    return entry.answering === false ? notAnsweringText() : t("Ready.");
  };
  return { label, reason, status };
}
