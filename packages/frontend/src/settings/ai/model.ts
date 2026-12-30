// 設定 › AI as data: the owner's API keys, connection codes and AIs, and what each AI can do now. A code belongs to
// exactly one AI, so it is part of that AI's card; only a key, which several AIs may share, is listed on its own.
// No network here.
import type { AiRoleInfo } from "./aiRoleInfo";

export { AI_NAME_MAX } from "@onden/markdown";

export type KeyConnection = { kind: "key"; id: string; label: string; last4: string; baseUrl: string; createdAt: string };
/** A connection code belongs to one AI: it reaches the spaces that AI stands in. */
export type CodeConnection = { kind: "code"; id: string; actorId: string; name: string; createdAt: string; lastUsedAt: string | null; access: "read" | "write" };
export type Connection = KeyConnection | CodeConnection;

export type AiPageData = { offered: boolean; keys: KeyConnection[]; codes: CodeConnection[]; roles: AiRoleInfo[] };

/** What an AI runs on right now. `lost`: it runs through the API but its key is gone (deleted, or never chosen). */
type RoleConnection =
  | { kind: "key"; key: KeyConnection }
  | { kind: "code"; code: CodeConnection }
  | { kind: "lost" }
  | { kind: "none" };

export function connectionOf(role: AiRoleInfo, data: AiPageData): RoleConnection {
  if (role.default_runtime === "api") {
    const key = role.api?.credential_id ? data.keys.find((k) => k.id === role.api!.credential_id) : undefined;
    return key ? { kind: "key", key } : { kind: "lost" };
  }
  const code = data.codes.find((c) => c.actorId === role.actor_id);
  return code ? { kind: "code", code } : { kind: "none" };
}

/** The AIs that run on this key. */
export const rolesUsingKey = (key: KeyConnection, data: AiPageData): AiRoleInfo[] =>
  data.roles.filter((r) => r.default_runtime === "api" && r.api?.credential_id === key.id);

/** An AI's live connection codes. */
export const codesOf = (role: AiRoleInfo, data: AiPageData): CodeConnection[] => data.codes.filter((c) => c.actorId === role.actor_id);

/** Whether something stands in the AI's way altogether. `off` carries the server's reason code (null = the connection
 *  itself is missing). What it can do when nothing does is `abilitiesOf`. */
type RoleState = { state: "ready" } | { state: "paused" } | { state: "off"; reason: "key_deleted" | "no_connection" | string };

function roleState(role: AiRoleInfo, connection: RoleConnection): RoleState {
  if (connection.kind === "lost") return { state: "off", reason: "key_deleted" };
  if (connection.kind === "none") return { state: "off", reason: "no_connection" };
  if (!role.enabled) return { state: "paused" };
  const way = role.runtimes.find((r) => r.kind === role.default_runtime);
  if (way && !way.available) return { state: "off", reason: way.unavailable_reason ?? "unknown" };
  return { state: "ready" };
}

/** The two things an AI can do for its owner, each with its own state: they are separate facts from the server.
 *  `tools`: its own program uses the notes with a connection code (`usedAt`: when it last did); null for an AI that
 *  runs on a key and has no code. `answering`: what is asked inside Onden gets answered. */
export type Abilities = {
  tools: { hasCode: boolean; usedAt: string | null; paused: boolean } | null;
  answering:
    | { state: "yes"; keyName: string | null } | { state: "paused" } | { state: "off" }
    /** It runs on the owner's own AI and no answering program is there; `seenAt`: when one last was. */
    | { state: "needs_program"; seenAt: string | null };
};

export function abilitiesOf(role: AiRoleInfo, data: AiPageData): Abilities {
  const connection = connectionOf(role, data);
  const hasCode = codesOf(role, data).length > 0;
  const tools = hasCode || role.default_runtime === "mcp" ? { hasCode, usedAt: role.program_used_at ?? null, paused: role.paused === true } : null;
  const way = role.runtimes.find((r) => r.kind === role.default_runtime);
  const state = roleState(role, connection);
  const answering: Abilities["answering"] = state.state !== "ready" ? { state: state.state }
    : way?.answering ? { state: "yes", keyName: connection.kind === "key" ? connection.key.label : null }
    : role.default_runtime === "mcp" ? { state: "needs_program", seenAt: way?.answerer_seen_at ?? null }
    : { state: "off" };
  return { tools, answering };
}

/** The one thing that stands between the owner and using an AI, and the step that fixes it: what the list's row and
 *  the AI's own page say and offer. Only one is said at a time, the first that has to be fixed; `ready` has no step.
 *  `change_connection`: give it another connection. `connect`: make it a connection code. `resume`: un-pause it.
 *  `add_to_space` / `choose_spaces`: what it may do where. `answer`: start the program that answers in Onden.
 *  `open_connection`: its connection's own settings (model, monthly limit, key). */
export type Situation =
  | { kind: "ready"; step: null }
  | { kind: "off"; reason: string; step: "change_connection" | "connect" | "choose_spaces" | "open_connection" }
  | { kind: "paused"; step: "resume" }
  | { kind: "no_space"; step: "add_to_space" }
  | { kind: "needs_program"; seenAt: string | null; step: "answer" };

export function situationOf(role: AiRoleInfo, data: AiPageData): Situation {
  const state = roleState(role, connectionOf(role, data));
  const reason = state.state === "off" ? state.reason : null;
  if (reason === "key_deleted") return { kind: "off", reason, step: "change_connection" };
  if (reason === "no_connection" || reason === "no_token") return { kind: "off", reason, step: "connect" };
  if (state.state === "paused" || reason === "agent_disabled") return { kind: "paused", step: "resume" };
  // A new AI is in no space (the server never adds one): the next step is the owner's, whatever the connection, and
  // it says more than the API's own "needs a space" reason.
  if (Object.keys(role.spaces).length === 0) return { kind: "no_space", step: "add_to_space" };
  if (reason !== null) return { kind: "off", reason, step: reason === "external_ai_off" ? "choose_spaces" : "open_connection" };
  const { answering } = abilitiesOf(role, data);
  return answering.state === "needs_program" ? { kind: "needs_program", seenAt: answering.seenAt, step: "answer" } : { kind: "ready", step: null };
}

/** AIs in the order the server lists them (by @name). */
export const sortedRoles = (roles: readonly AiRoleInfo[]): AiRoleInfo[] =>
  [...roles].sort((a, b) => a.handle.localeCompare(b.handle));
