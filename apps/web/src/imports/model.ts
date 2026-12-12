import type { Workout } from "@zepplens/contracts";
export type ImportedWorkout = Workout & { source: "Zepp export" | "TCX" | "GPX" | "Apple Health" };
export type Summary = Pick<
  ImportedWorkout,
  "source" | "sport" | "durationSeconds" | "distanceMeters" | "caloriesKcal"
> & {
  instant: number;
  end?: number;
};

export const maxWorkouts = 50_000;

export class ImportError extends Error {}
