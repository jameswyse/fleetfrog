import { Effect, Stream } from "effect";
import { HtmlPlay } from "effect/ui/html/testing";
import { Locator } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { CodingAgentProgram } from "@fleetfrog/protocol/domain/codingAgent";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { CompareVersions } from "./CompareVersions.ts";
import { fleet, live, machine, unconfirmedHub } from "./testFleet.ts";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const pond = (index: number, t3CodeVersion: string) => ({
  ...machine,
  id: MachineId.make(`aaaaaaaa-0000-4000-8000-${String(index).padStart(12, "0")}`),
  customName: `Pond ${index}`,
  t3CodeVersion,
});

const compare = (machines: Fleet["machines"]) =>
  HtmlPlay.make(CompareVersions, { closesTo: AppRoute.Fleet() }).pipe(
    Effect.provide(unconfirmedHub(Stream.make(live({ ...fleet, machines })))),
  );

test(
  "a machine with a custom symbol can appear under several tools",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* compare([
        {
          ...pond(1, "0.9.1"),
          customIcon: { _tag: "Symbol", name: "anchor" },
          codingAgents: [
            CodingAgentProgram.cases.Installed.make({ tool: "codex", version: "1.0" }),
          ],
        },
      ]);

      assert(play.root.all(Locator.text("Pond 1")).length > 1);
    }),
  ),
);

test(
  "a hundred machines show who is behind, and fold the rest of the names away",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* compare(
        Array.from({ length: 100 }, (_, index) => pond(index, index < 90 ? "0.9.1" : "0.9.0")),
      );

      yield* play.expect(Locator.text("10 behind")).toExist();

      const [folded = ""] = play.root.all(Locator.tag("details")).map(Locator.textOf);

      assert(folded.startsWith("82 more"));
      assert(folded.includes("Pond 80"));
      assert(!folded.includes("Pond 0"));
    }),
  ),
);

test(
  "an agent is said to be on no machine only once every machine has been checked",
  testEffect(() =>
    Effect.gen(function* () {
      const without = {
        ...pond(1, "0.9.1"),
        codingAgents: [CodingAgentProgram.cases.NotInstalled.make({ tool: "pi" })],
      };

      const checked = yield* compare([without]);

      yield* checked.expect(Locator.text("Not installed on any machine")).toExist();

      const waiting = yield* compare([without, { ...pond(2, "0.9.1"), codingAgents: null }]);

      yield* waiting.expect(Locator.text("Not installed on the machines checked so far")).toExist();
      assert.equal(waiting.root.query(Locator.text("Not installed on any machine")), undefined);
    }),
  ),
);
