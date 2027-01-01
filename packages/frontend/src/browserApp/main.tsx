import "./temporaryEntry"; // first: a temporary session replaces the page's storage before anything else loads
import { createRoot } from "react-dom/client";
import BrowserAppShell from "./BrowserAppShell";
import { elementById } from "../lib/documentAccess";
import { enterOwnCopy } from "../lib/deviceMode";
import "../styles/global.css";
import "../styles/input-font.css";

// Entry of the browser app (browser.html, vite.browser.config.ts). It mounts the same AppRoot as the web build
// and the Capacitor app, after the worker is up and /api is bridged to it (BrowserAppShell). Nothing is mounted where this
// program may not run (lib/deviceMode.ts).
void enterOwnCopy().then((here) => { if (here) createRoot(elementById("root")!).render(<BrowserAppShell />); });
