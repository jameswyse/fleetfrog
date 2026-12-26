import { Effect, Latch, Layer, Queue, Ref, Stream } from "effect";
import { HttpClient, HttpClientResponse } from "effect/http";
import { HtmlLocator, HtmlPlay } from "effect/ui/html/testing";
import { Locator, TestHost } from "effect/ui/testing";
import { assert, test } from "ubqtest";

import { SavedPage } from "@fleetfrog/protocol/library/savedPage";
import { testEffect } from "@fleetfrog/testing/effectTest";

import { measureHeight } from "../library/preview/measureHeight.ts";
import { ChatHost, HostRefused, HostUpdate } from "./ChatHost.ts";
import { ChatViewer } from "./ChatViewer.ts";

const item = "c1f9f1a2-51a5-4f0e-8f0c-000000000001";
const link = `https://hub.example.test/library/${item}/versions/2`;
const first = "https://hub.example.test/library-downloads/first";
const second = "https://hub.example.test/library-downloads/second";

const visible = { item, version: 2, title: "Pump report", kind: "document", link };

const textFile = (path: string) => ({ path, size: 24, mediaType: "text/plain", missing: false });

const filesAt = (address: string) => ({
  address,
  lead: textFile("costs.txt"),
  files: [textFile("costs.txt"), textFile("order.txt"), textFile("pumps.txt")],
  fileCount: 3,
});

const directResult = {
  content: [{ type: "text", text: JSON.stringify(visible) }],
  structuredContent: visible,
  _meta: { "fleetfrog.dev/library-files": filesAt(first) },
};

const executorResult = {
  content: [{ type: "text", text: JSON.stringify(visible) }],
  structuredContent: visible,
};

const pageWithScripts = SavedPage.cases.Page.make({
  address: "/library-pages/report.html",
  scripts: "off",
});

const openedAgain = { structuredContent: filesAt(second) };

const inline = (tool: string | null) =>
  HostUpdate.ChangedHost({ tool, filled: false, canFill: true });

const openChat = Effect.fnUntraced(function* ({
  answers = {},
  readable = [first, second],
  pagesOpen = true,
}: {
  readonly answers?: Readonly<Record<string, typeof openedAgain>>;
  readonly readable?: ReadonlyArray<string>;
  readonly pagesOpen?: boolean;
}) {
  const updates = yield* Queue.unbounded<HostUpdate>();
  const calls = yield* Ref.make<ReadonlyArray<unknown>>([]);
  const heights = yield* Ref.make<ReadonlyArray<number>>([]);
  const answering = yield* Latch.make(true);

  const host = ChatHost.of({
    updates: Stream.fromQueue(updates),
    callTool: Effect.fnUntraced(function* (name, input) {
      yield* Ref.update(calls, (made) => [...made, { name, ...input }]);
      yield* answering.await;

      return name in answers ? answers[name] : yield* new HostRefused();
    }),
    fillScreen: Effect.fnUntraced(function* (filled) {
      yield* Ref.update(calls, (made) => [...made, { filled }]);
      yield* Queue.offer(updates, HostUpdate.ChangedHost({ tool: null, filled, canFill: true }));
    }),
    setHeight: (height) => Ref.update(heights, (sent) => [...sent, height]),
    growTo: () => Effect.void,
  });

  const files = HttpClient.make((request, url) => {
    if (url.searchParams.has("page")) {
      return Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          pagesOpen
            ? Response.json(pageWithScripts)
            : new Response("No such file.", { status: 404 }),
        ),
      );
    }

    const found = readable.some((address) => url.href.startsWith(`${address}/`));

    return Effect.succeed(
      HttpClientResponse.fromWeb(
        request,
        found
          ? new Response(`Read from ${url.pathname}`)
          : new Response("No such file.", { status: 404 }),
      ),
    );
  });

  const context = yield* Layer.build(
    Layer.merge(Layer.succeed(ChatHost, host), Layer.succeed(HttpClient.HttpClient, files)),
  );

  const play = yield* HtmlPlay.make(ChatViewer, {}).pipe(Effect.provide(context));

  const send = Effect.fnUntraced(function* (...sent: ReadonlyArray<HostUpdate>) {
    yield* Queue.offerAll(updates, sent);
    yield* TestHost.settle;
  });

  return { play, send, answering, calls: Ref.get(calls), heights: Ref.get(heights) };
});

const gave = (result: unknown) => HostUpdate.GaveResult({ result });
const button = (name: string) => HtmlLocator.role("button", { name });
const itemLink = HtmlLocator.role("link", { name: "Open in FleetFrog" });

test(
  "an item opens from the address beside its result, and its files are a step apart",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({});
      yield* send(inline("library-display"), gave(directResult));

      yield* play.expect(Locator.text("Read from /library-downloads/first/costs.txt")).toExist();
      yield* play.expect(Locator.text("Version 2 · 1 of 3 · costs.txt")).toExist();
      yield* play.expect(itemLink).toHaveAttribute("href", link);

      yield* play.click(button("Previous file"));
      yield* play.expect(Locator.text("Read from /library-downloads/first/pumps.txt")).toExist();
      yield* play.click(button("Next file"));
      yield* play.click(button("Next file"));
      yield* play.expect(Locator.text("Version 2 · 2 of 3 · order.txt")).toExist();
      assert.deepEqual(yield* calls, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an earlier Executor result asks for files with the current tool and the original prefix",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({
        answers: { "fleetfrog.library-display-files": openedAgain },
      });

      yield* send(inline("fleetfrog.library-show"), gave(executorResult));

      yield* play.expect(Locator.text("Read from /library-downloads/second/costs.txt")).toExist();
      assert.deepEqual(yield* calls, [
        { name: "fleetfrog.library-display-files", item, version: 2 },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a page that learns its tool's name late asks again with it",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({
        answers: { "fleetfrog.library-display-files": openedAgain },
      });

      yield* send(inline(null), gave(executorResult));
      yield* play.expect(Locator.text("Pump report")).toExist();
      yield* play.expect(itemLink).toHaveAttribute("href", link);
      yield* play.expect(button("Try again")).toExist();

      yield* send(inline("fleetfrog.library-display"));
      yield* play.expect(Locator.text("Read from /library-downloads/second/costs.txt")).toExist();
      assert.deepEqual(yield* calls, [
        { name: "library-display-files", item, version: 2 },
        { name: "fleetfrog.library-display-files", item, version: 2 },
      ]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file whose address stopped working opens from a new one",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({
        answers: { "library-display-files": openedAgain },
        readable: [second],
      });

      yield* send(inline("library-display"), gave(directResult));
      yield* play.expect(Locator.text("Read from /library-downloads/second/costs.txt")).toExist();
      assert.equal((yield* calls).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file chosen while a new address is on its way opens from that address",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, answering, calls } = yield* openChat({
        answers: { "library-display-files": openedAgain },
        readable: [second],
      });

      yield* answering.close;
      yield* send(inline("library-display"), gave(directResult));
      yield* play.click(button("Next file"));
      yield* answering.open;
      yield* TestHost.settle;

      yield* play.expect(Locator.text("Read from /library-downloads/second/order.txt")).toExist();
      assert.equal((yield* calls).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file that never opens is asked for once more, then only when the person tries again",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({
        answers: { "library-display-files": openedAgain },
        readable: [],
      });

      yield* send(inline("library-display"), gave(directResult));
      yield* play.expect(button("Try again")).toExist();
      yield* play.expect(itemLink).toExist();
      assert.equal((yield* calls).length, 1);

      yield* play.click(button("Try again"));
      yield* play.expect(button("Try again")).toExist();
      assert.equal((yield* calls).length, 2);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a file opens from its first address again when the hub is back and the agent has stopped",
  testEffect(() =>
    Effect.gen(function* () {
      const readable: Array<string> = [];
      const { play, send, calls } = yield* openChat({ readable });
      yield* send(inline("library-display"), gave(directResult));
      yield* play.expect(button("Try again")).toExist();

      readable.push(first);
      yield* play.click(button("Try again"));
      yield* play.expect(Locator.text("Read from /library-downloads/first/costs.txt")).toExist();
      assert.equal((yield* calls).length, 1);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a result this viewer doesn't understand still gives the title and link",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({});
      const later = { title: "Pump tour", link, scenes: [{ name: "Shed" }] };
      yield* send(inline("library-display"), gave({ structuredContent: later }));

      yield* play.expect(Locator.text("Pump tour")).toExist();
      yield* play.expect(itemLink).toHaveAttribute("href", link);
      assert.deepEqual(yield* calls, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "an item the hub refuses to show gives its reason",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({});
      const refusal = { reason: "LibraryItemMissing", message: "That item isn’t in the Library." };

      yield* send(
        inline("library-display"),
        gave({ isError: true, content: [{ type: "text", text: JSON.stringify(refusal) }] }),
      );

      yield* play.expect(Locator.text("That item isn’t in the Library.")).toExist();
      assert.deepEqual(yield* calls, []);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the item fills the screen and goes back",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, calls } = yield* openChat({});
      yield* send(inline("library-display"), gave(directResult));
      yield* play.click(button("Fill the screen"));
      yield* play.click(button("Leave full screen"));
      yield* play.expect(button("Fill the screen")).toExist();
      assert.deepEqual(yield* calls, [{ filled: true }, { filled: false }]);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

const oneFile = {
  ...directResult,
  _meta: {
    "fleetfrog.dev/library-files": {
      ...filesAt(first),
      files: [textFile("costs.txt")],
      fileCount: 1,
    },
  },
};

const webPage = { ...textFile("report.html"), mediaType: "text/html" };

const webPageResult = {
  ...directResult,
  _meta: {
    "fleetfrog.dev/library-files": {
      address: first,
      lead: webPage,
      files: [webPage],
      fileCount: 1,
    },
  },
};

test(
  "a web page opens from the hub at the tallest height, with no way to turn its scripts on",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send, heights } = yield* openChat({});
      yield* send(inline("library-display"), gave(webPageResult));

      const frame = Locator.tag("iframe");
      const { attrs } = play.root.get(frame);
      assert.equal(attrs?.src, "https://hub.example.test/library-pages/report.html");
      assert.equal(attrs?.sandbox, "");
      yield* play.fire(frame, "load", {});
      assert.deepEqual(yield* heights, [480]);

      yield* play.expect(Locator.text("Scripts don’t run in chats.")).toExist();
      assert.equal(play.root.all(button("Enable scripts")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "the source of a web page still opens when the page doesn't",
  testEffect(() =>
    Effect.gen(function* () {
      const { play, send } = yield* openChat({
        answers: {
          "library-display-files": {
            structuredContent: { ...webPageResult._meta["fleetfrog.dev/library-files"] },
          },
        },
        pagesOpen: false,
      });

      yield* send(inline("library-display"), gave(webPageResult));
      yield* play.expect(button("Try again")).toExist();
      yield* play.click(button("Show the source"));
      yield* play.expect(Locator.text("Read from /library-downloads/first/report.html")).toExist();
      assert.equal(play.root.all(button("Try again")).length, 0);
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);

test(
  "a document gets the height it needs, up to 480 pixels",
  testEffect(() =>
    Effect.gen(function* () {
      for (const [content, height] of [
        [100, 144],
        [900, 480],
      ] as const) {
        const { play, send, heights } = yield* openChat({});
        yield* send(inline("library-display"), gave(oneFile));
        yield* play.mounted(measureHeight, content);
        assert.deepEqual(yield* heights, [height]);
      }
    }).pipe(Effect.provide(TestHost.layer())),
  ),
);
