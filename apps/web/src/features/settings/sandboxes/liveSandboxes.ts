import { Duration, Effect, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Query } from "effect/ui";

import { Hub, watchResult } from "#/rpc/Hub.ts";
import {
  CloudSandboxesStatus,
  type ConnectedSandboxProvider,
} from "@fleetfrog/protocol/domain/sandbox";

export class LiveSandboxes extends Query.StreamService<LiveSandboxes>()("web/LiveSandboxes", {
  args: {},
  success: watchResult(CloudSandboxesStatus),
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) => () => hub.watch((client) => client.WatchSandboxes())),
  );
}

type Watched = typeof LiveSandboxes.success.Type;
type Connected = CloudSandboxesStatus["connected"];

const longestWait = Duration.seconds(3);

const isUnanswered = ({ reading, failure }: ConnectedSandboxProvider) =>
  reading === null && failure === null;

const awaitsFirstAnswer = (watched: Watched) =>
  watched._tag === "Ready" &&
  watched.value.connected.length > 0 &&
  watched.value.connected.every(isUnanswered);

const keepAnswers = (earlier: Connected, latest: Connected): Connected =>
  latest.map((provider) =>
    isUnanswered(provider)
      ? (earlier.find((candidate) => candidate.provider === provider.provider) ?? provider)
      : provider,
  );

const throughRestarts = Stream.mapAccum(
  (): Connected => [],
  (earlier, watched: Watched): readonly [Connected, ReadonlyArray<Watched>] => {
    if (watched._tag !== "Ready") {
      return [earlier, [watched]];
    }

    const connected = keepAnswers(earlier, watched.value.connected);

    return [connected, [{ ...watched, value: { ...watched.value, connected } }]];
  },
);

export class AnsweredSandboxes extends Query.StreamService<AnsweredSandboxes>()(
  "web/AnsweredSandboxes",
  { args: {}, success: LiveSandboxes.success },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .watch((client) => client.WatchSandboxes())
          .pipe(
            throughRestarts,
            Stream.switchMap((watched) =>
              awaitsFirstAnswer(watched)
                ? Stream.fromEffect(Effect.delay(Effect.succeed(watched), longestWait))
                : Stream.succeed(watched),
            ),
          ),
    ),
  );
}

export const connectedSandboxes = (
  sandboxes: AsyncResult.AsyncResult<typeof AnsweredSandboxes.success.Type, unknown>,
) =>
  AsyncResult.isSuccess(sandboxes) &&
  sandboxes.value._tag === "Ready" &&
  (sandboxes.value.value.connected.length > 0 ||
    sandboxes.value.value.actionsCost !== undefined ||
    sandboxes.value.value.jobs?.length)
    ? sandboxes.value.value
    : null;
