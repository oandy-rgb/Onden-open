export const RESULTS_ENV: string;
export class TestResultsReporter {
  constructor(outputFile: string, skipGate?: { problems?: string[] });
  onTestRunEnd(testModules: ReadonlyArray<any>, unhandledErrors?: ReadonlyArray<unknown>, reason?: string): Promise<void>;
}
export function testResultsReporters(skipGate?: { problems?: string[] }): TestResultsReporter[];
