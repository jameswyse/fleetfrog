import type { ListedSession } from "@fleetfrog/protocol/domain/history";

export function sessionRefreshInterval(sessions: readonly ListedSession[]) {
  const awaitsTitle = sessions.some(({ title, prompts }) => title === null && prompts > 0);

  return sessions.length === 0 || awaitsTitle ? "5 seconds" : "30 seconds";
}
