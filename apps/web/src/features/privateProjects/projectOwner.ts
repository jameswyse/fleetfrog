import type { SessionState } from "#/rpc/session.ts";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export function projectOwner(current: SessionState) {
  return import.meta.env.VITE_FLEETFROG_PROJECTS === "1" &&
    current._tag === "Known" &&
    current.session._tag === "SignedIn"
    ? current.session.user.id
    : null;
}

export const sessionChannel = "fleetfrog.session";

export function announceSession(owner: UserId | null) {
  if (import.meta.env.VITE_FLEETFROG_PROJECTS !== "1" || !("BroadcastChannel" in window)) {
    return;
  }

  const channel = new BroadcastChannel(sessionChannel);
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- BroadcastChannel only reaches this origin and takes no target origin.
  channel.postMessage(owner);
  channel.close();
}
