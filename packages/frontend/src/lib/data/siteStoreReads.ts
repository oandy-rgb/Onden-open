// Reads of the site's own settings (home page design, RSS and website settings). Kept out of lib/appStore.ts so the
// boot bundle does not carry them: only the lazy website, RSS and slides modules import this file.
import type { Bootstrap } from "../api";
import { getAppState, useAppSelector } from "../appStore";

export const useSiteConfig = (): Bootstrap["site_config"] => useAppSelector((s) => s.data.site_config);
/** One text setting of the site config ("" when missing or not text). */
export const useSiteConfigText = (key: string): string => useAppSelector((s) => {
  const value = (s.data.site_config as Record<string, unknown> | undefined)?.[key];
  return typeof value === "string" ? value : "";
});
export const getStoredSiteConfig = (): Bootstrap["site_config"] => getAppState().data.site_config;
export const getSiteChrome = (): Bootstrap["chrome"] => getAppState().data.chrome;
export const useSiteChrome = (): Bootstrap["chrome"] => useAppSelector((s) => s.data.chrome);
