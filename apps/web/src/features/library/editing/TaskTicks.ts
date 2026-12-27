import { Context, Effect, Layer, Result, Schema, Stream, SubscriptionRef } from "effect";
import { Command, Query } from "effect/ui";

import { tabVisible } from "#/rpc/tabVisible.ts";

import { readEmojiCodes } from "../../markdown/emojiCodes.ts";
import { Tick, tickTasks } from "../../markdown/tasks.ts";
import { frontMatter, taskMatching } from "../preview/markdown/frontMatter.ts";
import { describeTextRefusal, SaveText, TextPlace } from "./SaveText.ts";

const togetherFor = "1500 millis";

export const PlaceTicks = Schema.Struct({
  waiting: Schema.Array(Tick),
  saved: Schema.Array(Schema.Struct({ tick: Tick, version: Schema.Int })),
  shown: Schema.Int,
  status: Schema.Literals(["idle", "saving", "saved"]),
  problem: Schema.NullOr(Schema.String),
});
export type PlaceTicks = typeof PlaceTicks.Type;

export const Shown = Schema.Struct({ version: Schema.Int, freshly: Schema.Boolean });
type Shown = typeof Shown.Type;

const noTicks: PlaceTicks = { waiting: [], saved: [], shown: 0, status: "idle", problem: null };

const keyOf = ({ owner, item, path }: TextPlace) => JSON.stringify([owner, item, path]);

const sameTask = (left: Tick, right: Tick) =>
  left.index === right.index && left.unmarked === right.unmarked;

const lostTicks = ([first, ...others]: ReadonlyArray<Tick>) =>
  first === undefined
    ? null
    : others.length === 0
      ? `“${first.words}” has changed since, so it wasn’t ticked.`
      : `${others.length + 1} tasks have changed since, so they weren’t ticked.`;

const makeTicks = Effect.gen(function* () {
  const saveText = yield* SaveText;
  const scope = yield* Effect.scope;
  const places = yield* SubscriptionRef.make<ReadonlyMap<string, PlaceTicks>>(new Map());

  const read = (key: string) =>
    Effect.map(SubscriptionRef.get(places), (all) => all.get(key) ?? noTicks);

  const update = (key: string, change: (ticks: PlaceTicks) => PlaceTicks) =>
    SubscriptionRef.update(places, (all) => new Map(all).set(key, change(all.get(key) ?? noTicks)));

  const hidden = tabVisible.pipe(
    Stream.filter((visible) => !visible),
    Stream.runHead,
  );

  const settled = (key: string): Effect.Effect<ReadonlyArray<Tick>> =>
    Effect.gen(function* () {
      const { waiting } = yield* read(key);
      yield* Effect.race(Effect.sleep(togetherFor), hidden);
      const { waiting: later } = yield* read(key);

      return later === waiting ? later : yield* settled(key);
    });

  const saveAll = (place: TextPlace, key: string): Effect.Effect<void> =>
    Effect.gen(function* () {
      const ticks = yield* settled(key);
      let lost: ReadonlyArray<Tick> = [];

      const outcome = yield* saveText
        .save(place, ({ read: readLatest }) =>
          Effect.gen(function* () {
            const before = yield* readLatest;
            const { length } = yield* frontMatter(before);
            const body = before.slice(length);

            const after = tickTasks(
              body,
              ticks,
              yield* readEmojiCodes(body),
              taskMatching(before, length),
            );

            lost = after.lost;

            return after.text === body ? null : before.slice(0, length) + after.text;
          }),
        )
        .pipe(Effect.result);

      if (Result.isFailure(outcome)) {
        yield* update(key, (current) => ({
          ...current,
          status: "idle",
          problem: describeTextRefusal(outcome.failure),
        }));

        return;
      }

      const version = outcome.success;
      const kept = ticks.filter((tick) => !lost.includes(tick));

      yield* update(key, ({ waiting, saved, shown }) => {
        const still = waiting.filter((tick) => !ticks.includes(tick));

        return {
          shown,
          waiting: still,
          saved: [
            ...saved.filter(({ tick }) => !kept.some((other) => sameTask(tick, other))),
            ...(version > shown ? kept.map((tick) => ({ tick, version })) : []),
          ],
          status: still.length > 0 ? "saving" : lost.length > 0 ? "idle" : "saved",
          problem: lostTicks(lost),
        };
      });

      const { waiting } = yield* read(key);

      if (waiting.length > 0) {
        yield* saveAll(place, key);
      }
    });

  const start = Effect.fnUntraced(function* (place: TextPlace, ticks: ReadonlyArray<Tick>) {
    const key = keyOf(place);
    const { status } = yield* read(key);

    yield* update(key, (current) => ({
      ...current,
      waiting: [
        ...current.waiting.filter((tick) => !ticks.some((other) => sameTask(tick, other))),
        ...ticks,
      ],
      status: "saving",
      problem: null,
    }));

    if (status !== "saving") {
      yield* saveAll(place, key).pipe(Effect.forkIn(scope));
    }
  });

  return {
    tick: Effect.fn("TaskTicks.tick")((place: TextPlace, tick: Tick) => start(place, [tick])),
    retry: Effect.fn("TaskTicks.retry")((place: TextPlace) => start(place, [])),
    noteShown: Effect.fn("TaskTicks.noteShown")((place: TextPlace, { version, freshly }: Shown) =>
      update(keyOf(place), (current) => ({
        ...current,
        shown: version,
        saved: freshly ? [] : current.saved.filter((saved) => saved.version > version),
      })),
    ),
    changes: (place: TextPlace) =>
      SubscriptionRef.changes(places).pipe(
        Stream.map((all) => all.get(keyOf(place)) ?? noTicks),
        Stream.changes,
        Stream.withSpan("TaskTicks.changes"),
      ),
    unsaved: Effect.map(SubscriptionRef.get(places), (all) =>
      Array.from(all.values()).some(({ waiting }) => waiting.length > 0),
    ),
  };
});

export class TaskTicks extends Context.Service<TaskTicks, Effect.Success<typeof makeTicks>>()(
  "web/TaskTicks",
) {
  static readonly layer = Layer.effect(this, makeTicks);
}

export class CurrentTicks extends Query.StreamService<CurrentTicks>()("Library/ticks", {
  args: TextPlace.fields,
  success: PlaceTicks,
}) {
  static readonly layer = this.toLayer(Effect.map(TaskTicks, (ticks) => ticks.changes));
}

export class TickTask extends Command.Service<TickTask>()("Library/tick", {
  args: { place: TextPlace, tick: Tick },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      TaskTicks,
      (ticks) =>
        ({ place, tick }) =>
          ticks.tick(place, tick),
    ),
  );
}

export class RetryTicks extends Command.Service<RetryTicks>()("Library/retryTicks", {
  args: { place: TextPlace },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      TaskTicks,
      (ticks) =>
        ({ place }) =>
          ticks.retry(place),
    ),
  );
}

export class NoteShownVersion extends Command.Service<NoteShownVersion>()(
  "Library/noteShownTicks",
  { args: { place: TextPlace, shown: Shown } },
) {
  static readonly layer = this.toLayer(
    Effect.map(
      TaskTicks,
      (ticks) =>
        ({ place, shown }) =>
          ticks.noteShown(place, shown),
    ),
  );
}
