import { useSyncExternalStore } from "react";

import { DateTime } from "effect";

import { formatAge, formatRelative, speakAge } from "./formatRelativeTime.ts";

const tickMilliseconds = 15_000;
const absolute = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });

let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;
const listeners = new Set<() => void>();

function tick() {
  now = Date.now();

  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void) {
  listeners.add(listener);

  if (timer === null) {
    now = Date.now();
    timer = setInterval(tick, tickMilliseconds);
  }

  return () => {
    listeners.delete(listener);

    if (listeners.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useNow(): number {
  return useSyncExternalStore(subscribe, () => now);
}

export function RelativeTime({
  at,
  format = "phrase",
}: {
  readonly at: DateTime.Utc;
  readonly format?: "phrase" | "age";
}) {
  const currentTime = useNow();
  const date = DateTime.toDate(at);

  return (
    <time dateTime={date.toISOString()} title={absolute.format(date)}>
      {format === "phrase" ? (
        formatRelative(at, currentTime)
      ) : (
        <>
          <span aria-hidden="true">{formatAge(at, currentTime)}</span>
          <span className="sr-only">{speakAge(at, currentTime)}</span>
        </>
      )}
    </time>
  );
}
