import { sendWrite } from "./onlineWrite";

// What a person does to search by meaning. Online only: the server does it, nothing is queued.
export const semanticWriter = {
  /** Owner only. The download runs on after the answer; `reads.modules.semantic.status` follows it. */
  downloadModel: (workspaceId: string) => sendWrite("POST", "/api/semantic/model", { workspace_id: workspaceId }),
};
