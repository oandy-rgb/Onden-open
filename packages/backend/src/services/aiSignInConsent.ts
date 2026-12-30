// The owner's side of signing an AI program in (aiSignIn.ts is the protocol side): what the consent page shows, and
// what "allow" does. Allowing only orders existing operations (make an AI, give it spaces, mint a token), in one
// transaction, so there is no second way to grant anything and a refusal at any step leaves nothing behind.
//
// Owner only, checked here and again by each operation. An agent's token never reaches this: it is confined to
// /api/mcp (app.ts).
import { randomBytes } from "node:crypto";
import { sql } from "kysely";
import { isUuid } from "@onden/markdown";
import type { ConnectChoice, ConnectDetails, ConnectAnswer } from "@onden/contract";
import { db } from "../dbKysely.js";
import { StatusError } from "../statusError.js";
import { isAiPaused } from "../spine/aiPause.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { SYSTEM_EXTERNAL_ID_SQL } from "../spine/systemActor.js";
import type { ActorCtx } from "../types.js";
import { sha256Hex } from "../utils.js";
import { mintToken } from "./actors.js";
import { addAi } from "./aiSetup.js";
import { setRunnerEnabled } from "./agentSessions.js";
import { assertOwner } from "./aiCredentials.js";
import { answerUrl, signInAddress, userCodeKey } from "./aiSignIn.js";
import { setMember } from "./spaces.js";
import { getWorkspaceId } from "./workspaceId.js";

/** How long a connection may be allowed for. Each one ends; the owner signs in again after. */
const CONNECTION_DAYS = [1, 7, 30, 90, 365] as const;
const CODE_SECONDS = 60;

const gone = () => new StatusError(404, "connect_request_gone");

const waiting = async (requestId: string) => db.selectFrom("oauth_requests").selectAll()
  .where(sql<boolean>`id::text = ${requestId}`).where("workspace_id", "=", await getWorkspaceId())
  .where("status", "=", "waiting").where("expires_at", ">", sql<Date>`now()`);

/** The waiting request, by the id in the consent page's link or by the code a program with no browser showed. */
export async function describeRequest(actor: ActorCtx, which: { id: string } | { user_code: string }): Promise<ConnectDetails> {
  await assertOwner(actor);
  const workspaceId = await getWorkspaceId();
  const request = "id" in which
    ? await (await waiting(which.id)).executeTakeFirst()
    : await db.selectFrom("oauth_requests").selectAll().where("workspace_id", "=", workspaceId)
      .where("user_code_hash", "=", userCodeKey(which.user_code)).where("status", "=", "waiting").where("expires_at", ">", sql<Date>`now()`).executeTakeFirst();
  if (!request) throw gone();
  // Seen by the owner: from here a full waiting list does not drop it (aiSignIn.ts addWaiting).
  await withEventTransaction(workspaceId, async () => {
    await db.updateTable("oauth_requests").set({ owner_opened_at: sql<Date>`now()` }).where("id", "=", request.id).execute();
  });
  const agents = await db.selectFrom("actors").select(["id", "name", "created_at"])
    .where("workspace_id", "=", workspaceId).where("type", "=", "agent")
    .where(sql<boolean>`external_id IS DISTINCT FROM ${sql.raw(SYSTEM_EXTERNAL_ID_SQL)}`).orderBy("created_at").execute();
  const spaces = await db.selectFrom("spaces")
    .select(["id", "name", sql<boolean>`coalesce(capabilities->>'external_ai' = 'true', false)`.as("ai_reading_on")])
    .where("workspace_id", "=", workspaceId).where("kind", "=", "shared").where("deleted_at", "is", null).orderBy("name").execute();
  const listed = new Set(spaces.map((s) => s.id));
  const members = await db.selectFrom("space_members").select(["space_id", "actor_id", "permission", "ai_write_mode"])
    .where("actor_id", "in", agents.length ? agents.map((a) => a.id) : [null as unknown as string]).execute();
  const redirect = request.redirect_uri ? new URL(request.redirect_uri) : null;
  return {
    id: request.id,
    kind: request.kind as "code" | "device",
    client_name: request.client_name,
    client_site: request.client_site,
    returns_to: !redirect ? null : redirect.protocol === "http:" ? { this_computer: true, host: redirect.host } : { this_computer: false, host: redirect.host },
    asked_access: request.asked_access as "read" | "write",
    agents: agents.map((a) => ({
      id: a.id, name: a.name, writes_directly: members.some((m) => m.actor_id === a.id && m.permission === "edit" && m.ai_write_mode === "apply"), created_at: new Date(a.created_at).toISOString(),
      space_ids: members.filter((m) => m.actor_id === a.id).map((m) => m.space_id),
      view_only_space_ids: members.filter((m) => m.actor_id === a.id && m.permission === "view" && listed.has(m.space_id)).map((m) => m.space_id),
    })),
    spaces,
    durations: [...CONNECTION_DAYS],
  };
}

export async function answerRequest(actor: ActorCtx, requestId: string, choice: ConnectChoice): Promise<ConnectAnswer> {
  await assertOwner(actor);
  const workspaceId = await getWorkspaceId();
  const base = signInAddress();
  if (!base) throw gone();
  return withEventTransaction(workspaceId, async () => {
    const owner = await resolveCurrentActor(actor, workspaceId);
    await assertOwner(owner);
    const request = await (await waiting(requestId)).forUpdate().executeTakeFirst();
    if (!request) throw gone();
    const back = (params: Record<string, string>) =>
      (request.kind === "code" ? answerUrl(request.redirect_uri!, base, request.state, params) : null);
    if (choice.allow !== true) {
      await db.updateTable("oauth_requests").set({ status: "refused" }).where("id", "=", request.id).execute();
      return { redirect_to: back({ error: "access_denied" }) };
    }
    // Refused rather than guessed: nothing is widened by a missing or unknown field.
    if (choice.access !== "read" && choice.access !== "write") throw new StatusError(400, "invalid_access");
    if (!CONNECTION_DAYS.includes(choice.days as (typeof CONNECTION_DAYS)[number])) throw new StatusError(400, "invalid_duration");
    const uuids = (ids: unknown) => Array.isArray(ids) && ids.every((id) => typeof id === "string" && isUuid(id));
    if (!uuids(choice.space_ids) || (choice.upgrade_space_ids !== undefined && !uuids(choice.upgrade_space_ids))) throw new StatusError(400, "invalid_spaces");
    // The body comes from outside: its shape is checked, not assumed from the type.
    const ai = choice.ai as { new_name?: unknown; actor_id?: unknown } | null | undefined;
    if (typeof ai !== "object" || !ai || typeof ("new_name" in ai ? ai.new_name : ai.actor_id) !== "string") throw new StatusError(400, "invalid_ai");

    let actorId: string;
    if ("new_name" in choice.ai) {
      actorId = (await addAi(owner, workspaceId, choice.ai.new_name)).actorId;
      await setRunnerEnabled(workspaceId, actorId, true, { actor: owner });
    } else {
      const agent = await db.selectFrom("actors").select("id").where("workspace_id", "=", workspaceId)
        .where("type", "=", "agent").where(sql<boolean>`id::text = ${choice.ai.actor_id}`).executeTakeFirst();
      if (!agent) throw new StatusError(404, "agent_not_found");
      // A paused AI's codes open nothing (spine/currentActor.ts): say so now, not after the program has collected one.
      if (await isAiPaused(agent.id)) throw new StatusError(409, "ai_paused");
      actorId = agent.id;
    }
    // Spaces belong to the AI, not to this connection. Two separate lists, both read against what is true now, under the
    // workspace's event lock: `space_ids` only adds spaces it is not in; `upgrade_space_ids` (read and write only) turns
    // "view" into "edit" where it still is "view" in a space still open to AI. So a space the owner took it out of while
    // the page was open is not given back, and nothing is lowered.
    const has = new Map((await db.selectFrom("space_members").select(["space_id", "permission"]).where("actor_id", "=", actorId).execute())
      .map((m) => [m.space_id, m.permission]));
    for (const spaceId of new Set(choice.space_ids)) {
      if (!has.has(spaceId)) await setMember(owner, workspaceId, spaceId, actorId, choice.access === "write" ? "edit" : "view");
    }
    const asked = choice.access === "write" ? (choice.upgrade_space_ids ?? []).filter((id) => has.get(id) === "view") : [];
    if (asked.length) {
      const open = await db.selectFrom("spaces").select("id").where("workspace_id", "=", workspaceId).where("kind", "=", "shared")
        .where("deleted_at", "is", null).where(sql<boolean>`capabilities->>'external_ai' = 'true'`).where("id", "in", asked).execute();
      for (const { id } of open) await setMember(owner, workspaceId, id, actorId, "edit");
    }
    // The connection: an ordinary token, listed and revoked on the AI's card like any other. Its secret is thrown away
    // here and the sign-in row marks it unusable until the program collects (aiSignIn.ts issue).
    const { at } = (await sql<{ at: Date }>`SELECT now() + make_interval(days => ${choice.days}) AS at`.execute(db)).rows[0]!;
    const token = await mintToken(owner, actorId, { name: request.client_name, access: choice.access, expires_at: new Date(at).toISOString() });
    await db.insertInto("agent_token_sign_ins").values({ token_id: token.id, client_id: request.client_id, access_expires_at: sql<Date>`now()` }).execute();
    const code = request.kind === "code" ? randomBytes(32).toString("base64url") : null;
    await db.updateTable("oauth_requests").set({
      status: "allowed", token_id: token.id,
      ...(code ? { secret_hash: sha256Hex(code), expires_at: sql<Date>`now() + make_interval(secs => ${CODE_SECONDS})` } : {}),
    }).where("id", "=", request.id).execute();
    return { redirect_to: code ? back({ code }) : null };
  });
}
