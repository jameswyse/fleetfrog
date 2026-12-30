import { Effect, Exit, Layer, MutableRef, Queue, Scope } from "effect";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { LateFailureListener, type LateFailure } from "#/rpc/lateFailures.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { controlledHub, machine, offline, takeRequest } from "../fleet/testFleet.ts";
import { freedSpace, plan } from "./cleanContainers.ts";
import { ContainerCleanup } from "./ContainerCleanup.ts";

const volume = {
  name: "backup",
  driver: "local",
  size: 123000000,
  createdAt: "2025-07-11T08:00:00Z",
};

const network = (name: string) => ({ id: name, name, driver: "bridge" });

const studio = {
  machine: machine.id,
  name: "Studio",
  unavailable: null,
  inventory: { containers: [], images: [], volumes: [volume], networks: [network("closed")] },
};

const button = (name: string) => HtmlLocator.role("button", { name });
const checkbox = (name: RegExp) => HtmlLocator.role("checkbox", { name });

test(
  "one confirmation sends only individually selected volumes, with the reviewed creation time",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, hub } = yield* controlledHub;

      const play = yield* HtmlPlay.make(ContainerCleanup, {
        machines: [machine, offline],
        sources: [studio],
      }).pipe(Effect.provide(hub));

      yield* play.click(button("Clean up"));
      yield* play.expect(button("Delete 1 item")).toExist();
      yield* play.click(button("Clear selection"));
      yield* play.expect(button("Delete")).toHaveAttribute("disabled", "");
      yield* play.click(button("Unused volumes on Studio details, 123 MB"));
      yield* play
        .expect(Locator.text("Created " + dateOnly.format(Date.parse(volume.createdAt))))
        .toExist();
      yield* play.click(checkbox(/^backup/));
      yield* play.expect(Locator.text("Permanently erases all data in 1 volume.")).toExist();
      yield* play.click(button("Delete 1 item"));
      const request = yield* takeRequest(sent, "CleanContainers");
      assert.deepEqual(request.payload, {
        machine: machine.id,
        items: [
          {
            kind: "volumes",
            name: "backup",
            id: "backup",
            detail: "local",
            size: volume.size,
            createdAt: volume.createdAt,
          },
        ],
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "new and changed items stay untouched and an unavailable machine doesn't stop another",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      const other = { ...studio, machine: offline.id, name: "Workshop" };

      const play = yield* HtmlPlay.make(ContainerCleanup, {
        machines: [machine, offline],
        sources: [studio, other],
      }).pipe(Effect.provide(hub));

      yield* play.click(button("Clean up"));
      yield* play.click(checkbox(/Unused volumes on Studio/));
      yield* play.expect(checkbox(/^backup/)).toExist();
      play.root.setProps({
        machines: [machine, offline],
        sources: [
          {
            ...studio,
            inventory: {
              ...studio.inventory,
              networks: [network("closed"), network("new")],
              volumes: [{ ...volume, size: 1 }],
            },
          },
          { ...other, inventory: null },
        ],
      });
      yield* TestHost.settle;
      yield* play.click(button("Delete 3 items"));
      const request = yield* takeRequest(sent, "CleanContainers");
      assert.match(request.payload, { machine: machine.id, items: [{ id: "closed" }] });
      yield* write({
        _tag: "Exit",
        clientId: 0,
        requestId: request.id,
        exit: Exit.succeed({ changed: ["closed"], problem: null }),
      });
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Deleted 1 item.")).toExist();
      yield* play.expect(Locator.text("new")).toBeAbsent();
      yield* play.expect(Locator.text("Workshop")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused clean-up reports a late failure after leaving and keeps confirmed names on the page",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;
      const reports = yield* Queue.unbounded<LateFailure>();

      const listener = MutableRef.make({
        page: () => "/containers",
        report: (failure: LateFailure) => Queue.offer(reports, failure).pipe(Effect.asVoid),
      });

      const context = yield* Layer.build(hub);

      for (const leave of [true, false]) {
        const page = yield* Scope.fork(yield* Effect.scope);

        const play = yield* HtmlPlay.make(ContainerCleanup, {
          machines: [machine, offline],
          sources: [
            {
              ...studio,
              inventory: { ...studio.inventory, networks: [network("one"), network("two")] },
            },
          ],
        }).pipe(
          Effect.provide(context),
          Effect.provideService(LateFailureListener, listener),
          Scope.provide(page),
        );

        yield* play.click(button("Clean up"));
        yield* play.click(button("Delete 2 items"));
        const first = yield* takeRequest(sent, "CleanContainers");
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: first.id,
          exit: Exit.succeed({ changed: ["one"], problem: null }),
        });
        const request = yield* takeRequest(sent, "CleanContainers");
        yield* TestHost.settle;
        yield* play.expect(Locator.text("1 of 2 processed")).toExist();

        if (leave) {
          yield* Scope.close(page, Exit.void);
        }

        const problem = "The second network is in use.";
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit: Exit.succeed({ changed: [], problem }),
        });
        yield* TestHost.settle;

        if (leave) {
          assert.deepEqual(yield* Queue.clear(reports), [
            {
              task: "finish cleaning up Docker",
              page: "/containers",
              problem: { _tag: "Refused", reason: problem },
            },
          ]);
        } else {
          yield* play.expect(Locator.text("Deleted 1 item.")).toExist();
          yield* play.expect(Locator.text(problem)).toExist();
          assert.deepEqual(yield* Queue.clear(reports), []);
        }
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused item doesn't stop a later deletion and unselected items stay out of the requests",
  testEffect(() =>
    Effect.gen(function* () {
      const { sent, write, hub } = yield* controlledHub;

      const play = yield* HtmlPlay.make(ContainerCleanup, {
        machines: [machine, offline],
        sources: [
          {
            ...studio,
            inventory: { ...studio.inventory, networks: ["one", "two", "three"].map(network) },
          },
        ],
      }).pipe(Effect.provide(hub));

      yield* play.click(button("Clean up"));
      yield* play.click(button("Unused networks on Studio details"));
      yield* play.click(checkbox(/^two/));
      yield* play.click(button("Delete 2 items"));

      for (const id of ["one", "three"]) {
        const request = yield* takeRequest(sent, "CleanContainers");
        assert.match(request.payload, { machine: machine.id, items: [{ id }] });
        yield* write({
          _tag: "Exit",
          clientId: 0,
          requestId: request.id,
          exit: Exit.succeed(
            id === "one"
              ? { changed: [], problem: "Network in use." }
              : { changed: [id], problem: null },
          ),
        });
      }

      yield* TestHost.settle;
      yield* play.expect(Locator.text("Deleted 1 item.")).toExist();
      yield* play.expect(Locator.text("Network in use.")).toExist();
      yield* play.expect(Locator.text("two", { exact: true })).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "machines without permission share one instruction and cannot be submitted",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;

      const play = yield* HtmlPlay.make(ContainerCleanup, {
        machines: [machine, offline],
        sources: [
          { ...studio, inventory: null },
          { ...studio, machine: offline.id, name: "Workshop", inventory: null },
        ],
      }).pipe(Effect.provide(hub));

      yield* play.click(button("Clean up"));
      yield* play.expect(Locator.text("fleetfrog agent allow container-cleanup")).toExist();
      assert(play.root.query(Locator.text("Studio, Workshop")));
      yield* play.expect(HtmlLocator.role("checkbox")).toBeAbsent();
      yield* play.expect(button("Done")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test("only a matching Docker reading can lower the reported space freed by shared images", () => {
  const image = { id: "image", tags: ["web:1"], created: 1, size: 100000000 };
  const inventory = { ...studio.inventory, images: [image], imageBytes: 100000000 };
  const review = plan([{ ...studio, inventory }]);
  const item = review[0]?.items.find((row) => row.kind === "images");
  assert(item);

  const result = [
    { machine: studio.machine, name: studio.name, outcomes: [{ item, problem: null }] },
  ];

  assert.equal(freedSpace(review, result, [{ ...studio, inventory }]), "Up to 100 MB freed");
  assert.equal(
    freedSpace(review, result, [
      { ...studio, inventory: { ...inventory, images: [], imageBytes: 30000000 } },
    ]),
    "About 70 MB freed",
  );
});

test("a volume without a size cannot be selected", () => {
  const { size: _, ...unmeasured } = volume;
  const inventory = { ...studio.inventory, volumes: [unmeasured] };
  assert.deepEqual(
    plan([{ ...studio, inventory }])[0]?.items.map((item) => item.kind),
    ["networks"],
  );
});

test(
  "only registry images start selected and selecting the group reveals local and unknown images",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;
      const image = { tags: ["web:1"], size: 123, created: 1 };

      const inventory = {
        ...studio.inventory,
        networks: [],
        images: [
          { ...image, id: "sha256:abc", origin: "registry" as const },
          { ...image, id: "sha256:def", origin: "built" as const },
          { ...image, id: "sha256:ghi" },
        ],
      };

      const play = yield* HtmlPlay.make(ContainerCleanup, {
        machines: [machine],
        sources: [{ ...studio, inventory }],
      }).pipe(Effect.provide(hub));

      yield* play.click(button("Clean up"));
      yield* play.expect(button("Delete 1 item")).toExist();
      assert(play.root.query(Locator.text("2 may only exist here")));
      yield* play.click(checkbox(/Unused images on Studio/));
      yield* play.expect(button("Delete 3 items")).toExist();
      yield* play.expect(checkbox(/Image def · Built here/)).toExist();
      yield* play.expect(checkbox(/Image ghi · Origin unknown/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a machine with only unmeasured volumes and stopped containers is named instead of appearing empty",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub } = yield* controlledHub;
      const { size: _, ...unmeasured } = volume;

      const inventory = {
        ...studio.inventory,
        networks: [],
        volumes: [unmeasured],
        containers: [
          {
            id: "c",
            name: "web",
            image: "web:1",
            imageId: "i",
            created: 1,
            state: "exited",
            health: null,
            project: null,
            service: null,
            ports: [],
            volumes: [],
            networks: [],
          },
        ],
      };

      const play = yield* HtmlPlay.make(ContainerCleanup, {
        machines: [machine],
        sources: [{ ...studio, inventory }],
      }).pipe(Effect.provide(hub));

      yield* play.click(button("Clean up"));
      yield* play
        .expect(
          Locator.text("Docker couldn't measure stopped containers or unused volumes on Studio."),
        )
        .toExist();
      assert(!play.root.query(Locator.text("Nothing to clean up.")));
      yield* play.expect(HtmlLocator.role("checkbox")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
