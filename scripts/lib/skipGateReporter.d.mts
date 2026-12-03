export const NO_DATABASE_FLAG: string;
export class SkipGateReporter {
  constructor(options: {
    strict?: "all" | "gated";
    isGated: (file: string, text: string) => boolean;
    expected?: { pglite?: Record<string, number>; postgres?: Record<string, number> };
  });
  /** what the last run skipped that no list names (worked out in a red run too) */
  problems: string[];
  onInit(ctx: unknown): void;
  onTestRunEnd(testModules: ReadonlyArray<any>, unhandledErrors: ReadonlyArray<unknown>, reason: string): void;
}
