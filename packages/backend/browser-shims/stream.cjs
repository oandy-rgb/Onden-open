// stream: the small part of Node's streams the browser app's backend uses.
//   • A zip (services/zip.ts) is written into a Readable made with `read()`: push() says false once a few chunks wait, and
//     read() is called again as the reader takes them, so the zip is written as fast as it is read. Readable.toWeb hands
//     it to the response (exports, the full backup).
//   • Reading a backup upload (routes/backup.ts → services/backupFile.ts): Readable.fromWeb(request body) → pipeline →
//     a Transform that counts the size → a write stream into vfs.mjs; the zip's entries are read back as Readable.from
//     of an async generator (services/zip.ts). Async iteration, pipe(), on("error"|"finish"|"end"|"close"|"data") and
//     destroy() are what is used.
// Not a general implementation: no objectMode, cork or highWaterMark option.
const { EventEmitter } = require("events");

/** Chunks waiting in a Readable before push() asks its writer to wait for read(). */
const WAITING = 16;

class Readable extends EventEmitter {
  constructor(options) {
    super(); this._chunks = []; this._ended = false; this._error = null; this._waiters = []; this._closed = false;
    this._read = options && options.read ? options.read.bind(this) : null;
  }
  static from(iterable) {
    const r = new Readable();
    (async () => { try { for await (const c of iterable) r.push(c); r.push(null); } catch (e) { r.destroy(e); } })();
    return r;
  }
  /** An async-iterable over a web ReadableStream, with Node's stream methods. */
  static fromWeb(web) {
    const r = new Readable();
    (async () => {
      const reader = web.getReader();
      try { for (;;) { const { value, done } = await reader.read(); if (done) break; r.push(value); } r.push(null); } catch (e) { r.destroy(e); }
    })();
    return r;
  }
  /** A web ReadableStream that reads `readable` as the response takes it; cancelling it destroys `readable`. */
  static toWeb(readable) {
    if (!(readable instanceof Readable)) return readable;
    const chunks = readable[Symbol.asyncIterator]();
    return new ReadableStream({
      async pull(controller) {
        try {
          const { value, done } = await chunks.next();
          if (done) controller.close(); else controller.enqueue(value);
        } catch (error) { controller.error(error); }
      },
      cancel() { readable.destroy(); },
    });
  }
  push(chunk) {
    if (chunk === null) this._ended = true; else this._chunks.push(chunk);
    for (const wake of this._waiters.splice(0)) wake();
    if (chunk !== null) this.emit("data", chunk); else { this.emit("end"); this._close(); }
    return this._chunks.length < WAITING;
  }
  destroy(error) {
    this._error = error ?? null; this._ended = true;
    for (const wake of this._waiters.splice(0)) wake();
    if (error && this.listenerCount("error") > 0) this.emit("error", error);
    this._close();
    return this;
  }
  _close() { if (!this._closed) { this._closed = true; queueMicrotask(() => this.emit("close")); } }
  pipe(dest) {
    (async () => { try { for await (const c of this) dest.write(c); dest.end(); } catch (e) { dest.destroy ? dest.destroy(e) : dest.emit("error", e); } })();
    return dest;
  }
  async *[Symbol.asyncIterator]() {
    for (;;) {
      if (this._chunks.length) {
        const chunk = this._chunks.shift();
        if (this._read && this._chunks.length < WAITING) this._read();
        yield chunk;
        continue;
      }
      if (this._read && !this._ended) this._read();
      if (this._error) throw this._error;
      if (this._ended) return;
      await new Promise((resolve) => this._waiters.push(resolve));
    }
  }
}

/** Writable side + readable side in one: what is written can be iterated (and piped on). */
class PassThrough extends Readable {
  write(chunk) { this.push(chunk); return true; }
  end() { if (!this._ended) this.push(null); this.emit("finish"); }
}

class Transform extends PassThrough {
  constructor(options) { super(); this._transform = options && options.transform; }
  write(chunk, encoding) {
    this._transform.call(this, chunk, encoding || "buffer", (error, out) => {
      if (error) this.destroy(error); else if (out !== undefined && out !== null) this.push(out);
    });
    return true;
  }
}

/** pipeline(source, ...transforms, destination): iterate the source, push through each Transform, write into the destination. */
async function pipeline(source, ...rest) {
  const destination = rest[rest.length - 1];
  const middle = rest.slice(0, -1);
  const finished = new Promise((resolve, reject) => { destination.on("finish", resolve); destination.on("error", reject); });
  finished.catch(() => {});
  let stages = source;
  for (const t of middle) {
    const next = t;
    const feeding = (async () => { try { for await (const c of stages) next.write(c); next.end(); } catch (e) { next.destroy(e); } })();
    feeding.catch(() => {});
    stages = next;
  }
  try {
    for await (const c of stages) destination.write(c);
  } catch (error) {
    if (destination.destroy) destination.destroy();
    throw error;
  }
  destination.end();
  await finished;
}

module.exports = { Readable, Transform, PassThrough, pipeline };
