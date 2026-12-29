import type { SchemaField, Tag } from "./api";

// Field inheritance (docs/architecture/module-library.md rule 2): the fields
// notes with a tag get are its own plus those of every tag it extends, the
// nearest declaration winning — computed by the server (backend services/
// tagFields.ts) and shipped in the catalog as `effective_fields`. Read a tag's
// fields through here whenever the question is "what does a note with this
// tag get"; its own `schema_fields` are only for editing its schema.

export type TagField = SchemaField & { inherited_from?: string };

/** The fields notes with `tag` get (its own when the server sent nothing more). */
export function tagFields(tag: Pick<Tag, "schema_fields" | "effective_fields">): TagField[] {
  return tag.effective_fields ?? tag.schema_fields ?? [];
}
