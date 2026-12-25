import { DateTime, Effect, Exit, Layer, Queue, Redacted, Stream } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { routing } from "#/app/routes.ts";
import { Hub, HubRequestFailed, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { BackupsPage } from "./BackupsPage.ts";
import { BucketForm, ClearSecret, SaveBucket } from "./BucketForm.ts";
import { RecentBackups, RequestBackup } from "./RecentBackups.ts";

const saved = {
  endpoint: "https://s3.example.test",
  region: "us-east-1",
  bucket: "orchard",
  folder: null,
  accessKeyId: "gardener",
  hour: 4,
  timeZone: "Australia/Brisbane",
  keep: 7,
};

const typed = {
  endpoint: "https://s3.example.test/",
  region: "us-east-1",
  bucket: "orchard",
  folder: " ",
  accessKeyId: "gardener",
  secretAccessKey: "",
  hour: "4",
  keep: "30",
};

const form = Locator.attr("novalidate");
const button = (name: string) => HtmlLocator.role("button", { name });

const submitted = (fields: Partial<typeof typed> = {}) => ({
  fields: { ...typed, ...fields },
  entries: [],
});

test("saving keeps the stored secret when it's left blank, and sends a new one when it's typed", () => {
  const settings = { ...saved, endpoint: typed.endpoint, keep: 30 };

  const kept = HtmlScene.start(BucketForm, { saved, part: "Bucket" })
    .expectMount(ClearSecret({ saves: 0 }))
    .fire(form, "submit", submitted())
    .expectExact(SaveBucket.make({ settings: { ...settings, secretAccessKey: null } }))
    .resolve(SaveBucket, { _tag: "Saved" });

  assert(kept.query(Locator.text("Saved")));

  HtmlScene.start(BucketForm, { saved, part: "Bucket" })
    .expectMount(ClearSecret({ saves: 0 }))
    .fire(form, "submit", submitted({ secretAccessKey: "seed" }))
    .expectExact(
      SaveBucket.make({ settings: { ...settings, secretAccessKey: Redacted.make("seed") } }),
    );
});

test("saving the schedule keeps the bucket and its secret", () => {
  const scene = HtmlScene.start(BucketForm, { saved, part: "Schedule" });
  assert(!scene.query(HtmlLocator.label("Bucket")));

  scene
    .fire(form, "submit", { fields: { hour: "22", keep: "30" }, entries: [] })
    .expectExact(
      SaveBucket.make({ settings: { ...saved, hour: 22, keep: 30, secretAccessKey: null } }),
    );
});

const refusal = "There's no bucket named orchard at s3.example.test.";

test(
  "setting up a bucket names each field to correct, then shows why the hub refused it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(BucketForm, { saved: null, part: "All" });
      const shows = (text: string) => play.root.query(Locator.text(text)) !== undefined;

      yield* play.fire(
        form,
        "submit",
        submitted({ endpoint: "https://s3.example.test/orchard", keep: "0" }),
      );
      assert(shows("Enter the secret access key."));
      assert(shows("Enter a whole number from 1 to 365."));
      assert(
        shows(
          "Enter an address such as https://s3.example.com, with nothing after the host or port.",
        ),
      );
      assert(!shows("Enter the bucket's name."));

      yield* play.fire(form, "submit", submitted({ secretAccessKey: "seed" }));
      assert(shows(`Not saved. ${refusal}`));
      assert(!shows("Enter the secret access key."));
    }).pipe(
      Effect.provide([
        TestHost.layer(),
        Router.memory(routing),
        Layer.mock(Hub, {
          write: () => Effect.fail(new HubRequestFailed({ message: refusal })),
        }),
      ]),
    ),
  ),
);

test("a failed backup shows its reason beside the last good one, and another can't start during a run", () => {
  const at = DateTime.makeUnsafe("2026-12-20T18:00:00Z");

  const status = {
    settings: saved,
    running: null,
    finished: { at, bytes: 1_200_000_000 },
    failed: { at, reason: "There's no space left for the backup in orchard." },
    next: at,
  };

  const scene = HtmlScene.start(RecentBackups, { status });
  assert(scene.query(Locator.text("There's no space left for the backup in orchard.")));
  assert(scene.query(Locator.text(" · 1.2 GB")));
  scene.click(button("Back up now")).expectExact(RequestBackup);

  const running = HtmlScene.start(RecentBackups, {
    status: { ...status, failed: null, running: { startedAt: at, sent: 300_000_000 } },
  });

  assert(running.query(Locator.text("300 MB saved to the bucket")));
  running.click(button("Back up now")).expectNone();
});

test(
  "changing the bucket happens in a dialog that keeps the schedule, and closes once it's saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;
      const at = DateTime.makeUnsafe("2026-12-20T18:00:00Z");

      const play = yield* HtmlPlay.make(RecentBackups, {
        status: { settings: saved, running: null, finished: null, failed: null, next: at },
      }).pipe(Effect.provide([Router.memory(routing), Layer.mock(Hub, hub)]));

      const dialog = HtmlLocator.role("dialog", { name: "Change the bucket" });
      assert(!play.root.query(form));
      yield* play.click(button("Change bucket"));
      yield* play.type(HtmlLocator.label("Bucket"), "meadow");
      yield* play.submit(form);

      const { id: requestId, payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(payload, {
        settings: { ...saved, bucket: "meadow", secretAccessKey: null },
      });

      yield* play.expect(dialog).toExist();
      yield* play.expect(button("Close")).toBeAbsent();
      yield* write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.void });
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(button("Change bucket")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "setting up a bucket from one of its fields leaves focus on Save once the fields are gone",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(BackupsPage, {}).pipe(
        Effect.provide([
          Router.memory(routing),
          Layer.mock(Hub, hub),
          LiveFleet.toLayer(() => Stream.never),
        ]),
      );

      const status = { settings: null, running: null, finished: null, failed: null, next: null };
      const { id: watching } = yield* Queue.take(requests);
      yield* write({ _tag: "Chunk", clientId: 0, requestId: watching, values: [status] });

      yield* play.focus(HtmlLocator.label("Secret access key"));
      yield* play.fire(form, "submit", submitted({ secretAccessKey: "seed" }));
      const { id: saving } = yield* Queue.take(requests);

      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: watching,
        values: [{ ...status, settings: saved }],
      });
      yield* play.expect(HtmlLocator.label("Secret access key")).toBeAbsent();
      yield* write({ _tag: "Exit", clientId: 0, requestId: saving, exit: Exit.void });

      yield* play.expect(button("Save")).toBeFocused();
      assert(play.root.query(Locator.text("Saved")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
