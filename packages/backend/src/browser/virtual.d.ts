// Provided by the bundler (scripts/build-browser.mjs): the SQL of db/migrations, embedded.
declare module "virtual:migrations" {
  const files: Array<[version: string, sql: string]>;
  export default files;
}

// Set by the bundler (scripts/build-browser.mjs) from the build's environment; absent when the worker's files run anywhere else (browser/env.ts reads them
// with typeof).
declare const __ONDEN_PEER_TRANSPORT__: string | undefined;
declare const __ONDEN_PEER_TRANSPORT_UNFINISHED_TEST__: string | undefined;
