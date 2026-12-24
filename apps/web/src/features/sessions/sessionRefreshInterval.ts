import type { ListedSession } from "@fleetfrog/protocol/domain/history";

export function sessionRefreshInterval(sessions: readonly ListedSession[]) {
  return sessions.every(({ title }) => title === null) ? "5 seconds" : "30 seconds";
}
