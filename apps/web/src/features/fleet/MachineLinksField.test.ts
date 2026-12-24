import { Effect, Exit, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { MachineLinksField } from "./MachineLinksField.ts";
import { controlledHub, machine, unconfirmedHub } from "./testFleet.ts";

import type { RpcMessage } from "effect/rpc";

const name = HtmlLocator.role("textbox", { name: "Name" });
const address = HtmlLocator.role("textbox", { name: "Address" });
const form = Locator.tag("form");
const button = (label: string) => HtmlLocator.role("button", { name: label });

const router = { name: "Router", address: "http://192.0.2.1" };
const runbook = { name: "Runbook", address: "https://wiki.example.test/pump" };
const monitoring = { name: "Monitoring", address: "https://monitor.example.test" };
const props = { machineId: machine.id, links: [router, runbook] };

test(
  "a link is added after the others, edited in its place and removed",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      const saved = Effect.gen(function* () {
        const { id: requestId, payload } = yield* Queue.take(sent);
        yield* write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.void });
        yield* TestHost.settle;

        return payload;
      });

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineLinksField, props);

        yield* play.type(name, " Monitoring ");
        yield* play.type(address, " https://monitor.example.test ");
        yield* play.submit(form);
        assert.deepEqual(yield* saved, {
          machineId: machine.id,
          links: [router, runbook, monitoring],
        });

        yield* play.click(button("Edit Router"));
        yield* play.type(address, "http://192.0.2.254");
        yield* play.submit(form);
        const moved = { ...router, address: "http://192.0.2.254" };
        assert.deepEqual(yield* saved, {
          machineId: machine.id,
          links: [moved, runbook, monitoring],
        });

        yield* play.click(button("Remove Runbook"));
        assert.deepEqual(yield* saved, { machineId: machine.id, links: [moved, monitoring] });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a report of an earlier save that arrives late doesn't undo a later one",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;

      const acknowledge = (requestId: RpcMessage.RequestId) =>
        write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.void }).pipe(
          Effect.andThen(TestHost.settle),
        );

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineLinksField, props);
        yield* play.type(name, monitoring.name);
        yield* play.type(address, monitoring.address);
        yield* play.submit(form);
        yield* acknowledge((yield* Queue.take(sent)).id);

        yield* play.click(button("Remove Router"));
        const removal = yield* Queue.take(sent);
        play.root.setProps({ ...props, links: [router, runbook, monitoring] });
        yield* TestHost.settle;
        yield* acknowledge(removal.id);

        yield* play.click(button("Remove Runbook"));
        assert.deepEqual((yield* Queue.take(sent)).payload, {
          machineId: machine.id,
          links: [monitoring],
        });
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an address that isn't a web page, or a name in use, is explained and not sent",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent } = yield* controlledHub;

      yield* Effect.gen(function* () {
        const play = yield* HtmlPlay.make(MachineLinksField, props);
        yield* play.type(name, "Monitoring");
        yield* play.type(address, "javascript:alert(1)");
        yield* play.submit(form);
        yield* play.expect(address).toHaveAttribute("aria-invalid", "true");

        yield* play.type(address, "https://monitor.example.test");
        yield* play.type(name, "Router");
        yield* play.submit(form);
        yield* play.expect(name).toHaveAttribute("aria-invalid", "true");
        assert.equal(yield* Queue.size(sent), 0);
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link that fails to save stays in the form",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(MachineLinksField, props);
      yield* play.type(name, "Monitoring");
      yield* play.type(address, "https://monitor.example.test");
      yield* play.submit(form);

      assert.deepEqual(
        play.root.emitted.map((event) => event._tag),
        ["Saving", "Failed"],
      );
      assert.equal(play.root.get(name).props?.value, "Monitoring");
      assert.equal(play.root.query(button("Edit Monitoring")), undefined);
    }).pipe(Effect.provide(unconfirmedHub())),
  ),
);
