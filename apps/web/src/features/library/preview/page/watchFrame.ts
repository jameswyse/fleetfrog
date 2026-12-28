import { Effect, Option, Result, Schema, Semaphore, Stream } from "effect";
import { Mount } from "effect/ui";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { InvalidSelection } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { PageMessage, type PageChange } from "@fleetfrog/protocol/library/pageStorage";
import { PageTarget } from "@fleetfrog/protocol/library/savedPage";

const decode = Schema.decodeUnknownResult(PageMessage, { onExcessProperty: "error" });

function changes(frame: HTMLIFrameElement, { owner, item }: typeof PageTarget.Type) {
  const ordered = Semaphore.makeUnsafe(1);
  const pending = Semaphore.makeUnsafe(64);

  const save = Effect.fnUntraced(function* (change: PageChange) {
    const api = yield* Effect.serviceOption(OwnerClient);

    if (Option.isNone(api)) {
      return "Failed" as const;
    }

    const warn = (event: BeforeUnloadEvent) => event.preventDefault();

    return yield* api.value.write(owner, ({ request }) =>
      Effect.acquireUseRelease(
        Effect.sync(() => window.addEventListener("beforeunload", warn)),
        () =>
          ordered.withPermit(
            Effect.gen(function* () {
              const saved = yield* request((client) => client("SavePageStorage", { item, change }));

              if (!saved) {
                return yield* new InvalidSelection();
              }

              return "Saved" as const;
            }),
          ),
        () => Effect.sync(() => window.removeEventListener("beforeunload", warn)),
      ),
    );
  });

  const receive = (change: (typeof PageMessage.Type)["change"], reply: MessagePort | undefined) => {
    if (change._tag === "Full") {
      return Effect.succeed("Full" as const);
    }

    if (change._tag !== "Reload") {
      return save(change);
    }

    return ordered.withPermit(
      Effect.sync(() => {
        reply?.postMessage("reload", []);

        reply?.close();

        return "Saved" as const;
      }),
    );
  };

  return Stream.fromEventListener<MessageEvent<unknown>>(window, "message").pipe(
    Stream.filter((event) => event.source === frame.contentWindow && event.origin === "null"),
    Stream.filterMap(({ data, ports }) =>
      Result.map(decode(data), (message) => ({ ...message, reply: ports[0] })),
    ),
    Stream.filter((message) => message.item === item),
    Stream.mapEffect(
      ({ change, reply }) =>
        receive(change, reply).pipe(
          pending.withPermitsIfAvailable(1),
          Effect.match({
            onSuccess: (result) => Option.getOrElse(result, () => "Failed" as const),
            onFailure: (error) =>
              error._tag === "InvalidSelection" ? ("Full" as const) : ("Failed" as const),
          }),
        ),
      { concurrency: "unbounded", unordered: true },
    ),
    Stream.filter((result) => result !== "Saved"),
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
