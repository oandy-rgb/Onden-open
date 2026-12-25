// Making an AI as the owner's 設定 › AI page does: the connection it runs on, the AI itself, its @handle,
// and switched on — in ONE transaction, so a refusal at any step (a key the service rejects, a taken name, a
// model that is gone) leaves nothing behind: no AI without a connection, no key nobody asked to keep. Every
// step is the existing domain operation (createActor, configureRunner, setRoleRuntime, mintToken); this file
// only orders them.
//
// Where it stands: nowhere. A new AI is in no space, not even one whose "AI can read" switch is on (owner
// 2026-12-11: 「不自動加入任何空間」): which notes an AI may read is the owner's choice, made space by space with
// the one write path for standings (services/spaces.ts setMember, drawn by 設定 › AI's space rows). Until then
// the API runtime says `external_ai_off` and a connection code reaches nothing. An AI is born suggest-only
// (createActor starts every agent in `suggest`).
import type { AiConnectionInput, SetUpAiRequest, SetUpAiResult } from "@onden/contract";
import { db } from "../dbKysely.js";
import type { ActorCtx } from "../types.js";
import { withEventTransaction } from "../spine/eventTransaction.js";
import { resolveCurrentActor } from "../spine/currentActor.js";
import { createActor, mintToken } from "./actors.js";
import { AgentSessionError } from "./agentSessionError.js";
import { configureRunner, setRunnerEnabled } from "./agentSessions.js";
import { addCredential, assertOwner, normalizeBaseUrl } from "./aiCredentials.js";
import { askService, detect } from "./aiCredentialSetup.js";
import { setRoleRuntime } from "./aiRoles.js";
import { isProtocolId, listModels, type ApiModel, type ProtocolId } from "./agentRuntime/index.js";

/** `ai`, else `ai2`, `ai3`… : the first handle no other AI in the workspace answers to. */
async function freeHandle(workspaceId: string, wanted: string | undefined): Promise<string> {
  const taken = new Set((await db.selectFrom("agent_runners").select("handle").where("workspace_id", "=", workspaceId).execute()).map((r) => r.handle));
  if (wanted) return wanted; // a chosen handle is the owner's: a clash is told (handle_taken), never silently changed
  if (!taken.has("ai")) return "ai";
  for (let n = 2; n < 1000; n++) if (!taken.has(`ai${n}`)) return `ai${n}`;
  throw new AgentSessionError("invalid_runner", "no free @name was found", 409);
}

/** The AI itself and its @handle: in no space, suggest-only, not yet switched on. Call inside the caller's event
 *  transaction. Also how signing a program in makes a new AI (aiSignInConsent.ts). */
export async function addAi(owner: ActorCtx, workspaceId: string, rawName: string, wantedHandle?: string): Promise<{ actorId: string; handle: string }> {
  const name = String(rawName ?? "").trim();
  if (!name || name.length > 80) throw new AgentSessionError("invalid_runner", "the name must be 1–80 characters", 422);
  const created = await createActor(owner, async () => ({ name, type: "agent" }));
  const actorId = created.id as string;
  const handle = await freeHandle(workspaceId, wantedHandle?.trim().toLowerCase() || undefined);
  await configureRunner(workspaceId, actorId, { handle }, { actor: owner });
  return { actorId, handle };
}

export async function setUpAi(workspaceId: string, input: SetUpAiRequest, { actor }: { actor: ActorCtx }): Promise<SetUpAiResult> {
  await assertOwner(actor);
  const name = input.name.trim();
  if (!name || name.length > 80) throw new AgentSessionError("invalid_runner", "the name must be 1–80 characters", 422);
  const connection: AiConnectionInput = input.connection;
  if (connection.kind === "api_new" && connection.protocol !== undefined && !isProtocolId(connection.protocol)) {
    throw new AgentSessionError("invalid_credential", "unknown format", 422);
  }
  // Everything that asks a service takes a while and writes nothing: it all happens HERE, before the transaction, so the
  // workspace's event lock is never held while waiting on someone else's server. Inside, only checks and writes remain.
  let detected: ProtocolId | null = null;
  let models: ApiModel[] | undefined;
  if (connection.kind === "api_new") {
    const baseUrl = normalizeBaseUrl(connection.base_url);
    const apiKey = connection.api_key.trim();
    detected = (connection.protocol as ProtocolId | undefined) ?? await detect(baseUrl, apiKey);
    models = await askService(detected, { baseUrl, apiKey });
  } else if (connection.kind === "api") {
    models = await listModels(workspaceId, connection.credential_id).catch(() => {
      throw new AgentSessionError("model_unavailable", "the model list could not be read with this key", 409);
    });
  }
  if (models && connection.kind !== "mcp") {
    const found = models.find((m) => m.id === connection.model);
    if (!found || found.lifecycle === "retired") throw new AgentSessionError("model_unavailable", "that model is not available for this key", 409);
  }

  return withEventTransaction(workspaceId, async () => {
    const owner = await resolveCurrentActor(actor, workspaceId);
    let credentialId: string | null = null;
    if (connection.kind === "api") credentialId = connection.credential_id;
    if (connection.kind === "api_new") {
      credentialId = (await addCredential(workspaceId, {
        label: connection.label, apiKey: connection.api_key, baseUrl: connection.base_url, protocol: detected!,
        inputPricePerM: connection.input_price_per_m, outputPricePerM: connection.output_price_per_m,
      }, { actor: owner })).id;
    }

    const { actorId, handle } = await addAi(owner, workspaceId, name, input.handle);
    if (connection.kind !== "mcp") {
      await setRoleRuntime(workspaceId, actorId, {
        defaultRuntime: "api", api: { credentialId: credentialId!, model: connection.model, cap: connection.cap, knownModels: models },
      }, { actor: owner });
    }
    await setRunnerEnabled(workspaceId, actorId, true, { actor: owner });
    const minted = connection.kind === "mcp" ? await mintToken(owner, actorId, { name: connection.key_name?.trim() || name, access: connection.key_access ?? "write" }) : null;
    return { actor_id: actorId, handle, credential_id: connection.kind === "api_new" ? credentialId : null, token: minted?.token ?? null };
  });
}
