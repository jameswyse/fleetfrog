import { Effect, Layer, Option, Queue, Schema, Stream } from "effect";

import { ChatHost, HostRefused, HostUpdate } from "./ChatHost.ts";

const decodeMessage = Schema.decodeUnknownOption(
  Schema.Struct({
    jsonrpc: Schema.Literal("2.0"),
    id: Schema.optional(Schema.Union([Schema.String, Schema.Finite])),
    method: Schema.optional(Schema.String),
    params: Schema.optional(Schema.Unknown),
    result: Schema.optional(Schema.Unknown),
  }),
);

const HostContext = Schema.Struct({
  theme: Schema.optional(Schema.String),
  displayMode: Schema.optional(Schema.String),
  availableDisplayModes: Schema.optional(Schema.Array(Schema.String)),
  safeAreaInsets: Schema.optional(
    Schema.Struct({
      top: Schema.Finite,
      right: Schema.Finite,
      bottom: Schema.Finite,
      left: Schema.Finite,
    }),
  ),
  toolInfo: Schema.optional(
    Schema.Struct({ tool: Schema.optional(Schema.Struct({ name: Schema.String })) }),
  ),
});
type HostContext = typeof HostContext.Type;

const decodeContext = Schema.decodeUnknownOption(HostContext);

const decodeStarted = Schema.decodeUnknownOption(
  Schema.Struct({
    hostContext: HostContext,
    hostCapabilities: Schema.optional(
      Schema.Struct({ openLinks: Schema.optional(Schema.Unknown) }),
    ),
  }),
);

const decodeMode = Schema.decodeUnknownOption(Schema.Struct({ mode: Schema.String }));

const smallestHeight = 320;
const unknownMethod = { code: -32_601, message: "Method not found" };

type Answer = Effect.Effect<unknown, HostRefused>;

interface Posted {
  readonly id?: string | number;
  readonly method?: string;
  readonly params?: Schema.JsonObject;
  readonly result?: Schema.JsonObject;
  readonly error?: typeof unknownMethod;
}

export const mcpAppHost = Layer.effect(
  ChatHost,
  Effect.gen(function* () {
    const updates = yield* Queue.unbounded<HostUpdate>();
    const answers = new Map<string | number, (answer: Answer) => void>();
    const view = globalThis.window;
    const { document: page, parent } = view;
    let context: HostContext = {};
    let opensLinks = false;
    let sent = 0;
    let height = 0;

    const post = (message: Posted) => parent.postMessage({ jsonrpc: "2.0", ...message }, "*");

    const request = (method: string, params: Schema.JsonObject) =>
      Effect.callback<unknown, HostRefused>((resume) => {
        sent += 1;
        const id = sent;
        answers.set(id, resume);
        post({ id, method, params });

        return Effect.sync(() => answers.delete(id));
      });

    const sendHeight = () => {
      if (height > 0 && context.displayMode !== "fullscreen") {
        post({ method: "ui/notifications/size-changed", params: { height } });
      }
    };

    const changeHeight = (wanted: number) => {
      height = wanted;
      sendHeight();
    };

    const follow = (changed: HostContext) => {
      context = { ...context, ...changed };
      const { theme, displayMode, availableDisplayModes = [], safeAreaInsets, toolInfo } = context;

      if (theme === "light" || theme === "dark") {
        page.documentElement.dataset.colorScheme = theme;
      }

      if (safeAreaInsets !== undefined) {
        const { top, right, bottom, left } = safeAreaInsets;
        page.body.style.padding = [top, right, bottom, left].map((side) => `${side}px`).join(" ");
      }

      Queue.offerUnsafe(
        updates,
        HostUpdate.ChangedHost({
          tool: toolInfo?.tool?.name ?? null,
          filled: displayMode === "fullscreen",
          canFill: availableDisplayModes.includes("fullscreen"),
        }),
      );
      sendHeight();
    };

    const notified = (method: string, params: unknown) => {
      switch (method) {
        case "ui/notifications/tool-result":
          Queue.offerUnsafe(updates, HostUpdate.GaveResult({ result: params }));
          break;
        case "ui/notifications/tool-cancelled":
          Queue.offerUnsafe(updates, HostUpdate.StoppedTool());
          break;
        case "ui/notifications/host-context-changed":
          follow(Option.getOrElse(decodeContext(params), () => ({})));
          break;
        default:
      }
    };

    const receive = ({ source, data }: MessageEvent<unknown>) => {
      const message = Option.getOrNull(decodeMessage(data));

      if (source !== parent || message === null) {
        return;
      }

      const { id, method, params, result } = message;

      if (method === undefined) {
        const refused = result === undefined;
        const resume = id === undefined ? undefined : answers.get(id);
        resume?.(refused ? Effect.fail(new HostRefused()) : Effect.succeed(result));
      } else if (id === undefined) {
        notified(method, params);
      } else {
        const known = method === "ping" || method === "ui/resource-teardown";
        post({ id, ...(known ? { result: {} } : { error: unknownMethod }) });
      }
    };

    const openLink = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest("a") : null;

      if (opensLinks && link !== null && /^https?:$/u.test(link.protocol)) {
        event.preventDefault();
        sent += 1;
        post({ id: sent, method: "ui/open-link", params: { url: link.href } });
      }
    };

    yield* Effect.acquireRelease(
      Effect.sync(() => {
        view.addEventListener("message", receive);
        page.addEventListener("click", openLink);
      }),
      () =>
        Effect.sync(() => {
          view.removeEventListener("message", receive);
          page.removeEventListener("click", openLink);
        }),
    );

    const start = Effect.gen(function* () {
      const started = yield* request("ui/initialize", {
        protocolVersion: "2026-01-26",
        appInfo: { name: "FleetFrog", version: "1" },
        appCapabilities: { availableDisplayModes: ["inline", "fullscreen"] },
      });

      const host = Option.getOrUndefined(decodeStarted(started));
      opensLinks = host?.hostCapabilities?.openLinks !== undefined;
      follow(host?.hostContext ?? {});
      post({ method: "ui/notifications/initialized", params: {} });
      changeHeight(Math.max(smallestHeight, view.innerHeight));
    });

    yield* start.pipe(Effect.ignore, Effect.forkScoped);

    return ChatHost.of({
      updates: Stream.fromQueue(updates),
      callTool: Effect.fnUntraced(function* (name, { item, version }) {
        return yield* request("tools/call", { name, arguments: { item, version } }).pipe(
          Effect.timeoutOrElse({
            duration: "30 seconds",
            orElse: () => Effect.fail(new HostRefused()),
          }),
        );
      }),
      fillScreen: Effect.fnUntraced(function* (filled) {
        const changed = yield* request("ui/request-display-mode", {
          mode: filled ? "fullscreen" : "inline",
        }).pipe(Effect.map(decodeMode), Effect.orElseSucceed(Option.none));

        if (Option.isSome(changed)) {
          follow({ displayMode: changed.value.mode });
        }
      }),
      setHeight: Effect.fnUntraced(function* (wanted) {
        yield* Effect.sync(() => changeHeight(wanted));
      }),
      growTo: Effect.fnUntraced(function* (wanted) {
        yield* Effect.sync(() => changeHeight(Math.max(height, wanted)));
      }),
    });
  }),
);
