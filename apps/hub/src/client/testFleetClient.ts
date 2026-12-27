import { Effect } from "effect";
import { assert } from "ubqtest";

import { installationWithMachine } from "./testInstallation.ts";

export const fleetClient = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const owner = yield* hub.signIn("member", "user");
  const grant = yield* hub.grant(owner, "read");

  const access = (revision: number, fleetActions: boolean) =>
    hub.rpc(owner, {
      _tag: "Update",
      id: grant.id,
      revision,
      label: "Workshop",
      historyRead: false,
      projects: "all",
      fleetActions,
    });

  assert.equal((yield* access(1, true)).outcome, "Success");
  const { machineId } = hub;

  const commands = yield* hub.agents.connect({
    machineId,
    capabilities: {
      allowedTiers: ["git"],
      policyReadable: true,
      updatesItself: false,
      reportsLiveUsage: true,
    },
  });

  yield* hub.scan("orchard");

  const review = (area: string, target: string) =>
    grant.client("Actions", { area, target }).pipe(
      Effect.map((page) => {
        assert(page.revision);

        return page.revision;
      }),
    );

  const fetch = (revision: string) =>
    grant.client("Act", { action: "Fetch", input: { target: "all" }, revision });

  return { hub, owner, grant, commands, access, machineId, review, fetch };
});
