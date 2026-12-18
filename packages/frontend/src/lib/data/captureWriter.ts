import { sendWrite } from "./onlineWrite";

// Things brought into the workspace from outside: a link, the capture inbox, a folder of Obsidian notes. Online only.
export const captureWriter = {
  /** Make a note of a web page (title, summary, picture, link), at the top
   *  level of the person's own space; answers the new note's id. Quick capture
   *  sends a capture that is only a web address here. */
  bookmark: async (url: string): Promise<string> =>
    (await sendWrite<{ id: string }>("POST", "/api/bookmark", { url })).id,
  /** Ask the server to make the inbox tag if nobody has yet; answers its id. */
  ensureInboxTag: async (): Promise<string> => (await sendWrite<{ tag_id: string }>("POST", "/api/capture/inbox", {})).tag_id,
  importObsidian: <T>(body: unknown) => sendWrite<T>("POST", "/api/import/obsidian", body),
};
