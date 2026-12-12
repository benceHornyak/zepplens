import { useQuery } from "@tanstack/react-query";
import { type Workout, workoutSchema } from "@zepplens/contracts";
import type { ImportedWorkout } from "./model";

const storeName = "workouts";
export const importQueryKey = ["local-workout-imports"] as const;
const empty: readonly Workout[] = [];

async function library<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
) {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("zepplens-imports", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName, { keyPath: "id" });
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve(request.result);
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(storeName, mode);
      transaction.onabort = () => reject(transaction.error);
      try {
        const request = operation(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request.result);
      } catch (error) {
        transaction.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

function readRecord(value: ImportedWorkout): ImportedWorkout {
  const { source, ...workout } = value;
  if (!["Zepp export", "TCX", "GPX", "Apple Health"].includes(source))
    throw new Error("Unrecognized import");
  return { ...workoutSchema.parse(workout), source };
}

export function useLibrary(enabled = true) {
  return useQuery({
    queryKey: importQueryKey,
    queryFn: async () => {
      const records = await library("readonly", (store) => store.getAll());
      return records.map(readRecord).sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    },
    retry: false,
    enabled: enabled && typeof window !== "undefined",
    gcTime: 0,
  });
}

export function useImportedWorkouts(enabled: boolean): readonly Workout[] {
  const library = useLibrary(enabled);
  return enabled ? (library.data ?? empty) : empty;
}

export function saveWorkouts(records: readonly ImportedWorkout[]) {
  return library("readwrite", (store) => {
    for (const record of records) store.put(record);
    return store.count();
  });
}

export function removeWorkouts(ids: readonly string[]) {
  return library("readwrite", (store) => {
    for (const id of ids) store.delete(id);
    return store.count();
  });
}
