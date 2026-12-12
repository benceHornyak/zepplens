import type {
  CoverageOrderContract,
  HealthStatusContract,
  MetricObservationContract,
  MetricSeriesQueryContract,
  Workout,
  WorkoutPage,
  WorkoutQuery,
} from "@zepplens/contracts";

export interface HealthReadModel {
  workoutBounds?(): HealthStatusContract["workoutBounds"];
  workouts(input: WorkoutQuery): WorkoutPage;
  workout(id: string): Workout | null;
  metricSeries(input: MetricSeriesQueryContract): MetricObservationContract[];
  status(): HealthStatusContract;
}

export interface HealthCoverageReadModel {
  coverage(input: CoverageQuery): CoverageEvidence[];
}

export interface CoverageQuery {
  endAt: string;
  limit: number;
  metricKey?: string;
  /** Oldest-first (`asc`, default) or latest-ending first (`desc`). */
  order?: CoverageOrderContract;
  startAt: string;
}

export interface CoverageEvidence {
  endAt: string;
  metricKey: string;
  sourceScope: string;
  startAt: string;
  state: "not_fetched" | "fetched_empty" | "fetched_present" | "failed";
}

export type HealthStatus = HealthStatusContract;
export type MetricSeriesQuery = MetricSeriesQueryContract;
