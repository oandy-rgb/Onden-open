// What the screens ask about tags and their functions. Apart from lib/tagModules.ts (the shapes and the rules the
// shell reads) so that only those screens load it.
import type { ContentNode, Tag } from "./api";
import { tagFunctions, tagsProvidingModule, type TagModule } from "./tagModules";
import { tagIdsExtending } from "@onden/markdown/contract";

/** The tag a tag's `module` settings live on: the tag its function reference names (the module's tag for
 *  a tag that added the function). Null when that tag is not visible here. */
export function abilitySource(tags: readonly Tag[], tagId: string, module: TagModule): Tag | null {
  const tag = tags.find((candidate) => candidate.id === tagId);
  if (!tag) return null;
  if (tag.schema_module === module) return tag;
  const source = tagFunctions(tag).find((fn) => fn.id === module)?.source_tag_id;
  return source ? tags.find((candidate) => candidate.id === source) ?? null : null;
}

/** The tags that extend `tagId` at any depth, not including it (what can no
 *  longer be inherited without a cycle). Membership is nodeTags.memberTagIds. */
export function tagsExtending(tags: readonly Pick<Tag, "id" | "schema_extends">[], tagId: string): string[] {
  return tagIdsExtending(tags.map((tag) => ({ id: tag.id, extendsIds: tag.schema_extends ?? [] })), tagId);
}

export function nodeHasTagModule(node: ContentNode, tags: Tag[], module: TagModule): boolean {
  return tagsProvidingModule(node, tags, module).length > 0;
}
