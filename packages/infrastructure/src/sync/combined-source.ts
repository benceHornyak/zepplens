import type { SyncDataSource } from "@zepplens/application";
export function combineSyncSources(...sources: SyncDataSource[]): SyncDataSource {
  return {
    async *fetch(input) {
      for (const source of sources) yield* source.fetch(input);
    },
  };
}
