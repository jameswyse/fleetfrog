import { Effect } from "effect";
import { Component, Mount } from "effect/ui";
import { FileDiff, History } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { isPlainClick } from "#/ui/plainClick.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";

import { instant } from "../sessions/sessionsView.ts";
import { chosenRow, type ItemVersion } from "./itemDetails.ts";
import { missingNote, saverName, versionLabel } from "./libraryLabels.ts";

import type { Scope } from "effect";
import type { Renderer, View } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { LibraryItem } from "@fleetfrog/protocol/library/libraryItem";

import type { OpenedFrom } from "../projects/openedFrom.ts";

function steppedTo(key: string, { at, last }: { readonly at: number; readonly last: number }) {
  switch (key) {
    case "ArrowDown":
      return Math.min(at + 1, last);
    case "ArrowUp":
      return Math.max(at - 1, 0);
    case "Home":
      return 0;
    case "End":
      return last;
    default:
      return null;
  }
}

const openAtShownVersion = Mount.make("OpenAtShownVersion", {}, (list: HTMLOListElement) =>
  Effect.acquireRelease(
    Effect.sync(() => {
      const listening = new AbortController();
      const shown = () => list.querySelector<HTMLElement>("[aria-current]");

      list.parentElement?.addEventListener(
        "keydown",
        (event) => {
          const versions = [...list.querySelectorAll<HTMLElement>("[data-version]")];
          const row = document.activeElement?.closest("li");
          const at = versions.findIndex((link) => link.closest("li") === row);
          const next = steppedTo(event.key, { at, last: versions.length - 1 });

          if (next === null || event.altKey || event.ctrlKey || event.metaKey) {
            return;
          }

          event.preventDefault();
          const entersList = at < 0 && event.key.startsWith("Arrow");

          (entersList ? (shown() ?? versions[0]) : versions[next])?.focus();
        },
        { signal: listening.signal },
      );

      const row = shown()?.closest("li");

      if (row) {
        list.scrollTop = row.offsetTop - (list.clientHeight - row.offsetHeight) / 2;
      }

      return listening;
    }),
    (listening) => Effect.sync(() => listening.abort()),
  ).pipe(Effect.as(Component.noop)),
);

export const isLatest = ({ versions, shown, trashedVersion }: LibraryItem) =>
  trashedVersion === undefined && versions.every(({ version }) => version <= shown.version);

const mark = "shrink-0 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap";

export function versionMark<M>(h: Html.H<M>, item: LibraryItem) {
  if (item.trashedVersion !== undefined) {
    return null;
  }

  return isLatest(item)
    ? h.span.key("latest").class(`${mark} bg-clean/15 text-clean`).children("Latest")
    : h.span.key("older").class(`${mark} bg-changes-soft text-changes`).children("Older version");
}

export function versionHistory<M, R>(
  h: Html.H<M>,
  {
    item,
    search,
    open,
    comparable,
    compact,
    triggerClass,
    triggerRef,
    action,
    onOpenChange,
  }: {
    readonly item: LibraryItem;
    readonly search: OpenedFrom;
    readonly open: boolean;
    readonly comparable: boolean;
    readonly compact: boolean;
    readonly triggerClass: string;
    readonly triggerRef: Renderer.Ref<HTMLButtonElement>;
    readonly action: View.Input<M, R>;
    readonly onOpenChange: (open: boolean) => M;
  },
) {
  const shown = item.shown.version;

  const row = (saved: ItemVersion, latest: boolean) => {
    const { version, size, filesMissing } = saved;
    const savedAt = instant(saved.savedAt);
    const params = { item: item.item, version };
    const compared = `Compare version ${version} with version ${shown}`;

    return h.li
      .key(String(version))
      .class("flex")
      .children(
        h.a
          .attrs({
            href: latest
              ? AppRoute.LibraryItem.href({ params: { item: item.item }, search })
              : AppRoute.LibraryVersion.href({ params, search }),
            "aria-current": version === shown ? "page" : undefined,
            "data-version": "",
          })
          .on("click", (event) => (isPlainClick(event) ? onOpenChange(false) : undefined))
          .class(
            "flex min-h-10 min-w-0 flex-1 items-center gap-3 ps-4 pe-3 hover:bg-surface-raised focus-visible:-outline-offset-2 pointer-coarse:min-h-11",
            chosenRow,
          )
          .children(
            h.span
              .class("min-w-9 shrink-0 font-semibold tabular-nums")
              .children(
                h.span.class("sr-only").children(`Version ${version}`),
                h.span.attr("aria-hidden", "true").children(versionLabel(version)),
              ),
            h.span
              .class("min-w-0 flex-1 truncate")
              .children(
                savedAt !== null &&
                  RelativeTime(h, { key: String(version), props: { at: savedAt } }),
                h.span.class("text-ink-muted").children(` by ${saverName(saved)}`),
              ),
            h.span
              .class("shrink-0 text-[0.8125rem] text-ink-muted tabular-nums")
              .children(filesMissing ? missingNote(h) : formatBytes(size)),
          ),
        comparable &&
          item.versions.length > 1 &&
          (version === shown
            ? h.span.class("w-11 shrink-0")
            : h.a
                .attrs({
                  href: AppRoute.LibraryCompare.href({
                    params: { item: item.item },
                    search: {
                      ...search,
                      from: Math.min(version, shown),
                      to: Math.max(version, shown),
                    },
                  }),
                  "aria-label": compared,
                  title: compared,
                })
                .class(
                  "grid w-11 shrink-0 place-items-center text-ink-muted hover:bg-surface-raised hover:text-ink focus-visible:-outline-offset-2",
                )
                .children(Icon(h, FileDiff))),
      );
  };

  return h.div.key("history").children(
    Menu<M, R | Scope.Scope>(h, {
      key: "history",
      label: "History",
      open,
      onOpenChange,
      triggerClass,
      triggerRef,
      trigger: [Icon(h, History), !compact && h.span.class("max-sm:sr-only").children("History")],
      popupClass:
        "flex w-[min(26rem,var(--available-width,100vw))] flex-col overflow-hidden text-sm",
      content: [
        h.div
          .class("flex min-h-11 shrink-0 items-center justify-between gap-3 ps-4 pe-1.5")
          .children(h.p.children(plural(item.versions.length, "version")), action),
        h.ol
          .attr("aria-label", "Versions")
          .onMount(openAtShownVersion())
          .class("relative max-h-100 min-h-0 overflow-y-auto overscroll-contain")
          .children(item.versions.map((version, index) => row(version, index === 0))),
      ],
    }),
  );
}
