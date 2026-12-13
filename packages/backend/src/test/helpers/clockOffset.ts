// A child process's clock moved by ONDEN_TEST_CLOCK_OFFSET_MS milliseconds (a machine whose clock is wrong), for the multi-process tests of the owner's own devices
// (peerExchangeTwoProcess). Loaded before the backend with `--import`; it moves Date.now() and `new Date()` with no argument, which is what the backend reads its
// clock from (spine/stamps.ts: the application's Date.now(); the exchange's `wall`, services/peerExchange.ts). The database's own clock is not moved: a write
// whose stamp the trigger path makes reads clock_timestamp(), which no step of these tests takes. Never loaded by the product.
//   fork(entry, [], { env: { ...env, ONDEN_TEST_CLOCK_OFFSET_MS: String(20 * 60_000) }, execArgv: ["--import", tsx, "--import", clockOffsetPath] })
const offset = Number(process.env.ONDEN_TEST_CLOCK_OFFSET_MS ?? 0);
if (Number.isFinite(offset) && offset !== 0) {
  const RealDate = Date;
  const realNow = RealDate.now.bind(RealDate);
  class MovedDate extends RealDate {
    constructor(...args: ConstructorParameters<typeof Date> | []) {
      if (args.length === 0) super(realNow() + offset);
      else super(...(args as ConstructorParameters<typeof Date>));
    }
    static override now(): number { return realNow() + offset; }
  }
  globalThis.Date = MovedDate as DateConstructor;
}
export {};
