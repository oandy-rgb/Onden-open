// A PMTiles v3 archive with one empty vector tile, built in memory, for the map page's browser script: enough for the
// pmtiles reader and MapLibre to open it (the header says what area it covers), nothing to draw. `bbox` is
// [west, south, east, north] in degrees. https://github.com/protomaps/PMTiles/blob/main/spec/v3/spec.md
const varint = (n) => { const out = []; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n = Math.floor(n / 128); } out.push(n); return out; };

export function tinyPmtiles(bbox) {
  const [west, south, east, north] = bbox;
  // Tile: one layer named "water" with no features (MVT protobuf).
  const tile = Buffer.from([0x1a, 0x09, 0x0a, 0x05, 0x77, 0x61, 0x74, 0x65, 0x72, 0x78, 0x02]);
  const root = Buffer.from([...varint(1), ...varint(0), ...varint(1), ...varint(tile.length), ...varint(1)]);
  const metadata = Buffer.from("{}");
  const header = Buffer.alloc(127);
  header.write("PMTiles", 0, "latin1");
  header[7] = 3;
  let at = 127;
  const put = (slot, offset, length) => { header.writeBigUInt64LE(BigInt(offset), slot); header.writeBigUInt64LE(BigInt(length), slot + 8); };
  put(8, at, root.length); at += root.length;
  put(24, at, metadata.length); at += metadata.length;
  put(40, at, 0);
  put(56, at, tile.length);
  header.writeBigUInt64LE(1n, 72); header.writeBigUInt64LE(1n, 80); header.writeBigUInt64LE(1n, 88);
  header[96] = 1; header[97] = 1; header[98] = 1; header[99] = 1; header[100] = 0; header[101] = 0;
  const e7 = (deg) => Math.round(deg * 1e7);
  header.writeInt32LE(e7(west), 102); header.writeInt32LE(e7(south), 106); header.writeInt32LE(e7(east), 110); header.writeInt32LE(e7(north), 114);
  header[118] = 0; header.writeInt32LE(e7((west + east) / 2), 119); header.writeInt32LE(e7((south + north) / 2), 123);
  return Buffer.concat([header, root, metadata, tile]);
}
