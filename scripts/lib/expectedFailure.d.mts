export function expectFailureBecause(reason: RegExp, fn: () => unknown): Promise<void>;
export function itFailsBecause(reason: RegExp): (name: string, ...args: any[]) => void;
