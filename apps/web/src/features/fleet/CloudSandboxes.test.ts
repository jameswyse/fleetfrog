import { DateTime, Effect } from "effect";
import { TestClock } from "effect/testing";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { CloudSandboxes } from "./CloudSandboxes.ts";
import { boat, boatReading, compost, exeDev, greenhouse, trellis } from "./testSandboxes.ts";

import type { FleetColumn } from "@fleetfrog/protocol/domain/preferences";
import type {
  CloudSandboxesStatus,
  ConnectedSandboxProvider,
  SandboxReading,
} from "@fleetfrog/protocol/domain/sandbox";

const inactiveFold = HtmlLocator.role("button", { name: /^\d+ inactive/ });
const ciFold = HtmlLocator.role("button", { name: /^\d+ CI runners? awake$/ });

const expired = "This Boat key has expired. Create a new one.";

const openAll = Effect.fnUntraced(function* (
  connected: ReadonlyArray<ConnectedSandboxProvider>,
  at: string = "2026-12-28T12:00:00Z",
  {
    search = "",
    compact = false,
    narrowed = false,
    jobs,
    columns = ["status", "cpu", "memory", "disk", "cost"],
  }: {
    search?: string;
    compact?: boolean;
    narrowed?: boolean;
    jobs?: CloudSandboxesStatus["jobs"];
    columns?: ReadonlyArray<FleetColumn>;
  } = {},
) {
  yield* TestClock.setTime(Date.parse(at));

  const play = yield* HtmlPlay.make(CloudSandboxes, {
    status: { connected, before: null, ...(jobs && { jobs }) },
    search,
    narrowed,
    columns,
    compact,
  });

  yield* TestHost.settle;

  const rows = () => play.root.all(HtmlLocator.role("listitem")).map((row) => Locator.textOf(row));

  const linkTo = (name: string | RegExp) =>
    play.root.get(HtmlLocator.role("link", { name })).attrs?.href;

  return { play, rows, linkTo };
}, Effect.provide(TestHost.layer()));

const open = (
  reading: SandboxReading | null,
  { failure = null, at }: { failure?: string | null; at?: string } = {},
) => openAll([{ ...boat, reading, failure }], at);

const contains = (text: string | undefined, expected: ReadonlyArray<string>) => {
  for (const part of expected) {
    assert.contains(text ?? "", part);
  }
};

test(
  "an awake sandbox shows how long it has been up, when it stops, its readings and its price",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* open(boatReading);

      contains(rows()[0], [
        "greenhouse",
        "Started with Nightly tests",
        "Up 12 min",
        "Stops in 48 min",
        "83%",
        "8 vCPUs",
        "47%",
        "7.5 of 16 GB",
        "19%",
        "21 of 111 GB",
        "$1.50",
        "$0.072 an hour",
      ]);
    }),
  ),
);

test(
  "a creator search shows the person on awake and ended Boat rows and leaves the key in the tooltip",
  testEffect(() =>
    Effect.gen(function* () {
      const createdBy = "Morgan Lee";

      const reading = {
        ...boatReading,
        awake: [{ ...greenhouse, createdBy }],
        ended: [{ ...compost, createdBy }],
      };

      const { play, rows } = yield* openAll([{ ...boat, reading }, exeDev], undefined, {
        search: "mOrGaN",
      });

      assert.equal(rows().length, 2);
      contains(rows()[0], ["greenhouse", "Created by Morgan Lee", "Stops in 48 min"]);
      contains(rows()[1], ["compost", "Created by Morgan Lee"]);
      assert.notContains(rows().join(), "Nightly tests");
      assert(play.root.query(Locator.attr("title", "Started with Nightly tests")));
      assert.deepEqual(
        play.root.all(Locator.attr("data-personal")).map((node) => Locator.textOf(node)),
        [createdBy, createdBy],
      );
    }),
  ),
);

test(
  "a sandbox Boat hasn't measured shows its size, and one that never stops says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* open({
        ...boatReading,
        awake: [
          {
            ...greenhouse,
            usage: null,
            disk: null,
            stops: { _tag: "OnlyWhenAsked" },
            createdBy: "alex@example.com",
            startedWith: null,
          },
        ],
      });

      const [row] = rows();
      contains(row, [
        "Created by alex@example.com",
        "8 vCPUs, 16 GB",
        "not reported",
        "No auto-stop",
      ]);
      assert.notContains(row ?? "", "%");
    }),
  ),
);

test(
  "a sandbox that ended says when, how long it ran in total and how hard it worked",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open({ ...boatReading, awake: [], ended: [compost] });
      const heading = Locator.text("Status", { exact: true });
      assert(play.root.query(heading));
      yield* play.click(inactiveFold);
      assert(play.root.query(heading));
      contains(rows()[0], [
        "compost",
        "Ended 9 minutes ago",
        "Ran 3 hr",
        "91%, highest while it ran",
        "62%, highest while it ran",
        "24%, full when it ended",
        "$0.25",
      ]);
      assert.notContains(rows()[0] ?? "", "an hour");
    }),
  ),
);

test(
  "only a confirmed stop last month rules out a reported cost this month",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open({
        ...boatReading,
        awake: [],
        ended: [
          { ...compost, endedAt: DateTime.makeUnsafe("2026-11-30T23:59:00Z") },
          {
            ...compost,
            id: "stopping",
            name: "stopping",
            estimatedEnd: true,
            endedAt: DateTime.makeUnsafe("2026-11-30T23:59:00Z"),
          },
        ],
      });

      assert.equal(rows().length, 0);
      yield* play.click(inactiveFold);
      contains(rows()[0], ["compost", "Ended"]);
      assert.notContains(rows()[0] ?? "", "this month");
      contains(rows()[1], ["stopping", "$0.25"]);
    }),
  ),
);

test(
  "many ended sandboxes fold under one row while awake sandboxes stay visible",
  testEffect(() =>
    Effect.gen(function* () {
      const awake = Array.from({ length: 12 }, (_, index) => ({
        ...greenhouse,
        id: `awake-${index}`,
      }));

      const ended = Array.from({ length: 100 }, (_, index) => ({
        ...compost,
        id: `ended-${index}`,
        endedAt: DateTime.makeUnsafe("2026-12-28T11:45:00Z"),
      }));

      const { play, rows } = yield* open({ ...boatReading, awake, ended: [compost, ...ended] });
      assert.equal(rows().length, 12);
      assert(play.root.query(Locator.text("101 ended in the last 24 hours")));
      const toggle = HtmlLocator.role("button", { name: /^101 inactive/ });
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "false");
      yield* play.click(toggle);
      assert.equal(rows().length, 113);
      assert.equal(play.root.get(toggle).attrs?.["aria-expanded"], "true");
      yield* play.click(toggle);
      assert.equal(rows().length, 12);
    }),
  ),
);

test(
  "confirmed and estimated endings move to Inactive immediately",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open({
        ...boatReading,
        awake: [],
        ended: [compost, { ...compost, id: "unknown", name: "seedling", estimatedEnd: true }],
      });

      assert.equal(rows().length, 0);
      yield* play.click(HtmlLocator.role("button", { name: /^2 inactive/ }));
      contains(rows()[0], ["compost", "Ended"]);
      contains(rows()[1], ["seedling", "Last seen"]);
    }),
  ),
);

test(
  "a provider the hub hasn't read yet says so below another provider's sandboxes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* openAll([boat, { ...exeDev, reading: null }]);
      assert.equal(rows().length, 1);
      assert(play.root.query(Locator.text("Reading exe.dev…")));
    }),
  ),
);

test(
  "providers that answer add no notes, costs or links below their sandboxes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openAll([
        { ...boat, reading: { ...boatReading, awake: [], ended: [compost] } },
        { ...exeDev, reading: { ...boatReading, awake: [], ended: [], thisMonth: null } },
      ]);

      assert(play.root.query(Locator.text("1 ended in the last 24 hours")));
      assert.deepEqual(play.root.all(HtmlLocator.role("paragraph")), []);
      assert.deepEqual(play.root.all(HtmlLocator.role("link")), []);
      assert.equal(play.root.query(Locator.text("$")), undefined);
    }),
  ),
);

test(
  "an answer Boat hasn't renewed gives its age and leads to the settings",
  testEffect(() =>
    Effect.gen(function* () {
      const old = yield* open(
        { ...boatReading, awake: [] },
        { failure: expired, at: "2026-12-31T12:00:00Z" },
      );

      assert(old.play.root.query(Locator.text("Boat: none awake when last read 3 days ago.")));
      assert.equal(old.linkTo("Check the connection to Boat"), "/settings/boat");

      const stale = yield* open(boatReading, { failure: expired, at: "2026-12-31T12:00:00Z" });
      contains(stale.rows()[0], ["Up 12 min", "Stops in 48 min"]);

      const staleEnded = yield* open(
        { ...boatReading, awake: [], ended: [compost] },
        { failure: expired, at: "2026-12-31T12:00:00Z" },
      );

      const ci = staleEnded.play.root.get(
        HtmlLocator.role("button", { name: "0 CI runners awake" }),
      );

      assert(ci.attrs?.disabled !== undefined);
      assert.equal(ci.attrs["aria-expanded"], undefined);
      assert(staleEnded.play.root.query(Locator.text("1 ended as of last read")));
      assert(
        staleEnded.play.root.query(
          Locator.text("Boat: none awake, 1 ended in the last 24 hours when last read 3 days ago."),
        ),
      );

      const none = yield* open(null, { failure: expired });
      assert(none.play.root.query(Locator.text("The hub couldn't read Boat.")));
      assert.equal(none.linkTo("Check the connection to Boat"), "/settings/boat");
    }),
  ),
);

test(
  "an exe.dev VM shows its readings, and leaves out the uptime, stop and cost nobody reported",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* openAll([exeDev]);
      assert.equal(rows().length, 1);
      assert.equal(play.root.query(ciFold), undefined);
      yield* play.click(inactiveFold);
      const [running, paused] = rows();

      contains(running, ["trellis on exe.dev", "Running", "35%", "2 vCPUs", "2 of 4 GB", "30%"]);
      contains(paused, ["orchard on exe.dev", "Paused", "4 vCPUs", "1.5 GB", "not running"]);

      for (const row of rows()) {
        assert.equal(/Up |Stops|auto-stop|Ended|\$|Cost/.test(row), false);
      }

      assert(play.root.query(Locator.text("1 paused")));
    }),
  ),
);

test(
  "a VM without a reported size or a state the page knows still says what exe.dev said",
  testEffect(() =>
    Effect.gen(function* () {
      const { rows } = yield* openAll([
        {
          ...exeDev,
          reading: {
            ...boatReading,
            awake: [{ ...trellis, vcpus: null, memoryBytes: null, usage: null, disk: null }],
            notAwake: [
              {
                id: "vine",
                name: "vine",
                vcpus: null,
                memoryBytes: null,
                startedWith: null,
                dollarsThisMonth: null,
                state: "shutting_down",
              },
            ],
          },
        },
      ]);

      contains(rows()[0], ["trellis", "Running", "not reported"]);
      contains(rows()[1], ["vine", "Shutting down"]);
      assert.equal(/vCPU|GB|null/.test(rows().join()), false);
    }),
  ),
);

test(
  "starting and problem states stay visible while stopped and asleep sandboxes fold",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* openAll([
        {
          provider: "fly",
          failure: null,
          reading: {
            ...boatReading,
            awake: [],
            thisMonth: null,
            notAwake: ["starting", "error", "stopped by its spend limit", "stopped", "asleep"].map(
              (state, index) => ({
                ...trellis,
                id: `sprite-${index}`,
                name: `sprite-${index}`,
                state,
              }),
            ),
          },
        },
      ]);

      assert.equal(rows().length, 3);
      contains(rows().join(), ["Starting", "Error", "Stopped by its spend limit"]);
      assert(play.root.query(Locator.text("1 stopped, 1 asleep")));
      yield* play.click(inactiveFold);
      assert.equal(rows().length, 5);
      contains(rows()[3], ["sprite-3", "Stopped"]);
      contains(rows()[4], ["sprite-4", "Asleep"]);
    }),
  ),
);

test(
  "one provider's failure is named, and the other's sandboxes stay",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows, linkTo } = yield* openAll([
        boat,
        { ...exeDev, reading: null, failure: "exe.dev took too long to answer." },
      ]);

      assert.equal(rows().length, 1);
      contains(rows()[0], ["greenhouse on Boat"]);
      assert(play.root.query(Locator.text("The hub couldn't read exe.dev.")));
      assert.equal(linkTo("Check the connection to exe.dev"), "/settings/exe-dev");
      assert.equal(play.root.query(HtmlLocator.role("link", { name: /to Boat/ })), undefined);
    }),
  ),
);

test(
  "awake CI runners fold and the empty Inactive row stays visible",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* open({
        ...boatReading,
        awake: [
          greenhouse,
          ...["lint", "tests"].map((id) => ({ ...greenhouse, id, name: id, ciRunner: true })),
        ],
      });

      assert.equal(rows().length, 1);
      const inactive = play.root.get(HtmlLocator.role("button", { name: "0 inactive" }));
      assert(inactive.attrs?.disabled !== undefined);
      assert.equal(inactive.attrs["aria-expanded"], undefined);
      yield* play.click(HtmlLocator.role("button", { name: "2 CI runners awake" }));
      assert.equal(rows().length, 3);
    }),
  ),
);

test(
  "CI and inactive folds open separately and search and group selection show one list",
  testEffect(() =>
    Effect.gen(function* () {
      const connected = [
        {
          ...boat,
          reading: {
            ...boatReading,
            awake: [{ ...greenhouse, name: "build", ciRunner: true }],
            ended: [
              compost,
              {
                ...compost,
                id: "old",
                name: "orchard-old",
                endedAt: DateTime.makeUnsafe("2026-12-28T10:00:00Z"),
              },
              {
                ...compost,
                id: "done",
                name: "build-old",
                ciRunner: true,
              },
            ],
          },
        },
        exeDev,
      ];

      const { play, rows } = yield* openAll(connected);
      assert.equal(rows().length, 1);
      contains(rows()[0], ["trellis on exe.dev"]);
      assert(play.root.query(HtmlLocator.role("heading", { name: /^Cloud sandboxes\s*1$/ })));
      assert.equal(play.root.get(inactiveFold).attrs?.["aria-expanded"], "false");
      yield* play.click(ciFold);
      assert.equal(rows().length, 2);
      contains(rows()[1], ["build on Boat", "CI runner"]);
      yield* play.click(inactiveFold);
      assert.equal(rows().length, 6);
      yield* play.click(ciFold);
      assert.equal(rows().length, 5);
      contains(rows().join(), ["orchard on exe.dev", "compost", "build-old", "orchard-old"]);
      const searched = yield* openAll(connected, undefined, { search: "build" });
      assert.equal(searched.rows().length, 2);
      assert.contains(searched.rows().join(), "build-old");
      assert.equal(searched.play.root.query(ciFold), undefined);
      assert.equal(searched.play.root.query(inactiveFold), undefined);
      const filtered = yield* openAll(connected, undefined, { narrowed: true });
      assert.equal(filtered.rows().length, 6);
      assert.equal(filtered.play.root.query(ciFold), undefined);
      assert.equal(filtered.play.root.query(inactiveFold), undefined);
    }),
  ),
);

test(
  "compact rows show a Sprite's limits when Fly reports no utilisation",
  testEffect(() =>
    Effect.gen(function* () {
      const sprite = { ...trellis, usage: null, disk: null, diskLimitBytes: 107_374_182_400 };

      const { rows } = yield* openAll(
        [
          {
            provider: "fly",
            reading: { ...boatReading, awake: [sprite], thisMonth: null },
            failure: null,
          },
        ],
        undefined,
        { compact: true },
      );

      contains(rows()[0], ["2 vCPUs max", "4 GB max", "107 GB max"]);
      assert.notContains(rows()[0] ?? "", "%");
    }),
  ),
);

test(
  "compact rows show capacity in place of missing usage samples",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* openAll(
        [
          {
            ...boat,
            reading: {
              ...boatReading,
              awake: [{ ...greenhouse, usage: null }],
              ended: [{ ...compost, startedWith: "Nightly tests", lifetime: null }],
            },
          },
          exeDev,
        ],
        undefined,
        { compact: true },
      );

      yield* play.click(inactiveFold);
      contains(rows()[0], ["8 vCPUs", "16 GB"]);
      contains(rows()[1], ["35%", "50%"]);
      contains(rows()[2], ["4 vCPUs", "1.5 GB"]);
      contains(rows()[3], ["compost", "4 vCPUs", "8 GB"]);
      assert.notContains(rows()[3] ?? "", "Peak");
    }),
  ),
);

const job = {
  id: 501,
  job: "Unit tests",
  workflow: "Build",
  repository: "lilypad-hq/api",
  branch: "garden",
  startedAt: DateTime.makeUnsafe("2026-12-28T11:54:00Z"),
  label: "ubuntu-latest",
  price: 0.006,
  cores: 2,
  memory: 8,
};

test(
  "running jobs on GitHub alone show the runner and estimated price without an inactive fold",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* openAll([], undefined, { jobs: [job] });
      assert.equal(play.root.query(inactiveFold), undefined);
      yield* play.click(HtmlLocator.role("button", { name: "1 CI runner awake" }));
      contains(rows()[0], [
        "Unit tests",
        "Build",
        "lilypad-hq/api",
        "garden",
        "ubuntu-latest",
        "Up 6 min",
        "2 vCPUs",
        "8 GB",
        "$0.036",
        "Estimated",
      ]);
      yield* TestClock.adjust("15 seconds");
      yield* play.expect(Locator.text("$0.042")).toExist();
    }),
  ),
);

test(
  "a sandbox awake for more than a day shows whole days under Uptime",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, rows } = yield* openAll(
        [{ ...boat, reading: boatReading }],
        "2026-12-30T14:00:00Z",
        { columns: ["uptime"] },
      );

      contains(rows()[0], ["Uptime 2 days"]);
      assert.notContains(rows()[0] ?? "", "2 hr");
      assert(play.root.query(Locator.attr("title", /^2 days 2 hr/)));
    }),
  ),
);

for (const columns of [["status", "uptime"], ["uptime"]] as const) {
  test(
    `sandboxes and runners show their uptime once with ${columns.join(" and ")} shown`,
    testEffect(() =>
      Effect.gen(function* () {
        const sandboxes = yield* openAll([{ ...boat, reading: boatReading }], undefined, {
          columns,
        });

        contains(sandboxes.rows()[0], ["Running", "Stops in 48 min", "Uptime 12 min"]);
        assert.notContains(sandboxes.rows()[0] ?? "", "Up 12 min");

        const runners = yield* openAll([], undefined, { jobs: [job], columns });
        yield* runners.play.click(HtmlLocator.role("button", { name: "1 CI runner awake" }));
        contains(runners.rows()[0], ["ubuntu-latest", "Uptime 6 min"]);
        assert.notContains(runners.rows()[0] ?? "", "Up 6 min");
      }),
    ),
  );
}

test(
  "the runner count splits Boat and GitHub, and search finds workflows and free jobs",
  testEffect(() =>
    Effect.gen(function* () {
      const connected = [
        { ...boat, reading: { ...boatReading, awake: [{ ...greenhouse, ciRunner: true }] } },
      ];

      const jobs = [{ ...job, price: 0 }];
      const { play, rows } = yield* openAll(connected, undefined, { jobs });
      yield* play.click(HtmlLocator.role("button", { name: /1 on Boat, 1 on GitHub/ }));
      assert.equal(rows().length, 2);
      const searched = yield* openAll(connected, undefined, { jobs, search: "build" });
      assert.equal(searched.rows().length, 1);
      contains(searched.rows()[0], ["Free", "Unit tests"]);

      const small = yield* openAll([], undefined, {
        jobs: [{ ...job, price: 0.00001 }],
        search: "build",
      });

      contains(small.rows()[0], ["<$0.001", "Estimated"]);
    }),
  ),
);

test(
  "Fly labels each Sprite's cost as an estimate",
  testEffect(() =>
    Effect.gen(function* () {
      for (const failure of [null, expired]) {
        const { rows } = yield* openAll(
          [
            {
              provider: "fly",
              failure,
              reading: {
                ...boatReading,
                awake: [{ ...trellis, dollarsThisMonth: 1.25 }],
                notAwake: [
                  {
                    ...trellis,
                    id: "nursery",
                    name: "nursery",
                    state: "asleep",
                    dollarsThisMonth: 0.75,
                  },
                ],
                thisMonth: { since: DateTime.makeUnsafe("2026-12-01T00:00:00Z"), dollars: 2 },
              },
            },
          ],
          undefined,
          { narrowed: true },
        );

        contains(rows()[0], ["trellis", "$1.25", "Estimated"]);
        contains(rows()[1], ["nursery", "$0.75", "Estimated"]);
      }
    }),
  ),
);
