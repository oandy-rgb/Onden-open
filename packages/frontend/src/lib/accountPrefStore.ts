// The account preferences for everything outside the data layer: `createAccountPref(spec)` is the factory in
// lib/accountPrefCore (read its header for what a spec declares) over the server door the data layer exports.
// The data layer's own prefs use lib/accountPrefCore directly (see there).

import { accountPrefWriter, reads } from "./data";
import { createAccountPrefOver, type AccountPrefIo, type AccountPrefSpec } from "./accountPrefCore";

const serverIo: AccountPrefIo = {
  read: (key) => reads.people.myPref<unknown>(key),
  save: (key, body) => accountPrefWriter.save(key, body),
};

export const createAccountPref = <T>(spec: AccountPrefSpec<T>) => createAccountPrefOver(serverIo, spec);
