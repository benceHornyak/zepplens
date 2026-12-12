import { FileArchiveReaderLock } from "../archive-reader-lock";

const path = Bun.argv[2];
if (!path) throw new Error("Lock path argument is required");
await new FileArchiveReaderLock(path).acquireShared();
console.log("registered");
setInterval(() => undefined, 60_000);
