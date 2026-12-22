export const BASELINE_FILE: string;
export function bareItFailsProblems(testModules: ReadonlyArray<any>, baseline: Record<string, number>): string[];
export function unwiredVitestConfigs(configs: Record<string, string>): string[];
export class BareItFailsReporter {
  onInit(ctx: unknown): void;
  onTestRunEnd(testModules: ReadonlyArray<any>): void;
}
