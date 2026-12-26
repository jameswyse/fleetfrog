import { Schema } from "effect";
import { Html } from "effect/ui/html";
import { HtmlLocator, HtmlScene } from "effect/ui/html/testing";
import { assert, test } from "ubqtest";

import { SessionId } from "@fleetfrog/protocol/domain/history";

import { checkout, featureCheckout, machine } from "../actions/testActionTargets.ts";
import { sessionByFolder, sessionCell } from "./GridSessions.ts";

test("Sessions marks an unavailable folder even when the latest session belongs to another checkout", () => {
  const latest = {
    session: SessionId.make("45c6a138-eee9-4322-a4bd-b2ca28531175"),
    machine: machine.id,
    folder: checkout.path,
    activeAt: checkout.scannedAt,
    tool: "codex",
    title: "Repair the valve",
  } as const;

  for (const [sessions, expected] of [
    [null, /Loading/],
    [{ _tag: "Failed", message: "Try again", retrying: true }, /Sessions unavailable/],
    [{ _tag: "Ready", value: [] }, /No session/],
    [{ _tag: "Ready", value: [latest] }, /Repair the valve/],
  ] as const) {
    const Cell = Html.component({ name: "Cell", model: Schema.Null, message: Schema.Never }).make({
      init: () => null,
      update: () => null,
      view: (h) =>
        h.button(
          sessionCell(h, sessionByFolder(sessions), [
            { machineId: machine.id, checkout },
            { machineId: machine.id, checkout: { ...featureCheckout, unavailable: true } },
          ]),
        ),
    });

    const scene = HtmlScene.start(Cell, {});
    assert(
      scene.query(HtmlLocator.role("button", { name: /Unavailable · Last read.*shop-feature/i })),
    );

    assert(scene.query(HtmlLocator.role("button", { name: expected })));
  }
});
