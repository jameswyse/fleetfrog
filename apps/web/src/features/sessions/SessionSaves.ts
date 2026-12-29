import { AppRoute } from "#/app/routes.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";

import { versionLabel } from "../library/libraryLabels.ts";
import { withInlineCode } from "../markdown/withInlineCode.ts";
import { numbered } from "./eventPlace.ts";

import type { Html } from "effect/ui/html";

import type { SessionOrigin } from "#/app/routes.ts";
import type { SessionId, SessionSave } from "@fleetfrog/protocol/domain/history";

const kindNames = {
  library: "Library",
  decision: "Decision",
  result: "Result",
  problem: "Problem",
  update: "Problem update",
  fixed: "Problem fixed",
} satisfies Record<SessionSave["kind"], string>;

function savedThing(save: SessionSave) {
  switch (save.kind) {
    case "library":
      return {
        key: save.item,
        href: AppRoute.LibraryVersion.href({ params: { item: save.item, version: save.version } }),
        facts: [
          versionLabel(save.version),
          save.versions > 1 && `Saved ${save.versions} versions`,
          save.replaced && "A newer version exists",
        ],
      };
    case "decision":
    case "result":
      return {
        key: save.record,
        href: AppRoute.Project.href({
          params: { projectId: save.project },
          search: { tab: "records", record: save.record },
        }),
        facts: [
          save.kind === "result" && (save.confirmed ? "Confirmed by you" : "Claimed"),
          save.replaced && "Replaced since",
        ],
      };
    case "update":
    case "problem":
    case "fixed":
      return {
        key: save.kind === "update" ? save.record : save.problem,
        href: AppRoute.Project.href({
          params: { projectId: save.project },
          search: { tab: "problems", problem: save.problem },
        }),
        facts: [],
      };

    default: {
      const _exhaustive: never = save;

      return _exhaustive;
    }
  }
}

export function sessionSaves<M>(
  h: Html.H<M>,
  saves: ReadonlyArray<SessionSave>,
  { session, within }: { readonly session: typeof SessionId.Type; readonly within: SessionOrigin },
) {
  return saves.length === 0
    ? h.p.key("none").class("text-ink-muted").children("This session has no saves to show.")
    : h.ul
        .key("saves")
        .class("divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface")
        .children(
          saves.map((save) => {
            const { kind, title, at, source } = save;
            const { key, href, facts } = savedThing(save);

            const step = source.session === session ? "Show in conversation" : "Show saving step";

            return h.li
              .key(key)
              .class(
                "grid items-baseline grid-cols-[minmax(0,1fr)_auto] gap-x-4 px-4 py-3 text-sm @lg:px-5 @2xl:grid-cols-[6.5rem_minmax(0,1fr)_auto]",
              )
              .children(
                h.span.class("text-ink-muted @max-2xl:col-span-full").children(kindNames[kind]),
                h.a
                  .attrs({ href, dir: "auto" })
                  .class(
                    "font-semibold wrap-anywhere text-accent-text hover:underline @max-2xl:col-span-full @max-2xl:py-0.5",
                  )
                  .children(withInlineCode(h, title)),
                h.p
                  .class(
                    "flex flex-wrap items-center gap-x-3 text-[0.8125rem] text-ink-muted tabular-nums @2xl:col-start-2 @2xl:row-start-2",
                  )
                  .children(
                    facts
                      .filter((fact) => fact !== false)
                      .map((fact) => h.span.key(fact).children(fact)),
                    h.time.attr("datetime", at).children(dateAndTime.format(new Date(at))),
                  ),
                h.a
                  .attrs({
                    href: AppRoute.Session.href({
                      params: { session: source.session },
                      search: { ...within, at: source.from, ...numbered(source.numbering) },
                    }),
                    "aria-label": `${step}: ${title}`,
                  })
                  .class(
                    "-my-1 py-1 text-[0.8125rem] font-medium text-accent-text hover:underline @2xl:col-start-3 @2xl:row-start-1",
                  )
                  .children(step),
              );
          }),
        );
}
