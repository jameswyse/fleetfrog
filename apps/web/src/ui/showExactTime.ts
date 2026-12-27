import { Effect } from "effect";
import { Component, Mount } from "effect/ui";

function showTime(time: HTMLTimeElement, owner: HTMLElement) {
  const listening = new AbortController();
  const { signal } = listening;
  const options = { capture: true, signal };
  const hide = () => listening.abort();
  const tip = document.createElement("span");
  tip.popover = "manual";
  tip.role = "tooltip";
  tip.className =
    "fixed inset-auto m-0 max-w-[calc(100vw-1rem)] rounded-md border-0 bg-ink px-3 py-2 text-sm whitespace-normal text-surface shadow-md";
  tip.textContent = time.title;
  (time.closest("dialog") ?? document.body).append(tip);
  tip.showPopover();

  const descriptions = owner.ariaDescribedByElements;
  owner.ariaDescribedByElements = [...(descriptions ?? []), tip];

  const rect = time.getBoundingClientRect();
  const gap = 8;
  const left = rect.left + (rect.width - tip.offsetWidth) / 2;
  const above = rect.top - tip.offsetHeight - gap;
  tip.style.left = `${Math.max(gap, Math.min(left, innerWidth - tip.offsetWidth - gap))}px`;
  tip.style.top = `${above >= gap ? above : rect.bottom + gap}px`;

  signal.addEventListener("abort", () => {
    tip.remove();
    owner.ariaDescribedByElements = descriptions;
  });
  owner.addEventListener("blur", hide, { signal });
  window.addEventListener("pointerdown", hide, options);
  window.addEventListener("resize", hide, options);
  window.addEventListener(
    "scroll",
    () => {
      const now = time.getBoundingClientRect();

      if (now.top !== rect.top || now.left !== rect.left) {
        hide();
      }
    },
    options,
  );
  window.addEventListener(
    "keydown",
    (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        hide();
      }
    },
    options,
  );

  return hide;
}

export const showExactTime = Mount.make("ShowExactTime", {}, (time: HTMLTimeElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const owner = time.closest<HTMLElement>("a[href],button,[role=button]") ?? time;

      if (owner === time) {
        time.tabIndex = 0;
      }

      let hide: (() => void) | undefined;

      const show = () => {
        hide?.();
        hide = showTime(time, owner);
      };

      const focus = () => {
        if (owner.matches(":focus-visible") && time.getClientRects().length > 0) {
          show();
        }
      };

      let touched = false;

      const rememberPointer = (event: PointerEvent) => {
        touched = event.pointerType === "touch" || event.pointerType === "pen";
      };

      const tap = (event: PointerEvent) => {
        if (touched) {
          touched = false;
          event.preventDefault();
          event.stopPropagation();
          show();
        }
      };

      owner.addEventListener("focus", focus);
      time.addEventListener("pointerdown", rememberPointer);
      time.addEventListener("click", tap);

      return () => {
        hide?.();
        owner.removeEventListener("focus", focus);
        time.removeEventListener("pointerdown", rememberPointer);
        time.removeEventListener("click", tap);
      };
    }),
    (cleanup) => Effect.sync(cleanup),
  ).pipe(Effect.as(Component.noop)),
);
