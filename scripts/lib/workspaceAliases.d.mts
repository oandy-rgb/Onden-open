export const SOURCE_PACKAGES: string[];
export function workspaceSources(): Record<string, string>;
export function workspaceSourceAliases(): { find: RegExp; replacement: string }[];
