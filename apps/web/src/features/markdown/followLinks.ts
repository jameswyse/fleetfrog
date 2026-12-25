import { Effect, Schema } from "effect";
import { Component, Mount } from "effect/ui";

import { decodedAddress } from "#/ui/decodedAddress.ts";
import { nextFrame } from "#/ui/nextFrame.ts";
import { openAround } from "#/ui/openAround.ts";
import { isPlainClick } from "#/ui/plainClick.ts";

export const linkScroller = "data-link-scroller";

export const followLinks = Mount.make(
  "FollowLinks",
  { args: { changesAddress: Schema.Boolean } },
  (content: HTMLElement, { changesAddress }) =>
    Effect.gen(function* () {
      const scroller = content.closest(`[${linkScroller}]`);
      const positions = new Map<string, number>();

      const targetOf = (hash: string) => {
        const target = document.getElementById(decodedAddress(hash.slice(1)));

        return target !== null && content.contains(target) ? target : null;
      };

      const follow = (event: MouseEvent) => {
        const { altKey: alt, ctrlKey: ctrl, metaKey: meta, shiftKey: shift } = event;

        if (event.button !== 0 || !isPlainClick({ alt, ctrl, meta, shift })) {
          return;
        }

        const link = event.target instanceof Element ? event.target.closest("a[href^='#']") : null;
        const target = targetOf(link?.getAttribute("href") ?? "");

        if (target !== null) {
          positions.set(window.location.hash, scroller?.scrollTop ?? 0);
          openAround(target);

          if (!changesAddress) {
            event.preventDefault();
            target.scrollIntoView();
          }

          target.focus({ preventScroll: true });
        }
      };

      const returnTo = () => {
        const { hash } = window.location;
        const position = positions.get(hash);

        if (position === undefined) {
          targetOf(hash)?.scrollIntoView();
        } else {
          scroller?.scrollTo(0, position);
        }
      };

      yield* Effect.acquireRelease(
        Effect.sync(() => {
          const listeners = new AbortController();
          const { signal } = listeners;

          window.addEventListener("click", follow, { capture: true, signal });

          if (changesAddress) {
            window.addEventListener("popstate", returnTo, { signal });
          }

          return listeners;
        }),
        (listeners) => Effect.sync(() => listeners.abort()),
      );

      if (changesAddress) {
        yield* nextFrame;

        const target = targetOf(window.location.hash);

        if (target !== null) {
          openAround(target);
          target.scrollIntoView();
        }
      }

      return Component.noop;
    }),
);
