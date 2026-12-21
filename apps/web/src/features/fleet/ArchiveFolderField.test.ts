import { Effect, Exit, Queue } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { ArchiveFolderField } from "./ArchiveFolderField.ts";
import { controlledHub, machine } from "./testFleet.ts";

test(
  "only a confirmed archive destination starts creation and editing can continue while it runs",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const props = { machine, id: "archive", receivedAt: machine.pairedAt };
        const play = yield* HtmlPlay.make(ArchiveFolderField, props);
        const field = Locator.attr("id", "archive");
        yield* play.focus(field);
        yield* play.type(field, "~/Archive");
        yield* play.blur(field);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: (yield* Queue.take(sent)).id,
          exit: Exit.fail(new StorageUnavailable()),
        });
        yield* TestHost.settle;
        assert.equal(yield* Queue.size(sent), 0);
        yield* play.focus(field);
        yield* play.blur(field);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: (yield* Queue.take(sent)).id,
          exit: Exit.void,
        });
        yield* TestHost.settle;
        play.root.setProps({
          ...props,
          machine: { ...machine, archiveFolder: "~/Archive", archiveFolderStatus: "Missing" },
        });
        yield* TestHost.settle;
        assert.equal(yield* Queue.size(sent), 1);
        const requestId = (yield* Queue.take(sent)).id;
        const progress = play.root.query(Locator.text("Creating the folder"));
        const disabled = play.root.query(field)?.props?.disabled;
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId,
          exit: Exit.succeed({ _tag: "Created" as const }),
        });
        yield* TestHost.settle;
        assert(progress);
        assert(!disabled);
        assert(play.root.query(Locator.text("Created")));

        for (const archiveFolderStatus of ["Folder", "Missing"] as const) {
          play.root.setProps({
            ...props,
            machine: { ...machine, archiveFolder: "~/Archive", archiveFolderStatus },
          });
          yield* TestHost.settle;
        }

        assert(play.root.query(Locator.text("Create it")));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a late archive creation cannot hide a failed retry",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, sent, write } = yield* controlledHub;
      yield* Effect.gen(function* () {
        const props = (archiveFolderStatus: "Folder" | "Missing") => ({
          machine: { ...machine, archiveFolder: "~/Archive", archiveFolderStatus },
          id: "archive",
          receivedAt: machine.pairedAt,
        });

        const play = yield* HtmlPlay.make(ArchiveFolderField, props("Missing"));
        const button = HtmlLocator.role("button", { name: "Create it" });
        yield* play.click(button);
        const first = yield* Queue.take(sent);
        play.root.setProps(props("Folder"));
        yield* TestHost.settle;
        play.root.setProps(props("Missing"));
        yield* TestHost.settle;
        yield* play.click(button);
        const retry = yield* Queue.take(sent);
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: retry.id,
          exit: Exit.succeed({ _tag: "Failed" as const, message: "Read only" }),
        });
        yield* TestHost.settle;
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: first.id,
          exit: Exit.succeed({ _tag: "Created" as const }),
        });
        yield* TestHost.settle;
        assert(play.root.query(Locator.text("Read only")));
        assert(play.root.query(button));
      }).pipe(Effect.provide(hub));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
