// Apart from lib/moodStreak.ts (which re-exports it): writing a day note needs only the key, at boot.

/** The node_attribute key a day note's mood is stored under. One stable key so
 *  collections / the inspector can filter and group by it. */
export const MOOD_ATTR_KEY = "mood";
