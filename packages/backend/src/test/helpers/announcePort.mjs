// Loaded into every process a multi-process test starts (peerProcesses.ts QUIET_CHILD): the process says on its own output which port it listens on, or that
// another program holds it. waitForHealth reads that before it believes an answer. A line of output and not an IPC message: the log is kept from the start.
import { Server } from "node:net";

const listen = Server.prototype.listen;
Server.prototype.listen = function (...args) {
  this.once("listening", () => {
    const address = this.address();
    if (address && typeof address === "object") process.stdout.write(`\n[test-server] listening ${address.port}\n`);
  });
  // With a listener the process no longer dies of it by itself: waitForHealth ends it once it has read the line.
  this.once("error", (error) => {
    if (error.code === "EADDRINUSE") process.stdout.write(`\n[test-server] taken ${error.port}\n`);
    else throw error;
  });
  return listen.apply(this, args);
};
