import { Effect, Layer, Ref } from "effect";
import { HtmlLocator, TestMediaQueries } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { AppRoute } from "#/app/routes.ts";
import { clipboard } from "#/ui/testClipboard.ts";
import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { phoneWidth } from "../overview/phoneDetails.ts";
import { openPage } from "./openSessionsPage.ts";
import {
  emptyGroup,
  lidHelper,
  lidSession,
  orchard,
  orderedValves,
  ran,
  pumpCopy,
  pumpSession,
  stockSession,
  studio,
  studioPicture,
  valvePath,
  valveSession,
} from "./testSessions.ts";
import { watchSessionReading } from "./watchSessionReading.ts";

const link = (name: string | RegExp) => HtmlLocator.role("link", { name });
const button = (name: string | RegExp) => HtmlLocator.role("button", { name });
const heading = (name: string) => HtmlLocator.role("heading", { name });
const searchBox = HtmlLocator.role("searchbox", { name: "Search sessions" });
const readerSearch = HtmlLocator.role("searchbox", { name: "Search this session" });
const list = AppRoute.Sessions();

const neighbours = ({ root }: Effect.Success<ReturnType<typeof openPage>>["play"]) =>
  root.all(link(/^(Previous|Next) session/)).map(({ attrs }) => String(attrs?.["aria-label"]));

const countsAsked = (requests: ReadonlyArray<{ readonly tag: string }>) =>
  requests.filter(({ tag }) => tag === "SessionCounts").length;

const filtersAsked = (
  requests: ReadonlyArray<{ readonly tag: string; readonly payload: unknown }>,
) => requests.flatMap(({ tag, payload }) => (tag === "Sessions" ? [payload] : []));

const reader = (at?: number) =>
  AppRoute.Session({ params: { session: pumpSession }, search: at === undefined ? {} : { at } });

test(
  "the short phone list warns about an incomplete session without showing its folder",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);
      const { play } = yield* openPage(list);
      const lid = link(/Print a lid/);

      yield* play.expect(Locator.text("Incomplete").pipe(Locator.inside(lid))).toExist();
      assert(!Locator.textOf(play.root.get(lid)).includes("/srv/orchard"));
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "a session whose log was deleted says it ended short instead of warning that it is incomplete",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(
        AppRoute.Session({ params: { session: stockSession }, search: {} }),
      );

      yield* play.expect(Locator.text("Ended short")).toExist();
      assert.equal(play.root.all(Locator.text("Incomplete")).length, 0);

      yield* play.click(button("Session options"));
      yield* play.click(button("Delete session…"));
      yield* play
        .expect(Locator.text("no longer on the machine, so the hub has the only copy"))
        .toExist();
      assert.equal(play.root.all(Locator.text("The original stays on the machine")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const route of [
  list,
  AppRoute.Project({
    params: { projectId: ProjectId.make(orchard) },
    search: { tab: "sessions" },
  }),
]) {
  test(
    `clearing a search in ${route._tag} keeps the session search ready for typing`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play } = yield* openPage(route);

        if (route === list) {
          yield* play.click(button("Search sessions"));
        }

        yield* play.type(searchBox, "pump");
        const clear = button("Clear the search");
        yield* play.focus(clear);
        yield* play.click(clear);
        assert.equal(HtmlLocator.value(play.root.get(searchBox)), "");
        yield* play.expect(searchBox).toBeFocused();
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );

  test(
    `the short phone list in ${route._tag} keeps the active time when sorting by a hidden start time`,
    testEffect(() =>
      Effect.gen(function* () {
        yield* TestMediaQueries.set(phoneWidth, true);
        const { play } = yield* openPage(route);
        const row = () => Locator.textOf(play.root.get(link(/Print a lid/)));

        assert.match(row(), /Active /);
        yield* play.click(button("View options"));
        yield* play.click(HtmlLocator.role("radio", { name: "Started" }));
        yield* play.click(button("Apply"));
        yield* TestHost.settle;

        assert.match(row(), /Active /);
      }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
    ),
  );
}

test(
  "Escape clears a session search before folding it and returning focus",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(list);
      const trigger = button("Search sessions");
      yield* play.expect(trigger).toHaveAttribute("aria-expanded", "false");
      yield* play.click(trigger);
      yield* play.expect(searchBox).toBeFocused();
      yield* play.type(searchBox, "pump");
      yield* play.keydown(searchBox, "Escape");
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "");
      yield* play.expect(trigger).toHaveAttribute("aria-expanded", "true");
      yield* play.expect(searchBox).toBeFocused();
      yield* play.keydown(searchBox, "Escape");
      yield* play.expect(trigger).toHaveAttribute("aria-expanded", "false");
      yield* play.expect(trigger).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search finds a session, opens it at the match and stays out of the address",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass, address } = yield* openPage(list);
      yield* play.expect(link(/Print a lid/)).toExist();
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(link(/Print a lid/)).toBeAbsent();
      assert.equal(address(), "/sessions");

      yield* play
        .expect(Locator.text("Codex and Claude").pipe(Locator.inside(link(/Compare the valves/))))
        .toExist();

      yield* follow(link(/Which pump/));
      assert.equal(address(), `/sessions/${pumpSession}?at=502&offset=6&length=11`);
      yield* play.expect(Locator.text("Match 1 of 1")).toExist();
      yield* play.expect(Locator.text("from event 502")).toExist();

      const loaded = hub.requests.filter(({ tag }) => tag === "Conversation");
      assert.deepEqual(loaded, [
        { tag: "Conversation", payload: { session: pumpSession, from: 500 } },
      ]);

      yield* follow(link(/All sessions/));
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "sent. order");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session's edited files lead to its edit and to every session that edited one, each opening at its edit",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, address } = yield* openPage(reader());

      const openFiles = play
        .click(button("Session options"))
        .pipe(Effect.andThen(play.click(button("Edited files…"))));

      yield* openFiles;
      yield* follow(link("src/valve.ts"));
      assert.equal(address(), `/sessions/${pumpSession}?at=502`);
      yield* play.click(link("src/valve.ts"));
      yield* play.expect(link("src/valve.ts")).toBeAbsent();

      yield* openFiles;
      yield* follow(link("Find sessions that edited src/valve.ts"));
      assert.equal(address(), `/sessions?edited=${encodeURIComponent(valvePath)}`);
      assert.match(filtersAsked(hub.requests).at(-1), { edited: valvePath });

      const counted = hub.requests.findLast(({ tag }) => tag === "SessionCounts");
      assert.match(counted?.payload, { edited: valvePath });

      yield* follow(link(/Which pump/));
      assert.equal(address(), `/sessions/${pumpSession}?at=502`);
      yield* follow(link(/All sessions/));
      yield* play.click(button(`Remove filter: Edited ${valvePath}, edited file`));
      yield* play.expect(link(/Print a lid/)).toExist();
      assert.equal(address(), "/sessions");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const [name, open, target] of [
  ["a file", button("Edited files…"), link("Find sessions that edited src/valve.ts")],
  ["a folder", null, link("Sessions in this folder")],
] as const) {
  test(
    `finding the sessions of ${name} drops the search of the narrower list that led to the session`,
    testEffect(() =>
      Effect.gen(function* () {
        const narrower = AppRoute.Sessions({
          search: { edited: valvePath, folder: "/srv/orchard", machines: [MachineId.make(studio)] },
        });

        const { play, hub, follow, pass } = yield* openPage(narrower);
        yield* play.type(searchBox, "sent. order");
        yield* pass("300 millis");
        yield* follow(link(/Which pump/));
        yield* play.click(button("Session options"));

        if (open !== null) {
          yield* play.click(open);
        }

        yield* follow(target);
        assert.equal(HtmlLocator.value(play.root.get(searchBox)), "");
        assert(!Object.hasOwn(filtersAsked(hub.requests).at(-1) ?? {}, "text"));
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "a session's folder leads to the sessions in it on that machine",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow } = yield* openPage(reader());
      yield* play.click(button("Session options"));
      yield* follow(link("Sessions in this folder"));

      assert.match(filtersAsked(hub.requests).at(-1), {
        machines: [studio],
        folder: "/srv/orchard",
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "clearing the repository keeps the folder and machine selected",
  testEffect(() =>
    Effect.gen(function* () {
      const folder = "/srv/orchard";
      const repository = "remote:example.test/orchard";
      const machines = [MachineId.make(studio)];
      const route = AppRoute.Sessions({ search: { folder, machines, repository } });
      const { play, hub, pass, address } = yield* openPage(route);

      assert.match(filtersAsked(hub.requests).at(-1), { folder, machines, repository });
      const counted = hub.requests.findLast(({ tag }) => tag === "SessionCounts");
      assert.match(counted?.payload, { folder, repository });
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      const searched = hub.requests.findLast(({ tag }) => tag === "SessionCounts");
      assert.match(searched?.payload, { text: "sent. order", folder, repository });
      yield* play.click(button("Remove filter: Repository example.test/orchard"));
      assert.equal(address(), AppRoute.Sessions.href({ search: { folder, machines } }));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "typing a path in the filter row shows the sessions that edited that file",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list);
      const field = HtmlLocator.role("textbox", { name: "Edited file" });
      const apply = button("Apply");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Edited file"));
      yield* play.type(field, " src/valve.ts ");
      yield* play.click(apply);
      yield* play.expect(link(/Print a lid/)).toBeAbsent();
      yield* play.expect(field).toBeAbsent();
      assert.match(filtersAsked(hub.requests).at(-1), { edited: "src/valve.ts" });

      yield* play.click(button("Edited src/valve.ts, change edited file filter"));
      assert.equal(HtmlLocator.value(play.root.get(field)), "src/valve.ts");
      yield* play.type(field, "src/");
      yield* play.click(apply);
      yield* play
        .expect(Locator.text("Enter a file name, or a path that ends with one."))
        .toExist();
      assert.equal(HtmlLocator.value(play.root.get(field)), "src/");
      assert.match(filtersAsked(hub.requests).at(-1), { edited: "src/valve.ts" });
      yield* play.type(field, "");
      yield* play.click(apply);
      yield* play.expect(link(/Print a lid/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session shows the picture of the machine it ran on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(list);
      assert(play.root.query(studioPicture.pipe(Locator.inside(link(/Which pump/)))));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

for (const [name, length, marked] of [
  ["all of it", { length: 12 }, "Spare valves"],
  ["its first word when the link has no length", {}, "Spare"],
] as const) {
  test(
    `a link to a match deep in a long result marks ${name}`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, address, follow } = yield* openPage(
          AppRoute.Session({
            params: { session: pumpSession },
            search: { at: 502, offset: 48_000, ...length },
          }),
        );

        yield* play.expect(Locator.text("Spare valves are out of stock.")).toExist();
        assert.equal(Locator.textOf(play.root.get(Locator.tag("mark"))), marked);
        yield* follow(link(/^Timeline$/));
        yield* play.expect(Locator.tag("mark")).toBeAbsent();
        yield* follow(link(/^Conversation$/));
        yield* play.expect(Locator.text("Spare valves are out of stock.")).toExist();
        assert.equal(Locator.textOf(play.root.get(Locator.tag("mark"))), marked);
        yield* play.click(button(/Order the spare valves/));
        assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "choosing a prompt that hasn't loaded opens the conversation there, with nothing marked as found",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openPage(reader());
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* play.click(button(/Order the spare valves/));
      yield* play.expect(Locator.text("Ordered.")).toExist();
      yield* play.expect(Locator.text("The diaphragm pump.")).toBeAbsent();
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      yield* play.expect(Locator.tag("mark")).toBeAbsent();

      yield* play.click(button("Show the previous prompt"));
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a link made before events were added in front of its event opens at that event, and so does what it leads to",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, address } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: { at: 492, offset: 6 } }),
        (prepared) => prepared.renumber,
      );

      yield* play.expect(Locator.text("from event 502")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=502&numbering=1&offset=6`);
      assert.deepEqual(
        hub.requests.filter(({ tag }) => tag === "Conversation"),
        [{ tag: "Conversation", payload: { session: pumpSession, from: 500 } }],
      );

      yield* play.click(button(/Order the spare valves/));
      assert.equal(address(), `/sessions/${pumpSession}?at=500&numbering=1`);
      yield* follow(link(/^Timeline$/));
      assert.equal(address(), `/sessions/${pumpSession}?at=500&numbering=1&view=timeline`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a reader stays at their event when events are added in front of it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told, address } = yield* openPage(reader(490));
      yield* play.expect(Locator.text("Which pump suits the orchard?")).toExist();
      yield* hub.renumber;
      yield* hub.addEvent;
      yield* told("sessions");
      yield* play.expect(Locator.text("Ordered.")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=500&numbering=1`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a conversation opened at its first prompt can go back to what came before it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, address } = yield* openPage(
        AppRoute.Session({ params: { session: lidSession }, search: { at: 503 } }),
      );

      yield* play.expect(Locator.text("Ordered.")).toExist();
      yield* play.expect(Locator.text("The diaphragm pump.")).toBeAbsent();
      yield* play.click(button("Show the start of the session"));
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* play.expect(button("Show the start of the session")).toBeAbsent();
      assert.equal(address(), `/sessions/${lidSession}?at=0`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "stepping through a session's matches goes past the fiftieth to the last, and Back leaves them all",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass, address, back } = yield* openPage(list);

      const earlier = Array.from({ length: 49 }, (_, index) => ({
        ordinal: 10 + index,
        offset: 0,
      }));

      yield* Ref.set(hub.matches, [
        ...earlier,
        { ordinal: 502, offset: 6 },
        { ordinal: 503, offset: 0 },
      ]);

      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* follow(link(/Which pump/));
      yield* play.expect(Locator.text("Match 50 of 51")).toExist();
      yield* play.click(button("Next match"));
      yield* play.expect(Locator.text("Match 51 of 51")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=503&offset=0&length=11`);
      yield* back;
      yield* play.expect(link(/Which pump/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the phone reader reveals session facts and opens search without losing text on rotation",
  testEffect(() =>
    Effect.gen(function* () {
      yield* TestMediaQueries.set(phoneWidth, true);

      const { play } = yield* openPage(reader());
      const details = button("Details");
      const search = button("Search this session");
      yield* play.expect(details).toExist();
      yield* play.expect(readerSearch).toBeAbsent();
      yield* play.expect(Locator.text("tokens")).toBeAbsent();
      assert.deepEqual(neighbours(play), []);
      yield* play.click(details);
      yield* play.expect(Locator.text("tokens")).toExist();
      const next = link(/^Next session:/);
      yield* play.expect(next).toExist();
      assert.match(Locator.textOf(play.root.get(next)), /Next session.*Print a lid/);
      yield* play.expect(link(/^Previous session:/)).toBeAbsent();
      yield* play.click(details);
      yield* play.click(search);
      yield* play.expect(readerSearch).toBeFocused();
      yield* play.type(readerSearch, "order");
      yield* TestMediaQueries.set(phoneWidth, false);
      yield* TestHost.settle;
      yield* play.expect(details).toBeAbsent();
      assert.equal(HtmlLocator.value(play.root.get(readerSearch)), "order");
      yield* TestMediaQueries.set(phoneWidth, true);
      yield* TestHost.settle;
      assert.equal(HtmlLocator.value(play.root.get(readerSearch)), "order");
      yield* play.keydown(readerSearch, "Escape");
      yield* play.expect(readerSearch).toBeFocused();
      assert.equal(HtmlLocator.value(play.root.get(readerSearch)), "");
      yield* play.keydown(readerSearch, "Escape");
      yield* play.expect(readerSearch).toBeAbsent();
      yield* play.expect(search).toBeFocused();
      yield* play.click(search);

      for (const name of ["Previous match", "Next match", "Done searching"]) {
        yield* play.type(readerSearch, "order");
        yield* play.focus(button(name));
        yield* play.keydown(button(name), "Escape");
        yield* play.expect(readerSearch).toBeFocused();
        assert.equal(HtmlLocator.value(play.root.get(readerSearch)), "");
      }

      yield* play.keydown(button("Done searching"), "Escape");
      yield* play.expect(search).toBeFocused();
    }).pipe(Effect.provide(Layer.merge(TestHost.layer(), TestMediaQueries.layer))),
  ),
);

test(
  "an open session can be searched, one place at a time, without changing the list's search",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass, address } = yield* openPage(list);

      yield* Ref.set(hub.matches, [
        { ordinal: 502, offset: 6 },
        { ordinal: 502, offset: 100 },
        { ordinal: 502, offset: 40_000 },
        { ordinal: 503, offset: 0 },
      ]);

      yield* follow(link(/Which pump/));
      yield* play.click(button("Search this session"));
      yield* play.type(readerSearch, "or");
      yield* pass("300 millis");
      yield* play.expect(Locator.text("Type at least 3 characters")).toExist();
      yield* play.type(readerSearch, "order");
      yield* pass("300 millis");
      yield* play.expect(Locator.text("4 matches")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}`);

      yield* play.keydown(readerSearch, "Enter");
      yield* play.expect(Locator.text("Match 1 of 4")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=502&offset=6&length=5`);

      yield* play.type(readerSearch, "gasket");
      yield* play.keydown(readerSearch, "Enter");
      yield* play.expectIgnored();
      assert.equal(address(), `/sessions/${pumpSession}?at=502&offset=6&length=5`);
      yield* play.type(readerSearch, "order");
      yield* pass("300 millis");

      const windowsRead = () => hub.requests.filter(({ tag }) => tag === "Event").length;
      const before = windowsRead();
      yield* play.click(button("Next match"));
      yield* play.expect(Locator.text("Match 2 of 4")).toExist();
      assert.equal(windowsRead(), before);

      yield* play.click(button("Next match"));
      yield* play.expect(Locator.text("Match 3 of 4")).toExist();
      yield* play.expect(button("Show from the start")).toExist();
      yield* play.click(button("Next match"));
      yield* play.expect(Locator.text("Match 4 of 4")).toExist();
      yield* play.keydown(readerSearch, "Enter", { shift: true });
      yield* play.expect(Locator.text("Match 3 of 4")).toExist();
      assert.equal(address(), `/sessions/${pumpSession}?at=502&offset=40000&length=5`);

      yield* play.type(readerSearch, "or");
      yield* play.expect(Locator.tag("mark")).toBeAbsent();
      assert.equal(address(), `/sessions/${pumpSession}?at=502`);
      yield* play.expect(button("Show from the start")).toExist();

      yield* follow(link(/All sessions/));
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session opened from a search in a project goes back to that search and its filters, which stays out of the address",
  testEffect(() =>
    Effect.gen(function* () {
      const tab = AppRoute.Project({
        params: { projectId: ProjectId.make(orchard) },
        search: { tab: "sessions", agents: ["claude-code"] },
      });

      const { play, go, follow, pass, address } = yield* openPage(tab);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      assert.equal(address(), AppRoute.print(tab));
      yield* follow(link(/Which pump/));
      yield* play.expect(Locator.text("Match 1 of 1")).toExist();
      assert(address()?.includes("order") === false);

      yield* follow(link("Back to project"));
      assert.equal(address(), AppRoute.print(tab));
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "sent. order");

      yield* go(AppRoute.print(list));
      assert.equal(HtmlLocator.value(play.root.get(searchBox)), "");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a longer search loads the rest of a match that the loaded text cuts off",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass } = yield* openPage(list);

      yield* Ref.set(hub.matches, [
        { ordinal: 502, offset: 6 },
        { ordinal: 502, offset: 8184 },
      ]);

      yield* follow(link(/Which pump/));
      yield* play.click(button("Search this session"));
      yield* play.type(readerSearch, "ord");
      yield* pass("300 millis");
      yield* play.keydown(readerSearch, "Enter");
      yield* play.click(button("Next match"));
      yield* play.expect(Locator.text("Match 2 of 2")).toExist();
      yield* play.expect(button("Show from the start")).toBeAbsent();

      const windowsRead = () => hub.requests.filter(({ tag }) => tag === "Event").length;
      const before = windowsRead();
      yield* play.type(readerSearch, "order the pump");
      yield* pass("300 millis");
      yield* play.expect(button("Show from the start")).toExist();
      assert.equal(windowsRead(), before + 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session reached from another one during a search counts its matches without a position",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, go, follow, pass, address } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* follow(link(/Which pump/));
      yield* play.expect(Locator.text("Match 1 of 1")).toExist();
      yield* go(`/sessions/${lidSession}`);
      assert.equal(address(), `/sessions/${lidSession}`);
      yield* play.expect(Locator.text("1 match")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Back from a chosen prompt returns to the start of the session",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, back } = yield* openPage(reader());
      yield* play.click(button(/Order the spare valves/));
      yield* play.expect(Locator.text("Ordered.")).toExist();
      yield* back;
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* play.expect(Locator.text("Ordered.")).toBeAbsent();
      yield* play.expect(HtmlLocator.role("heading", { name: /Which pump/ })).toBeFocused();

      const loaded = hub.requests.filter(({ tag }) => tag === "Conversation");
      assert.deepEqual(
        loaded.map(({ payload }) => payload),
        [0, 500, 0].map((from) => ({ session: pumpSession, from })),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a place on the next page of the same prompt loads that page",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, go } = yield* openPage(reader(3));
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      assert.equal(play.root.query(Locator.text("It lifts 40 m.")), undefined);
      yield* go(AppRoute.print(reader(4)));
      yield* play.expect(Locator.text("It lifts 40 m.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the last prompt chosen wins when an earlier choice is still loading",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, address } = yield* openPage(reader(500));
      yield* play.expect(Locator.text("Ordered.")).toExist();
      const { release } = yield* hub.hold("Conversation");
      yield* play.click(button(/^1\s*Which pump/));
      yield* play.click(button(/Order the spare valves/));
      yield* release;
      yield* TestHost.settle;
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      yield* play.expect(Locator.text("Ordered.")).toExist();
      yield* play.expect(Locator.text("The diaphragm pump.")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "losing access removes loaded search results and the search text",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, told } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(Locator.text("Sent. Order")).toExist();
      yield* hub.refuse;
      yield* told("sessions");
      assert(play.root.query(Locator.text("Access denied.")));
      yield* play.expect(link(/Which pump/)).toBeAbsent();
      yield* play.expect(searchBox).toBeAbsent();

      yield* hub.interrupt;
      yield* pass("5 seconds");
      assert(play.root.query(Locator.text("Access denied.")));
      yield* play.expect(link(/Which pump/)).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a new session shows its title soon after the hub has worked it out",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list, ({ lidTitled }) =>
        Ref.set(lidTitled, false),
      );

      assert.equal(play.root.query(link(/Print a lid/)), undefined);
      yield* Ref.set(hub.lidTitled, true);
      yield* told("sessions");
      assert(play.root.query(link(/Print a lid/)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a list that couldn't refresh stays on the page, says so and catches up by itself",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, told } = yield* openPage(list);
      yield* hub.interrupt;
      yield* told("sessions");
      assert(play.root.query(Locator.text("Couldn’t refresh the session list.")));
      yield* play.expect(link(/Print a lid/)).toExist();

      yield* hub.recover;
      yield* pass("30 seconds");
      assert.equal(play.root.query(Locator.text("Couldn’t refresh")), undefined);
      yield* play.expect(link(/Print a lid/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "search results that couldn't refresh catch up by themselves",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(Locator.text("Sent. Order")).toExist();
      yield* hub.interrupt;
      yield* TestHost.setVisible(false);
      yield* pass("30 seconds");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      yield* play.expect(Locator.text("Couldn’t refresh the session list.")).toExist();

      yield* hub.recover;
      yield* pass("30 seconds");
      assert.equal(play.root.query(Locator.text("Couldn’t refresh")), undefined);
      yield* play.expect(Locator.text("Sent. Order")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Sessions that can't load the first time offers another try",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list, ({ interrupt }) => interrupt);
      assert(play.root.query(Locator.text("Couldn’t load sessions.")));
      yield* hub.recover;
      yield* play.click(button("Try again"));
      yield* play.expect(link(/Print a lid/)).toExist();
      assert.equal(play.root.query(button("Try again")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "one try brings Sessions back after the hub refused both the sessions and the projects",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list, ({ refuse, refuseProjects }) =>
        Effect.andThen(refuse, refuseProjects),
      );

      assert(play.root.query(Locator.text("Access denied.")));
      yield* hub.recover;
      yield* play.click(button("Try again"));
      yield* play.expect(link(/Print a lid/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session the hub refuses to continue stays hidden while it's tried again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(reader());
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* hub.purge(pumpSession);
      yield* play.click(button("Show more"));
      yield* play.expect(Locator.text("This session isn’t available")).toExist();

      const { release } = yield* hub.hold("Conversation");
      yield* play.click(button("Try again"));
      yield* pass("5 seconds");
      yield* play.expect(button("Trying again…")).toExist();
      assert.equal(play.root.query(Locator.text("The diaphragm pump.")), undefined);

      yield* release;
      yield* TestHost.settle;
      assert.equal(play.root.query(Locator.text("The diaphragm pump.")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open session shows that it's being tried again and asks once however often it's pressed",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(reader(), ({ interruptOnly }) =>
        interruptOnly("Outline"),
      );

      const asked = () => hub.requests.filter(({ tag }) => tag === "Outline").length;
      yield* play.expect(Locator.text("Couldn’t load this session.")).toExist();
      const { release } = yield* hub.hold("Outline");
      const before = asked();

      yield* play.click(button("Try again"));
      yield* pass("5 seconds");
      const trying = button("Trying again…");
      yield* play.expect(trying).toExist();
      yield* play.click(trying);
      yield* play.expectIgnored();
      yield* pass("5 seconds");
      assert.equal(asked(), before + 1);

      yield* hub.recover;
      yield* release;
      yield* play.expect(HtmlLocator.role("heading", { name: /Which pump/ })).toBeFocused();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sessions found by an earlier search look out of date until the next search answers, and a refresh leaves them alone",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      const outOfDate = link(/Which pump/).pipe(Locator.inside(Locator.attr("aria-busy", "true")));
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(link(/Which pump/)).toExist();
      yield* play.expect(outOfDate).toBeAbsent();

      const refresh = yield* hub.hold("Sessions");
      const asked = filtersAsked(hub.requests);
      yield* TestHost.setVisible(false);
      yield* pass("30 seconds");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert.deepEqual(filtersAsked(hub.requests), [...asked, asked.at(-1)]);
      yield* play.expect(outOfDate).toBeAbsent();
      yield* refresh.release;
      yield* TestHost.settle;

      const search = yield* hub.hold("Sessions");
      yield* play.type(searchBox, "sent. orde");
      yield* play.expect(outOfDate).toExist();
      yield* pass("300 millis");
      yield* play.expect(outOfDate).toExist();
      yield* search.release;
      yield* TestHost.settle;
      yield* play.expect(link(/Which pump/)).toExist();
      yield* play.expect(outOfDate).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter hides the sessions it leaves out before the hub answers",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list);
      const { release } = yield* hub.hold("Sessions");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Project"));
      yield* play.click(button(/^Orchard/));
      assert(play.root.query(link(/Which pump/)));
      assert.equal(play.root.query(link(/Print a lid/)), undefined);

      yield* release;
      yield* TestHost.settle;
      assert(play.root.query(link(/Which pump/)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter that leaves out every session on screen says they're loading, not that none match",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list);
      const { release } = yield* hub.hold("Sessions");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Provider"));
      yield* play.click(button(/^Claude/));
      assert.equal(play.root.query(link(/Which pump|Print a lid/)), undefined);
      assert(play.root.query(Locator.text("Loading sessions…")));
      assert.equal(play.root.query(Locator.text("No sessions match.")), undefined);

      yield* release;
      yield* TestHost.settle;
      assert.equal(play.root.query(Locator.text("Loading sessions…")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a list with older sessions still offers them after a failed refresh",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      yield* hub.keepOlder;
      yield* told("sessions");
      yield* play.expect(button("Show more sessions")).toExist();

      yield* hub.interrupt;
      yield* told("sessions");
      assert(play.root.query(Locator.text("Couldn’t refresh the session list.")));
      assert(play.root.query(button("Show more sessions")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "reading a session stops counting the sessions in the list behind it",
  testEffect(() =>
    Effect.gen(function* () {
      const { hub, follow, pass } = yield* openPage(list);
      const before = hub.requests.length;
      yield* follow(link(/Which pump/));
      yield* pass("30 seconds");

      const tags = hub.requests.slice(before).map(({ tag }) => tag);
      assert(tags.includes("Outline"));
      assert.equal(tags.includes("SessionCounts"), false);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const origins = {
  "a project": {
    search: { project: ProjectId.make(orchard) },
    label: "Back to project",
    tab: "sessions",
  },
  "a project's Usage": {
    search: { project: ProjectId.make(orchard), from: "usage" },
    label: "Back to project",
    tab: "usage",
  },
  "a project's Library": {
    search: { project: ProjectId.make(orchard), from: "library" },
    label: "Back to project",
    tab: "library",
  },
  Usage: { search: { from: "usage" }, label: "Back to Usage", tab: null },
} as const;

for (const [name, { search, label, tab }] of Object.entries(origins)) {
  test(
    `a session opened from ${name} goes back there, even after opening a session it started`,
    testEffect(() =>
      Effect.gen(function* () {
        const { play, follow } = yield* openPage(
          AppRoute.Session({ params: { session: pumpSession }, search }),
        );

        const back = () => play.root.get(link(label)).attrs?.href;

        const expected =
          tab === null
            ? AppRoute.Usage.href()
            : AppRoute.Project.href({ params: { projectId: orchard }, search: { tab } });

        assert.equal(back(), expected);
        yield* follow(link(/^Timeline$/));
        assert.equal(back(), expected);
        yield* follow(link(/^Compare the valves/));
        yield* play.expect(HtmlLocator.role("heading", { name: /Compare the valves/ })).toExist();
        assert.equal(back(), expected);
      }).pipe(Effect.provide(TestHost.layer())),
    ),
  );
}

test(
  "an open session links to its project",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(reader());
      assert.equal(
        play.root.get(link(/^Orchard$/)).attrs?.href,
        AppRoute.Project.href({ params: { projectId: orchard } }),
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open session stays readable when it can't refresh, and Try again catches up",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(reader());
      yield* hub.interrupt;
      yield* told("sessions");
      assert(play.root.query(Locator.text("Couldn’t refresh this session.")));
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();

      yield* hub.recover;
      yield* play.click(button("Try again"));
      yield* play.expect(Locator.text("Couldn’t refresh")).toBeAbsent();
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a reader partway through a session stays there after a refresh fails and recovers",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, told } = yield* openPage(reader());
      yield* play.expect(button("Show more")).toExist();
      yield* hub.interruptOnly("Conversation");
      yield* hub.addEvent;
      yield* told("sessions");
      yield* play.expect(Locator.text("Couldn’t refresh this session.")).toExist();

      yield* hub.recover;
      yield* pass("30 seconds");
      assert.equal(play.root.query(Locator.text("Couldn’t refresh")), undefined);
      assert(play.root.query(button("Show more")));
      assert.equal(play.root.query(Locator.text("It lifts 40 m.")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open session shows that a call failed once its activity says so, even with no new messages",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(reader());
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      assert.equal(play.root.query(button(/1 failed/)), undefined);
      yield* hub.failCall;
      yield* told("sessions");
      yield* play.expect(button(/1 failed/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a reader at the end of a session sees new replies without asking for its outline twice",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(reader(500));
      yield* play.expect(Locator.text("Ordered.")).toExist();
      const before = hub.requests.length;
      yield* hub.addEvent;
      yield* told("sessions");
      yield* play.expect(Locator.text("Later reply 1.")).toExist();

      const tags = hub.requests.slice(before).map(({ tag }) => tag);
      assert.equal(tags.filter((tag) => tag === "Outline").length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "matches that couldn't refresh when a session grew catch up by themselves",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass, told } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* follow(link(/Which pump/));
      yield* hub.interruptOnly("SessionMatches");
      yield* hub.addEvent;
      yield* told("sessions");
      yield* play.expect(Locator.text("Couldn’t refresh this session.")).toExist();

      yield* hub.recover;
      yield* pass("30 seconds");
      assert.equal(play.root.query(Locator.text("Couldn’t refresh")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a first match search that fails offers another try and catches up by itself",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* hub.interruptOnly("SessionMatches");
      yield* follow(link(/Which pump/));
      yield* play.expect(Locator.text("Couldn’t search this session.")).toExist();
      yield* play.expect(button("Try again")).toExist();

      yield* hub.recover;
      yield* pass("30 seconds");
      assert.equal(play.root.query(button("Try again")), undefined);
      assert(play.root.query(button("Next match")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "new replies that couldn't load appear once the hub answers again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, told } = yield* openPage(reader(500));
      yield* hub.interruptConversationFrom(600);
      yield* hub.addEvent;
      yield* told("sessions");
      yield* play.expect(Locator.text("Couldn’t load more of this session.")).toExist();
      yield* play.expect(Locator.text("Ordered.")).toExist();

      yield* hub.recover;
      yield* pass("30 seconds");
      assert(play.root.query(Locator.text("Later reply 1.")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search waits for three characters and says so",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      const before = hub.requests.length;
      yield* play.type(searchBox, "pu ");
      yield* pass("300 millis");
      assert.equal(hub.requests.length, before);
      yield* play.expect(Locator.text("Type at least 3 characters to search.")).toExist();
      yield* play.expect(link(/Print a lid/)).toExist();
      yield* play.expect(Locator.tag("mark")).toBeAbsent();
      yield* play.type(searchBox, "pum");
      yield* pass("300 millis");
      yield* play.expect(link(/Print a lid/)).toBeAbsent();
      assert(play.root.all(Locator.tag("mark")).length > 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting a session opened from Usage returns to the filtered report",
  testEffect(() =>
    Effect.gen(function* () {
      const usage = { range: "week", by: "machine", agent: "codex", measure: "tokens" } as const;

      const route = AppRoute.Session({
        params: { session: pumpSession },
        search: { from: "usage", usage },
      });

      const { play, pass, address } = yield* openPage(route);
      yield* play.click(button("Session options"));
      yield* play.click(button("Delete session…"));
      yield* play.click(button("Delete session"));
      yield* pass("300 millis");
      assert.equal(address(), AppRoute.Usage.href({ search: usage }));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting a session asks first, then returns to a list without it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, address } = yield* openPage(reader());
      yield* play.click(button("Session options"));
      yield* play.click(button("Delete session…"));
      assert.equal(
        hub.requests.some(({ tag }) => tag === "Purge"),
        false,
      );
      yield* play.click(button("Delete session"));
      yield* pass("300 millis");
      assert.equal(address(), "/sessions");
      yield* play.expect(link(/Print a lid/)).toExist();
      yield* play.expect(link(/Which pump/)).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting a session names a copy that arrived while the dialog was open, before deleting both",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, address } = yield* openPage(reader());
      yield* play.click(button("Session options"));
      yield* play.click(button("Delete session…"));
      yield* hub.copyPump;
      yield* play.click(button("Delete session"));
      yield* pass("300 millis");
      assert.equal(address(), `/sessions/${pumpSession}`);
      yield* play.expect(Locator.text("deletes this session and its other copy")).toExist();

      yield* play.click(button("Delete session"));
      yield* pass("300 millis");
      assert.equal(address(), "/sessions");
      yield* play.expect(link(/Which pump/)).toBeAbsent();
      assert.deepEqual(
        hub.requests.flatMap(({ tag, payload }) => (tag === "Purge" ? [payload] : [])),
        [
          { session: pumpSession, otherCopies: 0 },
          { session: pumpSession, otherCopies: 1 },
        ],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session shows what it saved once it has saved something, and leads to each thing and its step",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told, follow, address } = yield* openPage(reader());
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* play.expect(link(/^Saved/)).toBeAbsent();

      const drawing = "3b0c7a52-8a52-4a53-9c1e-5a1f0f5b7d10";
      const warping = "7a1c9a4e-1c43-4a0c-8f0e-1f2b7a3c9d21";
      const at = "2026-09-01T03:10:00.000Z";

      yield* hub.saveFromPump(
        {
          kind: "library",
          item: drawing,
          version: 2,
          versions: 2,
          replaced: true,
          title: "Pump lid",
          at,
          source: { session: pumpSession, from: 502, numbering: 0 },
        },
        {
          kind: "problem",
          project: ProjectId.make(orchard),
          problem: warping,
          title: "The lid warps in PLA",
          at,
          source: { session: valveSession, from: 3, numbering: 0 },
        },
      );
      yield* told("saves");
      yield* follow(link(/^Saved\s*2$/));
      assert.equal(address(), `/sessions/${pumpSession}?view=saved`);

      const hrefs = play.root
        .all(link(/Pump lid|The lid warps in PLA/))
        .map(({ attrs }) => String(attrs?.["href"]));

      assert.deepEqual(hrefs, [
        `/library/${drawing}/versions/2`,
        `/sessions/${pumpSession}?at=502`,
        `/projects/${orchard}?tab=problems&problem=${warping}`,
        `/sessions/${valveSession}?at=3`,
      ]);

      yield* play.click(button(/Order the spare valves/));
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);
      yield* play.expect(Locator.text("Ordered.")).toExist();

      yield* follow(link(/^Saved\s*2$/));
      yield* follow(link("Show in conversation: Pump lid"));
      yield* play.expect(Locator.text("from event 502")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a reader stays in the copy they opened, which links to the latest and back to what only it holds",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told, follow, address } = yield* openPage(reader());
      yield* play.expect(link(/Open the latest copy/)).toBeAbsent();
      yield* hub.copyPump;
      yield* told("sessions");
      assert.equal(address(), `/sessions/${pumpSession}`);
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();

      yield* follow(link(/Open the latest copy/));
      assert.equal(address(), `/sessions/${pumpCopy}`);
      yield* follow(HtmlLocator.role("link", { name: "Fit the spare valve", hidden: true }));
      assert.equal(address(), `/sessions/${pumpSession}?at=500`);

      yield* follow(link(/Open the latest copy/));
      yield* follow(HtmlLocator.role("link", { name: /^Copy up to/, hidden: true }));
      assert.equal(address(), `/sessions/${pumpSession}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session stays open in the list when a later copy takes its place",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told, follow, address } = yield* openPage(list);
      yield* play.click(button(/beneath Which pump/));
      yield* play.expect(link(/Compare the valves/)).toExist();
      yield* hub.copyPump;
      yield* told("sessions");
      yield* play.expect(link(/Compare the valves/)).toExist();
      yield* follow(link(/Which pump/));
      assert.equal(address(), `/sessions/${pumpCopy}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open session disappears after someone deletes it elsewhere",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told, address } = yield* openPage(reader());
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* hub.purge(pumpSession);
      yield* told("sessions");
      yield* play.expect(Locator.text("This session isn’t available")).toExist();
      yield* play.expect(Locator.text("The diaphragm pump.")).toBeAbsent();
      assert.equal(address(), `/sessions/${pumpSession}`);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project filter is kept in the address and reaches the hub",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass, address } = yield* openPage(list);
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Project"));
      yield* play.click(button(/^No project/));
      yield* pass("300 millis");
      assert.equal(address(), "/sessions?projects=" + encodeURIComponent("[null]"));
      const last = hub.requests.findLast(({ tag }) => tag === "Sessions");
      assert.deepEqual(last?.payload, { projects: [null], startedBy: null, order: "active" });
      yield* play.expect(link(/Print a lid/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search in an empty group has no matches and stops announcing that it is searching",
  testEffect(() =>
    Effect.gen(function* () {
      const route = AppRoute.Sessions({ search: { group: emptyGroup, projects: [orchard] } });
      const { play, pass } = yield* openPage(route);
      yield* play.type(searchBox, "pump");
      yield* pass("300 millis");
      yield* play.expect(Locator.text('No sessions match "pump".')).toExist();
      assert.equal(play.root.query(Locator.text("Searching…")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a failed first search stops announcing that it is searching",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, pass } = yield* openPage(list, (opening) => opening.interruptOnly("Sessions"));
      yield* play.type(searchBox, "pump");
      yield* pass("300 millis");
      yield* play.expect(HtmlLocator.role("alert")).toExist();
      assert.equal(play.root.query(Locator.text("Searching…")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "searching after a failed load keeps the page in use while sessions load",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list, (opening) =>
        opening.interruptOnly("Sessions"),
      );

      yield* play.expect(HtmlLocator.role("alert")).toExist();
      yield* hub.recover;
      const answers = yield* hub.hold("Sessions");
      yield* play.type(searchBox, "pump");
      yield* pass("300 millis");
      yield* play.expect(HtmlLocator.role("alert")).toBeAbsent();
      yield* play
        .expect(Locator.text("Searching…").pipe(Locator.inside(HtmlLocator.role("status"))))
        .toExist();
      assert.equal(play.root.query(Locator.attr("data-loading", "page")), undefined);
      yield* answers.release;
      yield* play.expect(link(/Which pump/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const startedByPump = button("1 session beneath Which pump suits the orchard?");
const startedByValves = button("1 session beneath Compare the valves");

test(
  "the list opens a session to show what it started, one level at a time",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list);
      yield* play.expect(link(/Which pump/)).toExist();
      yield* play.expect(link(/Compare the valves/)).toBeAbsent();

      yield* play.click(startedByPump);
      yield* play.expect(link(/Compare the valves/)).toExist();
      yield* play.expect(link(/Check the stock/)).toBeAbsent();

      yield* play.click(startedByValves);
      yield* play.expect(link(/Check the stock/)).toExist();
      assert.equal(play.root.query(button(/beneath Check the stock/)), undefined);

      yield* play.click(startedByPump);
      yield* play.expect(link(/Compare the valves/)).toBeAbsent();
      yield* play.expect(link(/Check the stock/)).toBeAbsent();

      assert.deepEqual(filtersAsked(hub.requests), [
        { startedBy: null, order: "active" },
        { startedBy: pumpSession },
        { startedBy: valveSession },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sessions update at the top and keep their places until the reader returns there",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      const pumpFirst = /Which pump.*Print a lid/s;
      const lidFirst = /Print a lid.*Which pump/s;
      const listedTitles = () => Locator.textOf(play.root.get(HtmlLocator.role("list")));
      assert.match(listedTitles(), pumpFirst);

      yield* hub.continueAt(lidSession, "2026-09-01T05:00:00.000Z");
      yield* told("sessions");

      assert.match(listedTitles(), lidFirst);
      yield* play.expect(button("Show latest")).toBeAbsent();

      yield* play.mounted(watchSessionReading, true);
      yield* hub.continueAt(pumpSession, "2026-09-01T06:00:00.000Z");
      yield* told("sessions");
      assert.match(listedTitles(), lidFirst);

      yield* play.mounted(watchSessionReading, false);
      yield* TestHost.settle;
      assert.match(listedTitles(), pumpFirst);
      yield* play.expect(button("Show latest")).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "closing View options releases a refresh after the pointer has already lifted",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      const titles = () => Locator.textOf(play.root.get(Locator.attr("data-session-rows", "")));
      yield* play.click(button("View options"));
      yield* play.mounted(watchSessionReading, true);
      yield* hub.continueAt(lidSession, "2026-09-01T05:00:00.000Z");
      yield* told("sessions");
      yield* play.mounted(watchSessionReading, false);
      assert.match(titles(), /Which pump.*Print a lid/s);
      yield* play.click(button("Cancel"));
      assert.match(titles(), /Print a lid.*Which pump/s);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "search results follow new activity without moving a row being read",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told, pass } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      const titles = () => Locator.textOf(play.root.get(HtmlLocator.role("list")));

      yield* play.mounted(watchSessionReading, true);
      yield* hub.continueAt(valveSession, "2026-09-01T05:00:00.000Z");
      yield* told("sessions");
      assert.match(titles(), /Which pump.*Compare the valves/s);
      yield* play.mounted(watchSessionReading, false);
      assert.match(titles(), /Compare the valves.*Which pump/s);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "returning to a row while a refresh is pending holds the visible order",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      const titles = () => Locator.textOf(play.root.get(HtmlLocator.role("list")));
      yield* play.mounted(watchSessionReading, true);
      const refresh = yield* hub.hold("Sessions");
      yield* hub.continueAt(lidSession, "2026-09-01T05:00:00.000Z");
      yield* told("sessions");
      yield* play.mounted(watchSessionReading, false);
      yield* play.mounted(watchSessionReading, true);
      yield* refresh.release;
      yield* TestHost.settle;
      assert.match(titles(), /Which pump.*Print a lid/s);
      yield* play.mounted(watchSessionReading, false);
      assert.match(titles(), /Print a lid.*Which pump/s);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "new sessions beneath an expanded row wait while someone reads it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list, (opening) => opening.addLidHelpers(1));
      yield* play.click(button("1 session beneath Print a lid"));
      yield* play.expect(link(/Lid helper 1/)).toExist();

      yield* play.mounted(watchSessionReading, true);
      yield* hub.addLidHelpers(2);
      yield* told("sessions");
      assert.equal(play.root.query(link(/Lid helper 2/)), undefined);
      yield* play.mounted(watchSessionReading, false);
      yield* play.expect(link(/Lid helper 2/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open session's previous and next follow the list it was opened from as others carry on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass } = yield* openPage(list);
      yield* play.mounted(watchSessionReading, true);
      yield* hub.continueAt(lidSession, "2026-09-01T05:00:00.000Z");
      yield* pass("30 seconds");

      yield* follow(link(/Which pump/));
      assert.deepEqual(neighbours(play), ["Next session: Print a lid"]);

      yield* hub.continueAt(lidSession, "2026-09-01T06:00:00.000Z");
      yield* TestHost.setVisible(false);
      yield* pass("30 seconds");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      yield* follow(link("Next session: Print a lid"));
      assert.deepEqual(neighbours(play), ["Previous session: Which pump suits the orchard?"]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an open session's next is the row beneath it when a later page added to its day",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass } = yield* openPage(list, (opening) =>
        Effect.all([
          opening.addLidHelpers(100),
          opening.continueAt(pumpSession, "2026-09-02T04:00:00.000Z"),
          opening.continueAt(lidSession, "2026-09-02T03:00:00.000Z"),
        ]),
      );

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Nest sessions agents started" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;

      yield* play.mounted(watchSessionReading, true);

      for (let helper = 50; helper < 100; helper += 1) {
        yield* hub.continueAt(lidHelper(helper).session, "2026-09-03T03:00:00.000Z");
      }

      yield* hub.continueAt(lidHelper(100).session, "2026-09-02T02:00:00.000Z");
      yield* pass("30 seconds");
      yield* play.click(button("Show more sessions"));
      yield* TestHost.settle;

      const [firstDay] = play.root.all(HtmlLocator.role("list")).map(Locator.textOf);
      assert.match(firstDay ?? "", /Print a lid.*Lid helper 100/s);
      yield* follow(link(/^Print a lid/));

      assert.deepEqual(neighbours(play), [
        "Previous session: Which pump suits the orchard?",
        "Next session: Lid helper 100",
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session opened from a later page keeps its previous and next when it carries on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass } = yield* openPage(list, (opening) =>
        Effect.all([
          opening.addLidHelpers(50),
          opening.continueAt(pumpSession, "2026-08-31T04:00:00.000Z"),
          opening.continueAt(lidSession, "2026-08-31T03:00:00.000Z"),
        ]),
      );

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Nest sessions agents started" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      yield* play.click(button("Show more sessions"));
      yield* TestHost.settle;
      yield* follow(link(/^Print a lid/));

      const beside = ["Previous session: Which pump suits the orchard?"];
      assert.deepEqual(neighbours(play), beside);

      yield* hub.continueAt(lidSession, "2026-09-03T03:00:00.000Z");
      yield* TestHost.setVisible(false);
      yield* pass("30 seconds");
      yield* TestHost.setVisible(true);
      yield* TestHost.settle;
      assert.deepEqual(neighbours(play), beside);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session opened from a project keeps its previous and next while the list refreshes",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(
        AppRoute.Session({ params: { session: pumpSession }, search: { project: orchard } }),
      );

      assert.deepEqual(neighbours(play), ["Next session: Print a lid"]);

      const answers = yield* hub.hold("Sessions");
      const { length } = hub.requests;
      yield* told("sessions");
      assert(hub.requests.slice(length).some(({ tag }) => tag === "Sessions"));
      assert.deepEqual(neighbours(play), ["Next session: Print a lid"]);
      yield* answers.release;
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sessions are grouped by the day they were last active, or started when that's the chosen order",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(list, (opening) =>
        opening.continueAt(lidSession, "2026-09-03T03:30:00.000Z"),
      );

      const days = () =>
        play.root
          .all(HtmlLocator.role("region"))
          .map((day) => Locator.textOf(day).match(/Which pump|Print a lid/g));

      assert.deepEqual(days(), [["Print a lid"], ["Which pump"]]);

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("radio", { name: "Started" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      assert.deepEqual(days(), [["Which pump", "Print a lid"]]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "Reset view is available only while the view differs from the default",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(list);
      const started = HtmlLocator.role("checkbox", { name: "Started" });
      const disabled = () => play.root.get(button("Reset view")).attrs?.["aria-disabled"];

      yield* play.click(button("View options"));
      assert.equal(disabled(), "true");

      yield* play.click(started);
      yield* TestHost.settle;
      assert.notEqual(disabled(), "true");

      yield* play.click(started);
      yield* TestHost.settle;
      assert.equal(disabled(), "true");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the view options list started sessions as rows of their own, and by when sessions started",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Nest sessions agents started" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      yield* play.expect(link(/Compare the valves/)).toExist();
      assert.equal(play.root.query(startedByPump), undefined);

      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("radio", { name: "Started" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      assert.deepEqual(filtersAsked(hub.requests).at(-1), { order: "started" });

      yield* play.type(searchBox, "pump");
      yield* pass("300 millis");
      yield* play.click(button("View options"));
      yield* play.expect(HtmlLocator.role("radio", { name: "Started" })).toExist();
      yield* play.expect(HtmlLocator.role("switch", { name: /Nest sessions/ })).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session opened in the list is still open after reading one beneath it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, follow } = yield* openPage(list);
      yield* play.click(startedByPump);
      yield* follow(link(/Compare the valves/));
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* follow(link(/All sessions/));
      yield* TestHost.settle;
      assert(play.root.query(link(/Compare the valves/)));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter also applies to the sessions beneath another",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(AppRoute.Sessions({ search: { projects: [orchard] } }));
      yield* play.click(startedByPump);
      yield* play.expect(link(/Compare the valves/)).toExist();
      assert.deepEqual(filtersAsked(hub.requests).at(-1), {
        projects: [orchard],
        startedBy: pumpSession,
      });
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search finds a session beneath another and says which one started it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, pass } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(link(/Compare the valves/)).toExist();
      yield* play.expect(Locator.text("Started by Which pump suits the orchard?")).toExist();
      assert.equal(play.root.query(startedByPump), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search that paused before finding anything says how far back it got and goes on from there",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      yield* hub.pauseSearches;
      const before = countsAsked(hub.requests);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      assert.equal(countsAsked(hub.requests), before);
      yield* play.expect(Locator.text('No matches for "sent. order" yet.')).toExist();
      yield* play.expect(Locator.text("Searched back to ")).toExist();

      yield* play
        .expect(Locator.text("Searched back to ").pipe(Locator.inside(HtmlLocator.role("status"))))
        .toExist();

      yield* play.click(button("Search older sessions"));
      yield* play.expect(link(/Compare the valves/)).toExist();
      assert.equal(play.root.query(button("Search older sessions")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "filtering a paused search takes away the earlier results' button until the hub answers",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      yield* hub.pauseSearches;
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(button("Search older sessions")).toExist();

      yield* hub.hold("Sessions");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Provider"));
      yield* play.click(button(/^Claude/));
      assert.equal(play.root.query(button("Search older sessions")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a search that found every session is counted without asking the hub again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      const before = countsAsked(hub.requests);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.expect(Locator.text("2 sessions")).toExist();
      assert.equal(countsAsked(hub.requests), before);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "filtering a search lists its sessions, then counts them, and keeps the last numbers until then",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, pass } = yield* openPage(list);
      yield* play.type(searchBox, "order");
      yield* pass("300 millis");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Project"));
      yield* play.expect(button(/^Orchard ?2$/)).toExist();

      const before = countsAsked(hub.requests);
      const listing = yield* hub.hold("Sessions");
      const counting = yield* hub.hold("SessionCounts");
      yield* play.click(button(/^Orchard/));
      yield* pass("300 millis");
      assert.equal(countsAsked(hub.requests), before);

      yield* listing.release;
      yield* TestHost.settle;
      yield* play.expect(link(/Compare the valves/)).toExist();
      yield* play.expect(Locator.text("2 sessions")).toBeAbsent();
      yield* play.expect(button(/^Orchard ?2$/)).toExist();
      assert.equal(countsAsked(hub.requests), before + 1);
      const asked = hub.requests.findLast(({ tag }) => tag === "SessionCounts");
      assert.deepEqual(asked?.payload, { text: "order" });

      yield* counting.release;
      yield* TestHost.settle;
      yield* play.expect(Locator.text("2 sessions")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filter also hides the sessions it leaves out beneath an open one before the hub answers",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list);
      yield* play.click(button(/beneath Which pump/));
      yield* play.click(button(/beneath Compare the valves/));
      yield* play.expect(link(/Check the stock/)).toExist();

      yield* hub.hold("Sessions");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Provider"));
      yield* play.click(button(/^Codex/));
      assert(play.root.query(link(/Compare the valves/)));
      assert.equal(play.root.query(link(/Check the stock/)), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session with more than fifty beneath it offers the rest, and still shows them after one is deleted",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      yield* hub.addLidHelpers(60);
      yield* told("sessions");
      yield* play.click(button("60 sessions beneath Print a lid"));
      yield* play.expect(link(/Lid helper 50$/)).toExist();
      yield* play.expect(link(/Lid helper 51$/)).toBeAbsent();
      yield* play.expect(Locator.text("50 of 60")).toExist();

      yield* play.click(button("Show more sessions"));
      yield* play.expect(link(/Lid helper 60$/)).toExist();
      assert.equal(play.root.query(button("Show more sessions")), undefined);

      yield* hub.purge(lidHelper(3).session);
      yield* told("sessions");
      yield* play.expect(link(/Lid helper 3$/)).toBeAbsent();
      yield* play.expect(link(/Lid helper 60$/)).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a refused next page hides only the sessions beneath that one, through reopening and a retry",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      const nested = link(/Lid helper 50$/);
      const toggle = button("60 sessions beneath Print a lid");
      yield* hub.addLidHelpers(60);
      yield* told("sessions");
      yield* play.click(toggle);
      yield* play.expect(nested).toExist();

      yield* hub.refuse;
      yield* play.click(button("Show more sessions"));
      assert(play.root.query(Locator.text("Couldn’t load sessions.")));
      assert.equal(play.root.query(nested), undefined);
      assert(play.root.query(link(/Print a lid/)));

      const answers = yield* hub.hold("Sessions");
      yield* play.click(toggle);
      yield* play.click(toggle);
      assert.equal(play.root.query(nested), undefined);
      yield* hub.recover;
      yield* play.click(button("Try again"));
      assert.equal(play.root.query(nested), undefined);
      yield* answers.release;
      yield* TestHost.settle;
      assert(play.root.query(nested));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "every session loaded beneath another is still there after reading one of them for a while",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass, told } = yield* openPage(list);
      yield* hub.addLidHelpers(60);
      yield* told("sessions");
      yield* play.click(button("60 sessions beneath Print a lid"));
      yield* play.click(button("Show more sessions"));
      yield* play.expect(link(/Lid helper 60$/)).toExist();

      yield* follow(link(/Which pump/));
      yield* pass("20 minutes");
      const answers = yield* hub.hold("Sessions");
      yield* follow(link(/All sessions/));
      assert(play.root.query(link(/Lid helper 60$/)));
      yield* answers.release;
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sessions that are all loaded don't offer more while they refresh",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list);
      yield* play.click(startedByPump);
      yield* play.expect(link(/Compare the valves/)).toExist();

      yield* hub.purge(lidSession);
      const answers = yield* hub.hold("Sessions");
      const { length } = hub.requests;
      yield* told("sessions");
      assert(hub.requests.slice(length).some(({ tag }) => tag === "Sessions"));
      assert(play.root.query(link(/Compare the valves/)));
      assert.equal(play.root.query(button("Show more sessions")), undefined);
      yield* answers.release;
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "deleting a session keeps every page that was loaded, and drops its row even when newer sessions pushed it past the last page",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, told } = yield* openPage(list, (opening) => opening.addLidHelpers(120));
      yield* play.click(button("View options"));
      yield* play.click(HtmlLocator.role("switch", { name: "Nest sessions agents started" }));
      yield* play.click(button("Apply"));
      yield* TestHost.settle;
      yield* play.click(button("Show more sessions"));
      yield* TestHost.settle;

      yield* play.mounted(watchSessionReading, true);
      const shown = () => play.root.all(link(/Lid helper \d+$/)).map(Locator.textOf);
      const before = shown().map((text) => Number(/Lid helper (\d+)/u.exec(text)?.[1]));
      const [first = 0, last = 0] = [before[0], before.at(-1)];
      const helper = (index: number) => link(lidHelper(index).title ?? "");
      assert(before.length > 60);

      yield* hub.purge(lidHelper(first).session);
      yield* told("sessions");
      yield* play.expect(helper(first)).toBeAbsent();
      yield* play.expect(helper(last)).toExist();

      yield* hub.continueAt(lidHelper(119).session, "2026-09-03T03:00:00.000Z");
      yield* hub.continueAt(lidHelper(120).session, "2026-09-03T03:00:00.000Z");
      yield* told("sessions");
      yield* play.expect(helper(last)).toExist();
      yield* hub.purge(lidHelper(last).session);
      yield* told("sessions");
      yield* play.expect(helper(last)).toBeAbsent();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "sessions beneath another that couldn't load can be tried again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub } = yield* openPage(list);
      yield* hub.interrupt;
      yield* play.click(startedByPump);
      yield* play.expect(Locator.text("Couldn’t load sessions.")).toExist();

      yield* hub.recover;
      yield* play.click(button("Try again"));
      yield* TestHost.settle;
      assert(play.root.query(link(/Compare the valves/)));
      assert.equal(play.root.query(Locator.text("Couldn’t load sessions.")), undefined);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a session's page links to the prompt that started it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, go } = yield* openPage(
        AppRoute.Session({ params: { session: valveSession }, search: {} }),
      );

      assert.equal(
        play.root.get(link(/^Started by Which pump suits the orchard\?$/)).attrs?.href,
        `/sessions/${pumpSession}?at=500`,
      );

      yield* go(`/sessions/${lidSession}`);

      yield* play
        .expect(Locator.text("Started by another agent. FleetFrog can’t tell which session."))
        .toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a prompt another session sent names its agent and links to that session",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(reader(500), (hub) => hub.sendFrom(stockSession));
      yield* play.expect(heading("From Claude")).toExist();

      assert.equal(
        play.root.get(link(/^Check the stock$/)).attrs?.href,
        `/sessions/${stockSession}`,
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a prompt from the session that started this one is named without a second link to it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(
        AppRoute.Session({ params: { session: valveSession }, search: { at: 500 } }),
        (hub) => hub.sendFrom(pumpSession),
      );

      yield* play.expect(heading("From Codex")).toExist();
      yield* play.expect(link(/^Started by Which pump suits the orchard\?$/)).toExist();
      assert.equal(play.root.all(link(/^Which pump suits the orchard\?$/)).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a note an agent wrote between its steps can be copied, as its last reply can",
  testEffect(() =>
    Effect.gen(function* () {
      const { play } = yield* openPage(reader(4));
      yield* play.expect(Locator.text("The diaphragm pump.")).toExist();
      yield* play.expect(Locator.text("It lifts 40 m.")).toExist();
      const { written } = yield* clipboard;
      yield* play.click(button("Copy note"));
      yield* TestHost.settle;
      assert.deepEqual(written, ["The **diaphragm** pump."]);
      assert.equal(play.root.all(button("Copy reply")).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a project search opens the successful command at its timeline step",
  testEffect(() =>
    Effect.gen(function* () {
      const tab = AppRoute.Project({
        params: { projectId: ProjectId.make(orchard) },
        search: { tab: "sessions" },
      });

      const { play, hub, follow, pass, address } = yield* openPage(tab);
      const [prompt] = orderedValves.runs;
      assert(prompt);
      yield* Ref.set(hub.steps, {
        ...orderedValves,
        runs: [{ ...prompt, steps: [ran(501, [10, 30], "pnpm test valves")] }],
      });
      const command = yield* hub.hold("LastSuccessfulCommand");
      yield* hub.pauseSearches;
      yield* play.type(searchBox, "spare valves");
      yield* pass("300 millis");
      yield* play.click(button("Search older sessions"));
      yield* play.expect(link(/Which pump/)).toExist();
      yield* play.expect(link(/pnpm test valves/)).toBeAbsent();
      yield* command.release;
      yield* TestHost.settle;
      yield* follow(link(/pnpm test valves/));
      yield* play.expect(HtmlLocator.role("region", { name: "Step contents" })).toExist();
      assert(address()?.includes("step=tool-501"));
      assert(!address()?.includes("spare"));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a filtered word search counts the list without mixing in exact hits elsewhere",
  testEffect(() =>
    Effect.gen(function* () {
      const machines = [MachineId.make(studio)];
      const { play, pass, hub } = yield* openPage(AppRoute.Sessions({ search: { machines } }));
      const initial = countsAsked(hub.requests);
      yield* play.type(searchBox, "order sent.");
      yield* pass("300 millis");
      assert.equal(countsAsked(hub.requests), initial);
      yield* play.expect(Locator.text("2 sessions")).toExist();
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an exact phrase keeps providers available for a narrower word search",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, pass } = yield* openPage(list);
      yield* play.type(searchBox, "sent. order");
      yield* pass("300 millis");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Provider"));
      assert(play.root.query(button("Pi")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "changing an exact hit to separate words uses the new hit's position and length",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, hub, follow, pass } = yield* openPage(list);
      yield* play.type(searchBox, "Order");
      yield* pass("300 millis");
      yield* follow(link(/Which pump/));
      yield* Ref.set(hub.matches, [{ ordinal: 502, offset: 15, length: 4 }]);
      yield* play.type(readerSearch, "from Order");
      yield* pass("300 millis");
      yield* play.expect(Locator.text("Match 1 of 1")).toExist();
      assert.equal(Locator.textOf(play.root.get(Locator.tag("mark"))), "from");
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a title that matched separate words highlights each word",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, pass } = yield* openPage(list);
      yield* play.type(searchBox, "orchard pump");
      yield* pass("300 millis");
      assert.deepEqual(
        play.root.all(Locator.tag("mark")).map((mark) => Locator.textOf(mark)),
        ["pump", "orchard"],
      );
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a word search offers machines with matches even after collection stops, without counts",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, pass } = yield* openPage(list);
      yield* play.type(searchBox, "orchard pump");
      yield* pass("300 millis");
      yield* play.click(button(/^Filters/));
      yield* play.click(button("Machine"));
      assert(play.root.query(button("Server")));
      assert(play.root.query(button("Studio")));
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
