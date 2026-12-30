// What an AI that writes a space directly may write there (spine/aiWrite.ts; toolScope.ts assertWriteModeAllows).

/** Every kind of event, and whether an AI that writes a space directly may write it there. An AI that only suggests writes
 *  AI_SUGGESTION_CREATED and nothing else. A kind that is not listed is refused, and test/guards/aiDirectEvents.guard.test.ts
 *  fails until it is. Never, whatever the setting: deleting for good, publishing or changing what is public, members and
 *  permissions (its own included), connection codes and keys, and anything that approves its own work. */
export const AI_DIRECT_EVENTS: Readonly<Record<string, boolean>> = {
  // notes and what hangs on them: history brings each back
  NODE_CREATED: true, NODE_UPDATED: true, NODE_DELETED: true, NODE_UNDELETED: true, NODE_MOVED_SPACE: true, NODE_SPACE_CHANGED: true,
  NODE_VERSION_CHOSEN: true, ATTRIBUTE_SET: true, ATTRIBUTE_DELETED: true, ATTRIBUTE_CONFLICT: true, TAG_APPLIED: true, TAG_REMOVED: true,
  TAG_TEMPLATE_SLOT_FAILED: true, EDGE_CREATED: true, POINTER_CREATED: true, CANVAS_CREATED: true, CANVAS_UPDATED: true, BOARD_UPDATED: true,
  TASK_UPDATED: true, TASK_OCCURRENCE_MISSED: true, BLOCK_ANCHOR_CREATED: true, BLOCK_ANCHOR_CONFIRMED: true,
  BLOCK_ANCHOR_MAYBE: true, BLOCK_ANCHOR_LOST: true, BLOCK_ANCHOR_LINKED: true, BLOCK_NODE_CREATED: true, BLOCK_NODE_UPDATED: true,
  BLOCK_NODE_REMOVED: true, BLOCK_NODE_RESTORED: true, BOOKMARK_CREATED: true, PREVIEW_GENERATED: true, AI_SUGGESTION_CREATED: true, BODY_CONFLICT: true,
  // a new `{name}` in text the AI writes makes that tag (who may is still authority.ts; refusing it would refuse the whole save)
  TAG_CREATED: true,
  // views and functions: no AI tool writes them, and a view may name the property a gallery draws as a picture, which
  // would load an address already stored (the outside-content check reads only the notes a write touches)
  COLLECTION_VIEW_CREATED: false, COLLECTION_VIEW_UPDATED: false, FUNCTION_REF_ADDED: false, FUNCTION_REF_REMOVED: false,
  FUNCTION_REF_CONFIG_CHANGED: false,
  // deleting for good, or with nothing that brings it back
  NODE_PURGED: false, NODES_PURGED: false, RESCUE_SET_ASIDE: false, STICKER_PURGED: false, EDGE_DELETED: false, POINTER_DELETED: false,
  COLLECTION_VIEW_DELETED: false, CANVAS_DELETED: false,
  // publishing and what is public (NODE_PROMOTED turns a hidden note into an ordinary page of its space)
  NODE_PROMOTED: false, PUBLISH_SNAPSHOT_CREATED: false, PUBLISH_SNAPSHOT_REMOVED: false, SITE_CONFIG_UPDATED: false, SITE_TAKEN_DOWN: false,
  // members, permissions (its own too), spaces and the workspace
  SPACE_CREATED: false, SPACE_UPDATED: false, SPACE_DELETED: false, SPACE_MEMBER_SET: false, ACTOR_CREATED: false, ACTOR_UPDATED: false,
  ACTOR_DELETED: false, ACTOR_CLAIMED: false, ACTOR_INVITE_RENEWED: false, WORKSPACE_UPDATED: false, WORKSPACE_OWNER_TRANSFERRED: false,
  AGENT_RUNNER_CONFIGURED: false, AGENT_RUNNER_TOGGLED: false, AI_ROLE_REVIEW_RULE_SET: false, AI_ROLE_RUNTIME_SET: false,
  AI_ROLE_SERVICE_NAMED: false, MODULE_IMPORTED: false, MODULE_REMOVED: false,
  // connection codes, keys and sign-ins
  TOKEN_CREATED: false, TOKEN_ACCESS_CHANGED: false, TOKEN_REVOKED: false, TOKEN_DELETED: false, AI_CREDENTIAL_ADDED: false,
  AI_CREDENTIAL_REVOKED: false, SESSION_OPENED: false, SESSION_ENDED: false, FRESH_PROOF_LOCKED: false,
  // approving work
  AI_SUGGESTION_ACCEPTED: false, AI_SUGGESTION_REJECTED: false, EVENT_APPROVED: false, EFFECT_APPROVED: false, EFFECT_REJECTED: false,
  EFFECT_REQUEUED: false,
  // the whole workspace's vocabulary and data (a tag is in no space)
  TAG_UPDATED: false, TAG_SCHEMA_UPDATED: false, TAG_MERGED: false, TAG_IMPORTED: false, TAG_DEPENDENCY_MISSING: false,
  TAG_MODULES_MIGRATED: false, COLLECTION_SCHEMA_CREATED: false, BACKUP_RESTORED: false, BACKUP_RESTORE_UNDONE: false,
  // a person's own records
  FOCUS_STARTED: false, FOCUS_ENDED: false, FOCUS_EDITED: false, REVIEW_ATTEMPT_RECORDED: false, STICKER_SAVED: false,
  STICKER_SET_IMPORTED: false, STICKER_SET_IMPORT_UNDONE: false, STICKER_RENAMED: false, STICKER_MOVED: false, STICKER_DELETED: false,
  STICKER_RESTORED: false, STICKER_FAVOURITE_CHANGED: false,
  // written by the server about an AI's run, never by the AI through a mutation
  AGENT_SESSION_STARTED: false, AGENT_SESSION_ENDED: false, AGENT_TOOL_CALLED: false, AGENT_TOOL_FAILED: false, AGENT_BATCH: false,
  DISPATCHER_FAILED: false, NODE_RESTORED: false,
};
