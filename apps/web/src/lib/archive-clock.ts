import { createContext, useContext, useState } from "react";
import type { DayRange } from "./time";

export const ArchiveClock = createContext<{ refreshedAt: Date; bounds?: DayRange | undefined }>({
  refreshedAt: new Date(0),
});

export function useArchiveNow() {
  const { refreshedAt } = useContext(ArchiveClock);
  const [openedAt] = useState(() => new Date());
  return refreshedAt > openedAt ? refreshedAt : openedAt;
}
