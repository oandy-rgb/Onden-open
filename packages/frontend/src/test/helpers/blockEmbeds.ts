// A block embed (`kind: "block"`) is no longer something a note's text says: the design studio and the review card make
// one from an anchor id. The widget and sheet tests make one from text with this, reading `![[Note#^id]]` as the app
// reads it (a heading `^id`) and turning that into the block embed those screens would build.
//
//   vi.mock("../lib/embeds", async (original) => (await import("./helpers/blockEmbeds")).withBlockEmbeds(await original()));

import type * as Embeds from "../../lib/embeds";

export function withBlockEmbeds(original: typeof Embeds): typeof Embeds {
  const resolveEmbed: typeof Embeds.resolveEmbed = (...args) => {
    const embed = original.resolveEmbed(...args);
    if (embed.kind !== "note" || !embed.heading?.startsWith("^")) return embed;
    return { kind: "block", ref: { ...embed.ref, heading: null }, label: embed.label, node: embed.node, blockId: embed.heading.slice(1) };
  };
  return { ...original, resolveEmbed };
}
