import { createContext } from "react";

// A shared menu can take focus without changing which editor receives its commands.
export const PaneCommandsActive = createContext(true);
export const TOGGLE_PANE_VIEW = "onden-toggle-pane-view";
