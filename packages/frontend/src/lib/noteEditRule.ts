// Who may change a note, for the data layer. The rule is lib/capabilities' and it puts it here when it loads; the data
// layer cannot import it (capabilities reads the spaces through the data layer's own entry). This file imports nothing,
// so neither side can load before it. No editor is shown without capabilities loaded.

import type { ContentNode } from "./api";

export const noteEditRule: { mayEdit: (node: ContentNode) => boolean } = { mayEdit: () => true };
