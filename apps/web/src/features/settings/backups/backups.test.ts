import { DateTime, Effect, Exit, Layer, Queue, Redacted, Stream } from "effect";
import { Router } from "effect/ui";
import { HtmlLocator, HtmlPlay, HtmlScene } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { routing } from "#/app/routes.ts";
import { Hub, HubRequestFailed, LiveFleet } from "#/rpc/Hub.ts";
import { testDashboard } from "#/rpc/testDashboard.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { BackupEncryption } from "./BackupEncryption.ts";
import { BackupsPage } from "./BackupsPage.ts";
import { BucketForm, ClearSecret, SaveBucket, SaveSchedule } from "./BucketForm.ts";
import { RecentBackups, RequestBackup } from "./RecentBackups.ts";

const saved = {
  endpoint: "https://s3.example.test",
  region: "us-east-1",
  bucket: "orchard",
  folder: null,
  accessKeyId: "gardener",
  every: "day",
  hour: 4,
  timeZone: "Australia/Brisbane",
  keep: 7,
  keepDaily: 0,
  keepWeekly: 0,
  keepMonthly: 0,
  keepYearly: 0,
} as const;

const typed = {
  endpoint: "https://s3.example.test/",
  region: "us-east-1",
  bucket: "orchard",
  folder: " ",
  accessKeyId: "gardener",
  secretAccessKey: "",
  every: "day",
  hour: "4",
  keep: "30",
  keepDaily: "0",
  keepWeekly: "0",
  keepMonthly: "0",
  keepYearly: "0",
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
    .fire(form, "submit", {
      fields: { every: "Sunday", hour: "22", keep: "30", keepMonthly: "12" },
      entries: [],
    })
    .expectExact(
      SaveSchedule.make({
        policy: {
          every: "Sunday",
          hour: 22,
          timeZone: saved.timeZone,
          keep: 30,
          keepDaily: 0,
          keepWeekly: 0,
          keepMonthly: 12,
          keepYearly: 0,
        },
      }),
    );
});

test("the schedule says what it keeps as its numbers change, before it's saved", () => {
  const scene = HtmlScene.start(BucketForm, {
    saved,
    part: "Schedule",
  });

  const says = (text: string) => scene.query(Locator.text(text)) !== undefined;

  assert(says("Keeps about 7 backups in each destination."));

  scene.type(HtmlLocator.label("Yearly"), "3");

  assert(says("Keeps about 9 backups in each destination."));

  scene.type(HtmlLocator.label("Yearly"), "0");
  scene.type(HtmlLocator.label("Latest"), "1");
  assert(says("Keeps only the latest backup in each destination."));
});

const refusal = "There's no bucket named orchard at s3.example.test.";

test(
  "setting up a bucket names each field to correct, then shows why the hub refused it",
  testEffect(() =>
    Effect.gen(function* () {
      const play = yield* HtmlPlay.make(BucketForm, { saved: null, part: "Bucket" });
      const shows = (text: string) => play.root.query(Locator.text(text)) !== undefined;

      yield* play.fire(
        form,
        "submit",
        submitted({ endpoint: "https://s3.example.test/orchard", keep: "0", keepDaily: "" }),
      );
      assert(shows("Enter the secret access key."));

      assert(!shows("Enter 0 to 50."));
      assert(
        shows(
          "Enter an address such as https://s3.example.com, with nothing after the host or port.",
        ),
      );
      assert(!shows("Enter the bucket's name."));

      yield* play.fire(form, "submit", {
        fields: {
          endpoint: typed.endpoint,
          region: typed.region,
          bucket: typed.bucket,
          accessKeyId: typed.accessKeyId,
          secretAccessKey: "seed",
        },
        entries: [],
      });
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

test("a folder-only installation saves a schedule without a bucket or its credentials", () => {
  const policy = {
    every: "day",
    hour: 4,
    timeZone: saved.timeZone,
    keep: 7,
    keepDaily: 0,
    keepWeekly: 0,
    keepMonthly: 0,
    keepYearly: 0,
  } as const;

  const scene = HtmlScene.start(BucketForm, { saved: null, part: "Schedule", policy });
  assert(!scene.query(HtmlLocator.label("Bucket")));
  scene
    .fire(form, "submit", { fields: { hour: "8" }, entries: [] })
    .expectExact(SaveSchedule.make({ policy: { ...policy, hour: 8 } }));
});

test("a failed backup shows its reason beside the last good one, and another can't start during a run", () => {
  const at = DateTime.makeUnsafe("2026-12-20T18:00:00Z");

  const status = {
    settings: saved,
    encrypted: false,
    running: null,
    checked: null,
    finished: { at, bytes: 1_200_000_000 },
    failed: { at, reason: "There's no space left for the backup in orchard." },
    next: at,
  };

  const scene = HtmlScene.start(RecentBackups, { status });
  assert(scene.query(Locator.text("There's no space left for the backup in orchard.")));
  assert(scene.query(Locator.text(" · 1.2 GB")));
  scene.click(button("Try again")).expectExact(RequestBackup);

  const running = HtmlScene.start(RecentBackups, {
    status: {
      ...status,
      failed: null,
      running: { startedAt: at, sent: 300_000_000, checking: false },
    },
  });

  assert(running.query(Locator.text("300 MB saved to the bucket")));

  const checked = HtmlScene.start(RecentBackups, {
    status: { ...status, checked: { at } },
  });

  assert(checked.query(Locator.text("Checked ")));

  running.click(button("Back up now")).expectNone();
});

test(
  "changing the bucket happens in a dialog that keeps the schedule, and closes once it's saved",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;
      const at = DateTime.makeUnsafe("2026-12-20T18:00:00Z");

      const play = yield* HtmlPlay.make(RecentBackups, {
        status: {
          settings: saved,
          encrypted: false,
          running: null,
          checked: null,
          finished: null,
          failed: null,
          next: at,
        },
      }).pipe(Effect.provide([Router.memory(routing), Layer.mock(Hub, hub)]));

      const dialog = HtmlLocator.role("dialog", { name: "Manage bucket" });
      assert(!play.root.query(form));
      yield* play.click(button("Manage"));
      yield* play.type(HtmlLocator.label("Bucket"), "meadow");
      yield* play.submit(form);

      const { id: requestId, payload } = yield* Queue.take(requests);
      assert.deepEqual<unknown>(payload, {
        preserveSchedule: true,
        settings: { ...saved, bucket: "meadow", secretAccessKey: null },
      });

      yield* play.expect(dialog).toExist();
      yield* play.expect(button("Close")).toBeAbsent();
      yield* write({ _tag: "Exit", clientId: 0, requestId, exit: Exit.void });
      yield* play.expect(dialog).toBeAbsent();
      yield* play.expect(button("Manage")).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "adding either destination shows and submits the last schedule and limits",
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

      const status = {
        settings: null,
        savedPolicy: {
          every: "day" as const,
          hour: 9,
          timeZone: "Australia/Brisbane",
          keep: 30,
          keepDaily: 0,
          keepWeekly: 0,
          keepMonthly: 0,
          keepYearly: 0,
        },
        encrypted: false,
        running: null,
        checked: null,
        finished: null,
        failed: null,
        next: null,
      };

      const { id: watching } = yield* Queue.take(requests);
      yield* write({ _tag: "Chunk", clientId: 0, requestId: watching, values: [status] });

      yield* play.click(button("Add folder"));
      const inspection = yield* Queue.take(requests);

      const drive = {
        volume: "98f4f224-b378-47d6-83b0-657bc7be9b36",
        type: "nfs",
        identity: "drive",
      };

      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: inspection.id,
        exit: Exit.succeed(drive),
      });
      yield* play.expect(Locator.text("Every day at 09:00 (Australia/Brisbane)")).toExist();
      yield* play.expect(Locator.text("Keep 30 latest")).toExist();
      yield* play.click(button("Save and back up now"));
      const folder = yield* Queue.take(requests);
      assert.deepEqual<unknown>(folder.payload, { drive, policy: status.savedPolicy });
      yield* write({ _tag: "Exit", clientId: 0, requestId: folder.id, exit: Exit.void });
      yield* play.click(button("Add bucket"));
      yield* play.expect(Locator.text("Every day at 09:00 (Australia/Brisbane)")).toExist();
      yield* play.expect(Locator.text("Keep 30 latest")).toExist();
      yield* play.focus(HtmlLocator.label("Secret access key"));
      yield* play.fire(form, "submit", {
        fields: {
          endpoint: typed.endpoint,
          region: typed.region,
          bucket: typed.bucket,
          accessKeyId: typed.accessKeyId,
          secretAccessKey: "seed",
        },
        entries: [],
      });
      const { id: saving, payload } = yield* Queue.take(requests);
      assert.match(payload, { settings: status.savedPolicy });

      yield* write({
        _tag: "Chunk",
        clientId: 0,
        requestId: watching,
        values: [{ ...status, settings: saved }],
      });
      yield* write({ _tag: "Exit", clientId: 0, requestId: saving, exit: Exit.void });

      yield* play.expect(HtmlLocator.label("Secret access key")).toBeAbsent();
      assert(play.root.query(button("Save schedule")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "encryption starts only once the admin says the key is saved elsewhere",
  testEffect(() =>
    Effect.gen(function* () {
      const { requests, hub, write } = yield* testDashboard;

      const play = yield* HtmlPlay.make(BackupEncryption, { encrypted: false }).pipe(
        Effect.provide([Router.memory(routing), Layer.mock(Hub, hub)]),
      );

      yield* play.click(button("Encrypt backups"));
      const shown = yield* Queue.take(requests);
      assert.equal(shown.tag, "ShowBackupKey");
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: shown.id,
        exit: Exit.succeed({ secret: "AGE-SECRET-KEY-PQ-1ORCHARD", recipient: "age1pq1orchard" }),
      });

      const dialog = HtmlLocator.role("dialog", { name: "Encrypt backups" });
      yield* play.expect(Locator.text("AGE-SECRET-KEY-PQ-1ORCHARD")).toExist();
      const encrypt = Locator.inside(dialog, button("Encrypt backups"));
      const keptElsewhere = HtmlLocator.label("I've saved this key somewhere other than this hub");

      yield* play.click(encrypt);
      yield* play.expect(Locator.text("Save the key, then tick this box.")).toExist();
      yield* play.expect(keptElsewhere).toBeFocused();

      yield* play.click(keptElsewhere);
      yield* play.click(encrypt);
      const turnedOn = yield* Queue.take(requests);
      assert.deepEqual<unknown>(
        [turnedOn.tag, turnedOn.payload],
        ["SetBackupEncryption", { recipient: "age1pq1orchard" }],
      );
      yield* write({ _tag: "Exit", clientId: 0, requestId: turnedOn.id, exit: Exit.void });
      yield* play.expect(dialog).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
