import { Effect, Layer, Option, Schedule, Schema, Stream } from "effect";

export const keepsPlace = "data-keeps-place";

const storageKey = "fleetfrog.scroll-place";

const Place = Schema.fromJsonString(
  Schema.Struct({ page: Schema.Finite, scroller: Schema.Finite }),
);

const encode = Schema.encodeSync(Place);
const decode = Schema.decodeUnknownEffect(Place);

const pageScroller = () => document.documentElement;
const markedScroller = () => document.querySelector(`[${keepsPlace}]`);

export const keepPlace = Effect.try({
  try: () =>
    sessionStorage.setItem(
      storageKey,
      encode({
        page: window.location.hash === "" ? pageScroller().scrollTop : 0,
        scroller: markedScroller()?.scrollTop ?? 0,
      }),
    ),
  catch: () => "StorageBlocked" as const,
}).pipe(Effect.ignore);

const takePlace = Effect.try({
  try: () => {
    const saved = sessionStorage.getItem(storageKey);

    sessionStorage.removeItem(storageKey);

    return saved;
  },
  catch: () => "StorageBlocked" as const,
}).pipe(Effect.flatMap(decode), Effect.option);

function scrollIfTallEnough(scroller: Element | null, top: number) {
  if (top === 0) {
    return true;
  }

  if (scroller === null || scroller.scrollHeight - scroller.clientHeight < Math.floor(top)) {
    return false;
  }

  scroller.scrollTop = top;

  return true;
}

const personMoved = Stream.suspend(() =>
  Stream.mergeAll(
    ["wheel", "touchstart", "pointerdown", "keydown"].map((type) =>
      Stream.fromEventListener(window, type, { passive: true, capture: true }),
    ),
    { concurrency: "unbounded" },
  ),
).pipe(Stream.take(1), Stream.runDrain);

export const restorePlace = Layer.effectDiscard(
  Effect.gen(function* () {
    const place = yield* takePlace;

    if (Option.isNone(place)) {
      return;
    }

    const { page, scroller } = place.value;

    yield* Effect.sync(() =>
      [
        scrollIfTallEnough(markedScroller(), scroller),
        scrollIfTallEnough(pageScroller(), page),
      ].every(Boolean),
    ).pipe(
      Effect.repeat({ until: (restored) => restored, schedule: Schedule.spaced("50 millis") }),
      Effect.raceFirst(personMoved),
      Effect.timeoutOption("15 seconds"),
      Effect.forkScoped,
    );
  }),
);
