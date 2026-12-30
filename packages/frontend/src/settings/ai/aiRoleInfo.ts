// What the owner's settings know about one AI role (GET /api/ai/roles): how its edits
// take effect, which ways of running work right now and why not, this month's use.
// The server computes every "available" from facts; this file only words them.
import { useCallback, useEffect, useState } from "react";

import type { AiRoleApiSettings } from "@onden/contract";
import { reads } from "../../lib/data";

export type { RuntimeKind, RuntimeEntry } from "../../lib/aiRuntimeText";
import type { RuntimeKind, RuntimeEntry } from "../../lib/aiRuntimeText";
/** The API way of running: key (id, label and last four only), model, limits, spend so far. */
export type ApiSettings = AiRoleApiSettings;
export type AiRoleInfo = {
  actor_id: string; handle: string; name: string; enabled: boolean; default_runtime: RuntimeKind;
  runtimes: RuntimeEntry[];
  /** A person paused it, so its connection codes are refused (absent from an older server, which refused none). */
  paused?: boolean;
  /** When an AI program last used Onden with one of its connection codes (absent from an older server). */
  program_used_at?: string | null;
  /** It runs through the API, where its changes are always suggestions. */
  review_rule_locked: boolean;
  /** The spaces where its changes go straight in (absent from an older server). */
  direct_space_ids?: string[];
  /** Where it stands in each shared space it is in; a space it is not in is absent. */
  spaces: Record<string, "view" | "edit">;
  usage_this_month: { input_tokens: number; output_tokens: number; cost_estimate_micro_usd: number | null };
  runner_seen_at: string | null;
  api: ApiSettings | null;
  /** Who answers, as the answerer program last said; null = none has said. `service_name`: the owner's own name when
   *  set, else the one it reported. Informational only (AnswererLine). Absent from an older server. */
  answerer?: { mode: "managed"; tool: string | null; host: string | null } | { mode: "external"; service_name: string | null } | null;
  /** The owner's own name for the external service; null = use the reported one. */
  external_service_name?: string | null;
};

/** One role's info, loaded again whenever `refreshKey` changes. Null while loading or when the read fails. */
export function useAiRoleInfo(actorId: string, refreshKey: number) {
  const [role, setRole] = useState<AiRoleInfo | null>(null);
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let cancelled = false;
    reads.aiRuntime.roles<AiRoleInfo>()
      .then((r) => { if (!cancelled) setRole(r.roles.find((x) => x.actor_id === actorId) ?? null); })
      .catch(() => { if (!cancelled) setRole(null); });
    return () => { cancelled = true; };
  }, [actorId, refreshKey, version]);
  const reload = useCallback(() => setVersion((n) => n + 1), []);
  return { role, reload };
}

export { useRuntimeText } from "../../lib/aiRuntimeText";
