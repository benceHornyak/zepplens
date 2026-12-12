import { restoreDatabaseSnapshot } from "../snapshots";

// Swaps a snapshot in and then waits to be killed, leaving the files as a crashed restore would.
const [snapshotPath, targetPath, backupDirectory] = Bun.argv.slice(2);
if (!snapshotPath || !targetPath || !backupDirectory) {
  throw new Error("Snapshot, target and backup directory arguments are required");
}
await restoreDatabaseSnapshot(snapshotPath, targetPath, backupDirectory, {
  afterSwap: async () => {
    console.log("swapped");
    await new Promise(() => setInterval(() => undefined, 60_000));
  },
});
