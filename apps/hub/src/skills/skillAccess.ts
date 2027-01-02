import { Effect } from "effect";

import { CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { requireOwner } from "../client/clientAuthenticationLive.ts";

export const skillsReader = Effect.gen(function* () {
  const caller = yield* CurrentCaller;

  return (yield* caller.projects) === "all" ? caller.owner : yield* new Denied();
});

export const checkSkillsEditor = (caller: CurrentCaller["Service"]) =>
  caller._tag === "Owner" ? caller.write : caller.skillsEdit;

export const skillsPublisher = requireOwner.pipe(Effect.tap(({ write }) => write));
