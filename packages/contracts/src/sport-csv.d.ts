declare const source: string;
export default source;
export function readWorkouts(text: string): Array<{
  sport: string;
  date: string;
  instant: number;
  seconds: number;
  calories: number | null;
  meters: number | null;
}>;
