import { Effect, Option, Result, Schema, Semaphore, Stream } from "effect";
import { Mount } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { PageMessage, type PageChange } from "@fleetfrog/protocol/library/pageStorage";
import { PageTarget } from "@fleetfrog/protocol/library/savedPage";

const decode = Schema.decodeUnknownResult(PageMessage, { onExcessProperty: "error" });

const queues = new Map<string, ReturnType<typeof makeQueue>>();

export function makeQueue(
  key: string,
  { owner, item }: typeof PageTarget.Type,
  events: EventTarget,
) {
  const ordered = Semaphore.makeUnsafe(1);
  const pending = Semaphore.makeUnsafe(64);
  let users = 0;
  let lastSave = 0;
  let lastSet: { change: PageChange } | undefined;

  const retain = () => {
    users++;
  };

  const release = () => {
    if (--users === 0) {
      queues.delete(key);
    }
  };

  const receive = Effect.fnUntraced(function* (
    change: (typeof PageMessage.Type)["change"],
    reply: MessagePort | undefined,
  ) {
    if (change._tag === "Full") {
      return "Full" as const;
    }

    if (change._tag === "Open") {
      lastSet = undefined;

      return yield* ordered.withPermit(
        Effect.sync(() => {
          reply?.postMessage(change.started < lastSave ? "reload" : "ready", []);
          reply?.close();

          return "Saved" as const;
        }),
      );
    }

    if (
      change._tag === "Set" &&
      lastSet?.change._tag === "Set" &&
      lastSet.change.key === change.key
    ) {
      lastSet.change = change;

      return "Saved" as const;
    }

    const api = yield* Effect.serviceOption(OwnerClient);

    if (Option.isNone(api)) {
      return "Failed" as const;
    }

    const warn = (event: Event) => event.preventDefault();
    const job = { change };

    const saved = yield* api.value
      .writeQueued(owner, (connect) =>
        Effect.acquireUseRelease(
          Effect.sync(() => {
            retain();
            lastSet = change._tag === "Set" ? job : undefined;
            events.addEventListener("beforeunload", warn);
          }),
          () =>
            ordered.withPermit(
              Effect.gen(function* () {
                if (lastSet === job) {
                  lastSet = undefined;
                }

                const { request } = yield* connect;

                const accepted = yield* request((client) =>
                  client("SavePageStorage", { item, change: job.change }),
                );

                if (!accepted) {
                  return yield* new InvalidSelection();
                }

                lastSave = performance.timeOrigin + performance.now();

                return "Saved" as const;
              }),
            ),
          () =>
            Effect.sync(() => {
              events.removeEventListener("beforeunload", warn);
              release();
            }),
        ),
      )
      .pipe(pending.withPermitsIfAvailable(1));

    return Option.getOrElse(saved, () => "Failed" as const);
  });

  return { receive, retain, release };
}

function changes(frame: HTMLIFrameElement, target: typeof PageTarget.Type) {
  const key = target.owner + "/" + target.item;
  const queue = queues.get(key) ?? makeQueue(key, target, window);
  queues.set(key, queue);
  queue.retain();

  return Stream.fromEventListener<MessageEvent<unknown>>(window, "message").pipe(
    Stream.filter((event) => event.source === frame.contentWindow && event.origin === "null"),
    Stream.filterMap(({ data, ports }) =>
      Result.map(decode(data), (message) => ({ ...message, reply: ports[0] })),
    ),
    Stream.filter((message) => message.item === target.item),
    Stream.mapEffect(
      ({ change, reply }) =>
        queue.receive(change, reply).pipe(
          Effect.catchTag("InvalidSelection", () => Effect.succeed("Full" as const)),
          Effect.orElseSucceed(() => "Failed" as const),
        ),
      { concurrency: "unbounded", unordered: true },
    ),
    Stream.filter((result) => result !== "Saved"),
    Stream.ensuring(Effect.sync(queue.release)),
  );
}

export const watchFrame = Mount.makeStream(
  "WatchFrame",
  { args: { storage: Schema.NullOr(PageTarget) } },
  (frame: HTMLIFrameElement, { storage }) => {
    const blocked = Stream.fromEventListener<SecurityPolicyViolationEvent>(
      frame.ownerDocument,
      "securitypolicyviolation",
    ).pipe(
      Stream.filter(({ effectiveDirective }) => effectiveDirective === "frame-src"),
      Stream.map(() => "Blocked" as const),
    );

    return storage ? Stream.merge(blocked, changes(frame, storage)) : blocked;
  },
);
