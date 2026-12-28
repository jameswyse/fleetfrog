import { Effect, Option, Queue, Schema, Semaphore, Stream } from "effect";
import { Mount } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";
import {
  OpenPageStorage,
  type PageChange,
  PageStorageMessage,
} from "@fleetfrog/protocol/library/pageStorage";
import { PageTarget } from "@fleetfrog/protocol/library/savedPage";

const decodeOpen = Schema.decodeUnknownOption(OpenPageStorage, { onExcessProperty: "error" });
const decodeChange = Schema.decodeUnknownOption(PageStorageMessage, { onExcessProperty: "error" });

type FrameMessage =
  | typeof PageStorageMessage.Type
  | { readonly _tag: "Open"; readonly port: MessagePort; readonly revision: number };

const queues = new Map<string, ReturnType<typeof makeQueue>>();

export function makeQueue(
  key: string,
  { owner, item }: typeof PageTarget.Type,
  events: EventTarget,
) {
  const ordered = Semaphore.makeUnsafe(1);
  const pending = Semaphore.makeUnsafe(64);
  let users = 0;
  let latestRevision = 0;
  let lastSet: { change: PageChange } | undefined;

  const retain = () => {
    users++;
  };

  const release = () => {
    if (--users === 0) {
      queues.delete(key);
    }
  };

  const receive = Effect.fnUntraced(function* (change: FrameMessage) {
    if (change._tag === "Full") {
      return "Full" as const;
    }

    if (change._tag === "Open") {
      lastSet = undefined;

      return yield* ordered.withPermit(
        Effect.sync(() => {
          change.port.postMessage(change.revision < latestRevision ? "reload" : "ready", []);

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

                const revision = yield* request((client) =>
                  client("SavePageStorage", { item, change: job.change }),
                );

                if (revision === null) {
                  return yield* new InvalidSelection();
                }

                latestRevision = revision;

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

const frameMessages = (frame: HTMLIFrameElement, item: string) =>
  Stream.callback<FrameMessage>((messages) => {
    let active: MessagePort | undefined;

    const open = (event: MessageEvent<unknown>) => {
      if (!event.source || event.source !== frame.contentWindow || event.origin !== "null") {
        return;
      }

      const request = decodeOpen(event.data);
      const [port] = event.ports;

      if (
        !port ||
        event.ports.length !== 1 ||
        Option.isNone(request) ||
        request.value.item !== item
      ) {
        return;
      }

      active?.close();
      active = port;

      port.addEventListener("message", ({ data }: MessageEvent<unknown>) => {
        const change = decodeChange(data);

        if (Option.isSome(change)) {
          Queue.offerUnsafe(messages, change.value);
        }
      });
      port.start();
      Queue.offerUnsafe(messages, { _tag: "Open", port, revision: request.value.revision });
    };

    return Effect.acquireRelease(
      Effect.sync(() => window.addEventListener("message", open)),
      () =>
        Effect.sync(() => {
          window.removeEventListener("message", open);
          active?.close();
        }),
    );
  });

function changes(frame: HTMLIFrameElement, target: typeof PageTarget.Type) {
  const key = target.owner + "/" + target.item;
  const queue = queues.get(key) ?? makeQueue(key, target, window);
  queues.set(key, queue);
  queue.retain();

  return frameMessages(frame, target.item).pipe(
    Stream.mapEffect(
      (change) =>
        queue.receive(change).pipe(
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
