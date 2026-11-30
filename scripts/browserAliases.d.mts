export interface AliasSource { name: string; userDir: string; via: string[] }
export interface AliasTable { aliases: Record<string, string>; sources: Record<string, AliasSource> }
export function findPackageDir(name: string, userDir: string, via?: string[]): string;
export function browserAliases(where: { root: string; backend: string; shims: string }): AliasTable;
export function checkBrowserAliases(table: AliasTable, where: { shims: string }): string[];
