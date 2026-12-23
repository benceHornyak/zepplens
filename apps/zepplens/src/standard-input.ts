import { Readable } from "node:stream";

// Bun's own stdin readers never report end-of-file when stdin is a named FIFO, so a worker
// thread reads the descriptor with blocking reads, which see EOF for every kind of input.
const readerSource = `
const { readSync } = require("node:fs");
const buffer = new Uint8Array(65536);
const pause = new Int32Array(new SharedArrayBuffer(4));
for (;;) {
  let count;
  try {
    count = readSync(0, buffer, 0, buffer.length, null);
  } catch (error) {
    if (error && error.code === "EAGAIN") {
      Atomics.wait(pause, 0, 0, 20);
      continue;
    }
    if (error && error.code === "EOF") count = 0;
    else {
      postMessage({ error: String(error && error.message ? error.message : error) });
      break;
    }
  }
  if (count === 0) {
    postMessage({ end: true });
    break;
  }
  postMessage({ chunk: buffer.slice(0, count) });
}
`;

type ReaderMessage = { chunk: Uint8Array } | { end: true } | { error: string };

export interface StandardInput extends Disposable {
  /** Settles once the input reaches end-of-file or fails. */
  readonly ended: Promise<void>;
  readonly stream: Readable;
}

/**
 * Streams fd 0 from a reader thread. Nothing can interrupt a read already blocked in that thread:
 * disposing stops delivery and asks the thread to stop, but it stays parked in the read until
 * input arrives or the process exits. The worker stays ref'd while active because an unref'd
 * worker makes Bun 1.4.3's event loop busy-poll when nothing else keeps it alive; it is unref'd
 * on end, error, and dispose so it never keeps the process alive afterward.
 */
export function openStandardInput(): StandardInput {
  const ended = Promise.withResolvers<void>();
  const stream = new Readable({ read() {} });
  stream.once("end", () => ended.resolve());
  stream.once("close", () => ended.resolve());
  stream.once("error", () => ended.resolve());
  const url = URL.createObjectURL(new Blob([readerSource], { type: "text/javascript" }));
  const worker = new Worker(url);
  let stopped = false;
  const stopWorker = () => {
    if (stopped) return;
    stopped = true;
    worker.unref();
    worker.terminate();
  };
  worker.onmessage = (event: MessageEvent<ReaderMessage>) => {
    URL.revokeObjectURL(url);
    const message = event.data;
    if ("chunk" in message) {
      stream.push(Buffer.from(message.chunk));
      return;
    }
    stopWorker();
    if ("end" in message) stream.push(null);
    else stream.destroy(new Error(message.error));
  };
  worker.onerror = () => {
    URL.revokeObjectURL(url);
    stopWorker();
    stream.destroy(new Error("Standard input could not be read"));
  };
  return {
    ended: ended.promise,
    stream,
    [Symbol.dispose]() {
      stopWorker();
      stream.destroy();
    },
  };
}

export async function waitForAbortOrInputEnd(
  signal: AbortSignal,
  inputEnded: Promise<void>,
): Promise<void> {
  if (signal.aborted) return;
  const aborted = Promise.withResolvers<void>();
  const abort = () => aborted.resolve();
  signal.addEventListener("abort", abort, { once: true });
  try {
    await Promise.race([aborted.promise, inputEnded]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
}
