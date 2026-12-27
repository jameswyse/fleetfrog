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
      let shownFragment = window.location.hash;

      const targetOf = (hash: string) => {
        const target = document.getElementById(decodedAddress(hash.slice(1)));

        return target !== null && content.contains(target) ? target : null;
      };

      const follow = (event: MouseEvent) => {
        const { altKey: alt, ctrlKey: ctrl, metaKey: meta, shiftKey: shift } = event;

        if (event.button !== 0 || !isPlainClick({ alt, ctrl, meta, shift })) {
          return;
        }

        const link =
          event.target instanceof Element
            ? event.target.closest<HTMLAnchorElement>("a[href^='#']")
            : null;

        const target = targetOf(link?.getAttribute("href") ?? "");

        if (link && target !== null) {
          positions.set(window.location.hash, scroller?.scrollTop ?? 0);
          shownFragment = link.hash;
          openAround(target);

          if (!changesAddress) {
            event.preventDefault();
            target.scrollIntoView();
          }

          target.focus({ preventScroll: true });
        }
      };

      const reveal = (target: HTMLElement) => {
        openAround(target);
        target.scrollIntoView();
      };

      const returnTo = () => {
        const { hash: fragment } = window.location;

        if (fragment === shownFragment) {
          return;
        }

        shownFragment = fragment;
        const target = positions.has(fragment) ? null : targetOf(fragment);

        if (target === null) {
          scroller?.scrollTo(0, positions.get(fragment) ?? 0);
        } else {
          reveal(target);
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

        if (target !== null && !scroller?.scrollTop) {
          reveal(target);
        }
      }

      return Component.noop;
    }),
);
