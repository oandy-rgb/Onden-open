// The consent page for signing an AI program in (backend services/aiSignInConsent.ts).

export type ConnectDetails = {
  id: string;
  /** `device`: the program has no browser and the owner typed its code. */
  kind: "code" | "device";
  /** What the program calls itself. Anyone can claim any name. */
  client_name: string;
  /** The host that published the program's description, checked by the server; null when the program registered itself. */
  client_site: string | null;
  /** Where the answer is sent: this computer, or a website. null for `device`. */
  returns_to: { this_computer: boolean; host: string } | null;
  asked_access: "read" | "write";
  /** `space_ids`: every space the AI is in. `view_only_space_ids`: those of them it can only read; allowing read and
   *  write changes one of these only when the choice names it in `upgrade_space_ids`. */
  agents: Array<{ id: string; name: string; writes_directly: boolean; created_at: string; space_ids: string[]; view_only_space_ids: string[] }>;
  /** Shared spaces. `ai_reading_on` false: the space gives no AI anything, whoever is added to it. */
  spaces: Array<{ id: string; name: string; ai_reading_on: boolean }>;
  /** The lengths a connection may be allowed for, in days. */
  durations: number[];
};

export type ConnectChoice =
  | { allow: false }
  /** `space_ids`: spaces to put the AI in. `upgrade_space_ids`: spaces it only reads that read and write may change. */
  | { allow: true; ai: { actor_id: string } | { new_name: string }; access: "read" | "write"; space_ids: string[]; upgrade_space_ids?: string[]; days: number };

/** `redirect_to`: where the browser goes so a `code` program hears the answer; null for `device`. */
export type ConnectAnswer = { redirect_to: string | null };
