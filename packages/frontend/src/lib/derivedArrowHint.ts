// Apart from lib/edgeRoles.ts (which re-exports it) so that the error wording does not bring the edge roles into the boot JS.

/** English source text (translate with t) for refusing to delete or retype
 *  a derived arrow; also the client wording of the server's 409 derived_edge. */
export const DERIVED_ARROW_HINT = "This arrow comes from the note's text (a [[link]]). Edit the note to change or remove it.";
