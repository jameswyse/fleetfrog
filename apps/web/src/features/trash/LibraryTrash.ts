import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute, libraryTrashId } from "#/app/routes.ts";
import { keepLoaded } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { recoveryActions, recoveryDetails, recoveryRow } from "#/ui/recoveryRow.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";

import { describeFailure } from "../library/libraryFailure.ts";
import { ReadTrash, refreshTrash } from "../library/libraryQueries.ts";
import { kinds } from "../library/libraryTypes.ts";
import { TrashAction } from "../library/trash/TrashAction.ts";
import {
  findUnchanged,
  targetKey,
  targetName,
  TrashedEntry,
} from "../library/trash/trashedEntry.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { emptyTrash, LoadingTrash, trashList, trashSection } from "./trashSection.ts";

const Chosen = Schema.Struct({
  action: Schema.Literals(["Restore", "Erase"]),
  entry: TrashedEntry,
});

const Message = UiSchema.TaggedEnum({
  Chose: Chosen.fields,
  Cancelled: {},
  Removed: {},
  Retried: {},
});
type Message = typeof Message.Type;

const heading = Html.ref("Library trash", "h2");

function trashedRow(h: Html.H<Message>, entry: TrashedEntry, busy: boolean) {
  const { item, version, title, kind, icon, size, versions, trashedAt, erasedAfter } = entry;
  const key = targetKey(entry);
  const deleted = instant(trashedAt);
  const name = targetName(entry);

  return h.li
    .key(key)
    .class(recoveryRow)
    .children(
      icon
        ? PickedIcon(h, {
            key: "icon-" + key,
            icon,
            fallback: "file",
            className: "size-4 text-ink-muted",
          })
        : Icon(h, kinds[kind].icon, "text-ink-muted"),
      h.div.class(recoveryDetails).children(
        h.p.class("wrap-anywhere").children(
          h.a
            .attrs({
              href:
                version === null
                  ? AppRoute.LibraryItem.href({ params: { item } })
                  : AppRoute.LibraryVersion.href({ params: { item, version } }),
              dir: "auto",
            })
            .class("font-medium hover:text-accent-text hover:underline")
            .children(title),
          version !== null && ` · Version ${version}`,
          entry.path.length > 0 &&
            h.span.class("ms-2 text-sm text-ink-muted").children(entry.path.join(" / ")),
        ),
        h.p
          .class("text-[0.8125rem] text-ink-muted")
          .children(
            version === null && versions > 1
              ? `${kinds[kind].name}, ${versions.toLocaleString()} versions`
              : entry.folder
                ? "Folder"
                : kinds[kind].name,
            ` · ${formatBytes(size)}`,
            deleted !== null && [" · deleted ", RelativeTime(h, { key, props: { at: deleted } })],
            ` · kept until ${dateOnly.format(new Date(erasedAfter))}`,
          ),
      ),
      h.div.class(recoveryActions).children(
        Button(h, {
          disabled: busy,
          focusableWhenDisabled: true,
          onPress: Message.Chose({ action: "Restore", entry }),
        })
          .attr("aria-label", `Restore ${name}`)
          .children("Restore"),
        Button(h, {
          tone: "quiet",
          disabled: busy,
          focusableWhenDisabled: true,
          onPress: Message.Chose({ action: "Erase", entry }),
        })
          .attr("aria-label", `Delete permanently ${name}`)
          .children("Delete permanently"),
      ),
    );
}

export const LibraryTrash = Html.component({
  name: "LibraryTrash",
  props: Schema.Struct({ owner: Schema.String, holdsPage: Schema.Boolean }),
  model: Schema.Struct({ chosen: Schema.NullOr(Chosen) }),
  message: Message,
  queries: {
    trash: { query: ReadTrash, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => ({ chosen: null }),
    update: {
      Chose: ($, chosen) => $.evolve({ chosen }),
      Cancelled: ($) => $.evolve({ chosen: null }),
      Removed: ($) =>
        $.evolve({ chosen: null }).run(HtmlCommand.focus(heading, () => Component.noop)),
      Retried: ($) => $.run(refreshTrash.make({})),
    },
    view: (h, { chosen }) => {
      const trash = keepLoaded(h.queries.trash);
      const entries = AsyncResult.isSuccess(trash) ? trash.value : null;

      const current = chosen && entries && findUnchanged(entries, chosen.entry);
      const failure = failureOf(trash);
      const busy = chosen !== null;

      if (h.props.holdsPage && failure === undefined && entries === null) {
        return LoadingTrash(h, { key: "loading", props: { reason: "Hub" } });
      }

      return trashSection(h, {
        id: libraryTrashId,
        title: "Library",
        heading,
        content: [
          RefreshNotice(h, {
            subject: "the trash",
            results: [h.queries.trash],
            onRetry: Message.Retried(),
          }),
          failure !== undefined &&
            h.div
              .key("failure")
              .class(
                `flex flex-wrap items-center gap-3 px-4 py-3 text-sm wrap-anywhere text-ink-muted ${sectionBody}`,
              )
              .children(
                h.p.attr("role", "alert").children(describeFailure(failure, "load the trash")),
                Button(h, { onPress: Message.Retried() }).children("Try again"),
              ),
          failure === undefined &&
            entries === null &&
            h.div.key("loading").class(sectionBody).children(PanelLoading(h, "Loading the trash…")),
          entries !== null &&
            (entries.length === 0
              ? emptyTrash(h, "No deleted items or versions.")
              : h.ul
                  .key("entries")
                  .attr("aria-label", "Deleted items and versions")
                  .class(trashList)
                  .children(entries.map((entry) => trashedRow(h, entry, busy)))),
          chosen &&
            TrashAction(h, {
              key: "action",
              props: {
                owner: h.props.owner,
                action: chosen.action,
                entry: current ?? chosen.entry,
                gone: entries !== null && !current,
              },
              onEmit: (event) => event,
            }),
        ],
      });
    },
  })
  .pipe(Component.provide(ReadTrash.layer));
