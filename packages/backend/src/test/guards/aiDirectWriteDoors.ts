// Every way the product can give an AI actor the right to write notes directly (space_members.ai_write_mode = 'apply').
// The behaviour test src/test/aiDirectWriteDoors.integration.test.ts tries every write route of the real app, and fails when the set of ways it finds is not exactly this list: a new way in fails
// until it is added here (a reviewer sees it), and a way that is gone fails until it is removed. The list is held
// to "only shrinks" by `npm run ratchet:check` (// ratchet:list), so adding a door needs the owner's
// `ratchet-override` in the commit message.
//
// Limit of the probe: it asks for a direct write under the field names the product has used (`ASKS` in the test:
// write_mode, review_rule) and sees only changes to space_members.ai_write_mode through HTTP. A new door that uses another field
// name, or that is not an HTTP route (a service, a migration, an import), is not found; whoever adds one extends `ASKS`.
//
// What a door is NOT: the owner's own choice made on the AI page is a door (it is the one way left); the default of
// a new AI is suggest-only (createActor), the API way of running is suggest-only whatever is stored, and a token
// cannot upgrade its own role — none of those is listed because none yields a direct write.

// ratchet:list ai-direct-write-doors
export const DIRECT_WRITE_DOORS: Readonly<Record<string, string>> = {
  "PATCH /api/ai/roles/:actor_id": "the owner switches one space of an AI to 「直接寫」 on Settings › AI (a confirm names the consequence); only the owner may, and only for an AI with an @name",
};
