import type { SessionState } from "#/rpc/session.ts";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export function projectOwner(current: SessionState) {
  return import.meta.env.VITE_FLEETFROG_PROJECTS === "1" &&
    current._tag === "Known" &&
    current.session._tag === "SignedIn"
    ? current.session.user.id
    : null;
}

let openChannel: BroadcastChannel | undefined;

export function sessionChannel() {
  if (import.meta.env.VITE_FLEETFROG_PROJECTS !== "1" || !("BroadcastChannel" in window)) {
    return undefined;
  }

  openChannel ??= new BroadcastChannel("fleetfrog.session");

  return openChannel;
}

export function announceSession(owner: UserId | null) {
  sessionChannel()?.postMessage(owner);
}
