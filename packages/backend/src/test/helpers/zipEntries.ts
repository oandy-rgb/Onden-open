import { inflateRawSync } from "node:zlib";

/** The entries of a zip archive (central directory → local data). Test
 *  helper for archives under 4 GB without zip64 records. */
export function zipEntries(zip: Buffer): Map<string, Buffer> {
  const end = zip.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = zip.readUInt16LE(end + 10);
  let at = zip.readUInt32LE(end + 16);
  const files = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    const method = zip.readUInt16LE(at + 10), size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28), extraLength = zip.readUInt16LE(at + 30), commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.subarray(at + 46, at + 46 + nameLength).toString("utf8");
    const dataAt = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const data = zip.subarray(dataAt, dataAt + size);
    files.set(name, method === 8 ? inflateRawSync(data) : Buffer.from(data));
    at += 46 + nameLength + extraLength + commentLength;
  }
  return files;
}

/** `files` as a backup written before its manifest listed a hash of every entry: a test that changes entries to reach a
 *  later rule (an older layout, a bad history line) needs one, or the changed entry is refused as damaged first. */
export function withoutHashes(files: Map<string, Buffer>): Map<string, Buffer> {
  const manifest = files.get(".onden/manifest.json");
  if (!manifest) return files;
  const { sha256: _hashes, ...rest } = JSON.parse(manifest.toString("utf8")) as Record<string, unknown>;
  return new Map(files).set(".onden/manifest.json", Buffer.from(JSON.stringify(rest)));
}
