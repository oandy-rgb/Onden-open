// Writes fullstack/generated/hostContract.json: the few values the Playwright specs need from the
// workspace packages (the client protocol header, the default site design, one app look and its colours). Run on the HOST by run.sh
// and by `npm run check:specs`; the specs read the JSON through fullstack/hostContract.ts and import
// nothing from packages/*, because the runner container mounts only e2e/ (see e2e/README.md).
// Run with the repo's tsx and the site tsconfig, whose `paths` resolve @onden/markdown to its source:
//   npx tsx --tsconfig ../site/tsconfig.json e2e/scripts/writeHostContract.ts   (from packages/frontend)
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CLIENT_PROTOCOL, CLIENT_PROTOCOL_HEADER } from "../../../markdown/src/sharedContract.ts";
import { defaultDesign } from "../../../site/src/designV3.ts";
import { DEFAULT_APP_LOOK } from "../../../site/src/appLook.ts";
import { appTokens } from "../../../site/src/palette.ts";

const out = resolve(dirname(fileURLToPath(import.meta.url)), "../fullstack/generated/hostContract.json");
mkdirSync(dirname(out), { recursive: true });
// A look that is not the default, with the colours the site should compute from it.
const look = { accent: "#2f6b4f", paper: "#f3f2ea", font: "sans" } as const;
const siteLook = { look, light: appTokens(look.accent, look.paper, "light"), dark: appTokens(look.accent, look.paper, "dark"), fallback: DEFAULT_APP_LOOK };
writeFileSync(out, JSON.stringify({ clientProtocol: CLIENT_PROTOCOL, clientProtocolHeader: CLIENT_PROTOCOL_HEADER, defaultDesign: defaultDesign(), siteLook }, null, 2) + "\n");
console.log(`wrote ${out}`);
