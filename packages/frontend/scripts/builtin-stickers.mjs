// Rebuilds src/vendor/fluent-emoji/ (the stickers that come with the app) from a clone of the official repository at one fixed commit:
//   git clone https://github.com/microsoft/fluentui-emoji <dir> && git -C <dir> checkout <COMMIT>
//   npx tsx scripts/builtin-stickers.mjs <dir>          (in packages/frontend)
// Each file is the upstream "Flat" drawing, shrunk by svgo and rebuilt by the server's SVG sanitizer. The names, search words and ids of the
// stickers are in src/lib/builtinStickers.ts, keyed by the same file names.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { sanitizeSvg } from "../../backend/src/services/svgSanitize.ts";

const COMMIT = "1ffb34c752ecf5d402f04cfb4b392c77f57c54bc";
const SVGO = "svgo@3.3.2";

/** File name here → folder under the upstream assets/. */
const PICTURES = {
  // feelings
  "grinning-face": "Grinning face", "smiling-eyes": "Smiling face with smiling eyes", "tears-of-joy": "Face with tears of joy", "smiling-hearts": "Smiling face with hearts", "winking": "Winking face", "sunglasses": "Smiling face with sunglasses", "thinking": "Thinking face", "sleeping": "Sleeping face", "crying": "Loudly crying face", "angry": "Pouting face", "partying": "Partying face", "shocked": "Face screaming in fear",
  // marks
  "heart": "Red heart", "star": "Star", "sparkles": "Sparkles", "fire": "Fire", "hundred": "Hundred points", "check": "Check mark button", "cross": "Cross mark", "right-arrow": "Right arrow", "exclamation": "Red exclamation mark", "question": "Red question mark", "light-bulb": "Light bulb", "warning": "Warning",
  // weather
  "sun": "Sun", "cloudy": "Sun behind cloud", "rain": "Cloud with rain", "snowflake": "Snowflake", "rainbow": "Rainbow", "moon": "Crescent moon",
  // food
  "apple": "Red apple", "strawberry": "Strawberry", "ramen": "Steaming bowl", "shortcake": "Shortcake", "coffee": "Hot beverage", "bubble-tea": "Bubble tea",
  // study
  "books": "Books", "pencil": "Pencil", "memo": "Memo", "graduation-cap": "Graduation cap", "laptop": "Laptop", "alarm-clock": "Alarm clock", "pushpin": "Pushpin", "target": "Bullseye",
  // outings
  "airplane": "Airplane", "bus": "Bus", "bicycle": "Bicycle", "house": "House", "party-popper": "Party popper", "balloon": "Balloon", "gift": "Wrapped gift", "birthday-cake": "Birthday cake", "trophy": "Trophy",
  // animals
  "cat": "Cat face", "dog": "Dog face", "rabbit": "Rabbit face", "bear": "Bear", "panda": "Panda", "frog": "Frog", "butterfly": "Butterfly",
};

const source = process.argv[2];
if (!source) throw new Error("usage: npx tsx scripts/builtin-stickers.mjs <clone of microsoft/fluentui-emoji>");
const head = execFileSync("git", ["-C", source, "rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (head !== COMMIT) throw new Error(`the clone is at ${head}, not ${COMMIT}`);

const out = fileURLToPath(new URL("../src/vendor/fluent-emoji/", import.meta.url));
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const [name, folder] of Object.entries(PICTURES)) {
  const dir = join(source, "assets", folder, "Flat");
  const files = readdirSync(dir).filter((file) => file.endsWith(".svg"));
  if (files.length !== 1) throw new Error(`${folder}: expected one flat SVG`);
  copyFileSync(join(dir, files[0]), join(out, `${name}.svg`));
}
// The view box must stay: without it an SVG shown larger than 32 px does not grow.
const config = join(mkdtempSync(join(tmpdir(), "builtin-stickers-")), "svgo.config.cjs");
writeFileSync(config, 'module.exports = { multipass: true, floatPrecision: 2, plugins: [{ name: "preset-default", params: { overrides: { removeViewBox: false } } }] };');
execFileSync("npx", ["--yes", SVGO, "--config", config, "--folder", out, "--quiet"], { stdio: "inherit" });
let bytes = 0;
for (const name of Object.keys(PICTURES)) {
  const file = join(out, `${name}.svg`);
  // A space between numbers svgo ran together ("2.63.75" is 2.63 then .75): four of them read as an IP address to scripts/browserReleaseScan.mjs.
  const clean = sanitizeSvg(readFileSync(file, "utf8")).replace(/ d="[^"]*"/g, (path) => path.replace(/(\.\d+)(?=\.\d)/g, "$1 "));
  if (!clean.startsWith("<svg")) throw new Error(`${name}: not an SVG after cleaning`);
  writeFileSync(file, clean);
  bytes += Buffer.byteLength(clean);
}
copyFileSync(join(source, "LICENSE"), join(out, "LICENSE"));
console.log(`${Object.keys(PICTURES).length} pictures, ${bytes} bytes`);
