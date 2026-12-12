import { openStandardInput, waitForAbortOrInputEnd } from "../standard-input";

const cancellation = new AbortController();
process.once("SIGTERM", () => cancellation.abort());
using input = openStandardInput();
input.stream.on("data", (chunk: Buffer) => process.stdout.write(`data:${chunk.toString("utf8")}`));
console.log("ready");
await waitForAbortOrInputEnd(cancellation.signal, input.ended);
console.log(cancellation.signal.aborted ? "aborted" : "ended");
