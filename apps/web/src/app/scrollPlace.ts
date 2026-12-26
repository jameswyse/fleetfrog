import { Effect, Layer, Option, Schedule, Schema, Stream } from "effect";

export const keepsPlace = "data-keeps-place";

const storageKey = "fleetfrog.scroll-place";

const Offset = Schema.Struct({ left: Schema.Finite, top: Schema.Finite });
const Place = Schema.fromJsonString(Schema.Struct({ page: Offset, scroller: Offset }));
const encode = Schema.encodeSync(Place);
const decode = Schema.decodeUnknownEffect(Place);

const pageScroller = () => document.documentElement;
const markedScroller = () => document.querySelector(`[${keepsPlace}]`);

const offsetOf = (scroller: Element | null) => ({
  left: scroller?.scrollLeft ?? 0,
  top: scroller?.scrollTop ?? 0,
});

export const keepPlace = Effect.try({
  try: () =>
    sessionStorage.setItem(
      storageKey,
      encode({
        page: offsetOf(window.location.hash === "" ? pageScroller() : null),
        scroller: offsetOf(markedScroller()),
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

function scrollOnceFilled(scroller: Element | null, { left, top }: typeof Offset.Type) {
  if (left === 0 && top === 0) {
    return true;
  }

  if (
    scroller === null ||
    scroller.scrollWidth - scroller.clientWidth < Math.floor(left) ||
    scroller.scrollHeight - scroller.clientHeight < Math.floor(top)
  ) {
    return false;
  }

  scroller.scrollTo({ left, top, behavior: "instant" });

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
      [scrollOnceFilled(markedScroller(), scroller), scrollOnceFilled(pageScroller(), page)].every(
        Boolean,
      ),
    ).pipe(
      Effect.repeat({ until: (restored) => restored, schedule: Schedule.spaced("50 millis") }),
      Effect.raceFirst(personMoved),
      Effect.timeoutOption("15 seconds"),
      Effect.forkScoped,
    );
  }),
);
