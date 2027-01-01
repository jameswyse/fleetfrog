import { randomBytes } from "node:crypto";

import { DateTime, Effect, Redacted, Schema } from "effect";
import { assert, test } from "ubqtest";

import { ClientRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { PairingOffer } from "@fleetfrog/protocol/dashboard/rpcs";
import { browserPairingPath } from "@fleetfrog/protocol/pairing/browserPairing";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { tokenChallenge } from "../client/oauth/cliMachine.ts";
import { installationWithMachine } from "../client/testInstallation.ts";
import { demoMachines } from "../demo/demoFleetData.ts";
import { machineInfo } from "../demo/demoWorld.ts";

import type { PairingExchange } from "@fleetfrog/protocol/pairing/browserPairing";

const target = { purpose: null, features: { repositories: true, sessions: true } } as const;

const requestApproval = () => {
  const verifier = randomBytes(32).toString("base64url");

  return { verifier, challenge: tokenChallenge(verifier) };
};

const setup = Effect.gen(function* () {
  const hub = yield* installationWithMachine;
  const [spec] = demoMachines;
  assert(spec);
  const info = machineInfo(spec, yield* DateTime.now, "1.0.0");

  const exchange = (body: unknown) =>
    Effect.promise(() =>
      fetch(hub.url + browserPairingPath, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
    );

  const pair = Effect.fnUntraced(function* (approval: typeof PairingExchange.Type) {
    const response = yield* exchange(approval);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");

    const offer = yield* Schema.decodeUnknownEffect(Schema.toCodecJson(PairingOffer))(
      yield* Effect.promise(() => response.json()),
    );

    return yield* hub.pairing.Pair({ code: offer.code, info, suggestedRoots: [] });
  });

  return { ...hub, as: (cookie: string) => ({ headers: { cookie } }), exchange, pair };
});

test(
  "a machine approved in the browser pairs under the admin who approved it, as a new or existing machine",
  liveEffect(() =>
    Effect.gen(function* () {
      const { as, dashboard, exchange, machineId, pair, readActivity, signIn } = yield* setup;
      const admin = yield* signIn("grace");
      const [first, second] = [requestApproval(), requestApproval()];

      const added = yield* dashboard.ApproveMachine(
        { challenge: first.challenge, target },
        as(admin),
      );

      const credentials = { code: Redacted.value(added.code), verifier: first.verifier };
      assert.equal((yield* exchange({ ...credentials, platform: "mac-app" })).status, 400);
      const machine = yield* pair(credentials);

      assert(machine.machineId !== machineId);
      assert.equal(machine.machineId, added.machineId);

      const reconnected = yield* dashboard.ApproveMachine(
        { challenge: second.challenge, target: machineId },
        as(admin),
      );

      const known = yield* pair({
        code: Redacted.value(reconnected.code),
        verifier: second.verifier,
      });

      assert.equal(known.machineId, machineId);
      assert.equal(reconnected.machineId, machineId);
      const { entries } = yield* readActivity(admin, { filter: { kinds: ["Machines"] } });
      assert.deepEqual(
        entries.map((entry) => entry._tag === "Event" && [entry.event._tag, entry.by?.name]),
        [
          ["MachinePaired", "grace"],
          ["MachinePaired", "grace"],
        ],
      );
    }),
  ),
);

test(
  "the CLI can't claim a Mac app approval, whether adding or reconnecting a Mac",
  liveEffect(() =>
    Effect.gen(function* () {
      const { as, dashboard, exchange, machineId, machines, pair, signIn } = yield* setup;
      const admin = yield* signIn("grace");
      yield* machines.setFeature({ machineId, feature: "sessions", enabled: false });

      for (const existing of [null, machineId]) {
        const { challenge, verifier } = requestApproval();

        const approval = yield* dashboard.ApproveMachine(
          { challenge, target: { platform: "mac-app", machineId: existing } },
          as(admin),
        );

        const credentials = { code: Redacted.value(approval.code), verifier };

        assert.equal((yield* exchange(credentials)).status, 400);
        const machine = yield* pair({ ...credentials, platform: "mac-app" });
        assert.equal(machine.machineId, existing ?? approval.machineId);
        const saved = yield* machines.find(machine.machineId);
        assert.deepEqual(saved.chosenFeatures, { repositories: true, sessions: existing === null });
      }
    }),
  ),
);

test(
  "only a signed-in admin can approve a machine, not another user or an agent's client",
  liveEffect(() =>
    Effect.gen(function* () {
      const { as, dashboard, grant, signIn } = yield* setup;
      const admin = yield* signIn("grace");
      const user = yield* signIn("linus", "user");
      const { challenge } = requestApproval();
      const { env } = yield* grant(admin, "edit");

      const refused = yield* Effect.flip(dashboard.ApproveMachine({ challenge, target }, as(user)));

      assert.equal(refused._tag, "Forbidden");

      for (const headers of [{}, { authorization: `Bearer ${env.FLEETFROG_TOKEN}` }]) {
        const signedOut = yield* Effect.flip(
          dashboard.ApproveMachine({ challenge, target }, { headers }),
        );

        assert.equal(signedOut._tag, "NotSignedIn");
      }

      assert(!ClientRpcs.requests.has("ApproveMachine"));
      yield* dashboard.ApproveMachine({ challenge, target }, as(admin));
    }),
  ),
);

test(
  "the hub refuses exchanges that nobody approved or that aren't valid",
  liveEffect(() =>
    Effect.gen(function* () {
      const { exchange, url } = yield* setup;
      const code = "c".repeat(43);

      for (const body of [
        { code, verifier: "v".repeat(43) },
        { code, verifier: "short" },
        [],
        "",
      ]) {
        assert.equal((yield* exchange(body)).status, 400);
      }

      const support = yield* Effect.promise(() =>
        fetch(url + browserPairingPath).then((response) => response.json()),
      );

      assert.deepEqual(support, { version: 1 });
    }),
  ),
);
