// Deleting files from an OPFS directory when the person is told they are gone ("start over", 「改回連著伺服器」, perhaps on a shared computer):
// a removal can fail, so every name is tried and then looked for again.
//
//   await removeFromOpfs(directory, ["slot-a", "changes-a"])   // resolves only when none of them is there any more

export type RemovableDirectory = {
  getFileHandle(name: string): Promise<unknown>;
  removeEntry(name: string): Promise<void>;
};

/** Rejects when a file is still there, or the directory cannot say that it is not. A name that was never there is fine. */
export async function removeFromOpfs(directory: RemovableDirectory, names: readonly string[]): Promise<void> {
  for (const name of names) await directory.removeEntry(name).catch(() => {}); // what stays is found below
  let stayed = 0;
  for (const name of names) {
    const gone = await directory.getFileHandle(name).then(() => false, (error: unknown) => (error as { name?: string } | null)?.name === "NotFoundError");
    if (!gone) stayed++;
  }
  if (stayed) throw new Error(`${stayed} saved file(s) could not be deleted`);
}
