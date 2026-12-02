import type { CapacitorConfig } from "@capacitor/cli";

// One config, two editions of the same Android shell (ONDEN_SHELL_EDITION, set by .github/workflows/android-apk.yml):
//   server (default) — the server's web app plus the local mirror (dist-cap); the app people install.
//   local            — the browser app: the database runs on the device (dist-browser, `npm run build:browser`).
//                      A different appId, so it installs next to the real app and never shares its data.
// android/app/build.gradle reads the appId and name back from the capacitor.config.json that `cap sync` writes,
// so the edition is chosen in one place.
const local = process.env.ONDEN_SHELL_EDITION === "local";

const config: CapacitorConfig = {
  ...(local
    ? { appId: "com.onden.local", appName: "Onden 本機", webDir: "dist-browser" }
    : { appId: "com.onden.app", appName: "Onden", webDir: "dist-cap" }),
  server: {
    androidScheme: "http",
  },
};

export default config;
