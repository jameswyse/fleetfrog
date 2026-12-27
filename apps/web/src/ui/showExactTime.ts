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

  function onScroll() {
    const now = time.getBoundingClientRect();

    if (now.top !== rect.top || now.left !== rect.left) {
      hide();
    }
  }

  function onKeyDown(event: KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      hide();
    }
  }

  signal.addEventListener("abort", () => {
    tip.remove();
    owner.ariaDescribedByElements = descriptions;
  });
  owner.addEventListener("blur", hide, { signal });
  window.addEventListener("pointerdown", hide, options);
  window.addEventListener("resize", hide, options);
  window.addEventListener("scroll", onScroll, options);
  window.addEventListener("keydown", onKeyDown, options);

  return hide;
}

export const showExactTime = Mount.make("ShowExactTime", {}, (time: HTMLTimeElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const owner = time.closest<HTMLElement>("a[href],button,[role=button]") ?? time;

      let hide: (() => void) | undefined;

      const show = (event: FocusEvent | PointerEvent) => {
        const reveal =
          event instanceof PointerEvent
            ? event.pointerType === "touch" || event.pointerType === "pen"
            : owner.matches(":focus-visible");

        if (!reveal || !time.getClientRects().length) {
          return;
        }

        if (
          owner !== time &&
          (owner.title || owner.ariaDescribedByElements?.some((el) => el.role === "tooltip"))
        ) {
          return;
        }

        hide?.();
        hide = showTime(time, owner);
      };

      if (owner === time) {
        time.className =
          "relative z-1 pointer-coarse:underline decoration-dotted decoration-ink-muted/60 underline-offset-3";
        time.addEventListener("pointerup", show);

        if (!time.closest("table,ul,ol,[role=table],[role=grid],[role=list]")) {
          time.tabIndex = 0;
        }
      }

      owner.addEventListener("focus", show);

      return () => {
        hide?.();
        owner.removeEventListener("focus", show);
        time.removeEventListener("pointerup", show);
      };
    }),
    (cleanup) => Effect.sync(cleanup),
  ).pipe(Effect.as(Component.noop)),
);
