import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";

import { AppRoute, libraryTrashId } from "#/app/routes.ts";
import { keepLoaded } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { dateOnly } from "#/ui/dateFormats.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { recoveryActions, recoveryDetails, recoveryRow } from "#/ui/recoveryRow.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { sectionBody } from "#/ui/sectionBand.ts";
import {
  LibraryTarget,
  type LibraryTrash as TrashedItems,
} from "@fleetfrog/protocol/library/libraryItem";

import { describeFailure } from "../library/libraryFailure.ts";
import { ReadTrash, refreshTrash } from "../library/libraryQueries.ts";
import { kinds } from "../library/libraryTypes.ts";
import { ChangeItem, ChangeOutcome, ItemChange } from "../library/trash/ChangeItem.ts";
import { failureOf } from "../sessions/sessionFailure.ts";
import { instant } from "../sessions/sessionsView.ts";
import { emptyTrash, LoadingTrash, trashList, trashSection } from "./trashSection.ts";

type Trashed = (typeof TrashedItems.Type)[number];

const Erasure = Schema.Struct({ target: LibraryTarget, name: Schema.String });

const Message = UiSchema.TaggedEnum({
  Requested: { change: ItemChange, target: LibraryTarget, name: Schema.String },
  AskedToErase: Erasure.fields,
  Cancelled: {},
  Finished: { name: Schema.String, outcome: ChangeOutcome },
  Retried: {},
});
type Message = typeof Message.Type;

const heading = Html.ref("Library trash", "h2");

const nameOf = ({ title, version }: Trashed) =>
  version === null ? title : `version ${version} of ${title}`;

function trashedRow(h: Html.H<Message>, entry: Trashed, busy: boolean) {
  const { item, version, title, kind, size, versions, trashedAt, erasedAfter } = entry;
  const key = `${item}-${version ?? "item"}`;
  const deleted = instant(trashedAt);
  const target = { item, version };
  const name = nameOf(entry);

  return h.li
    .key(key)
    .class(recoveryRow)
    .children(
      Icon(h, kinds[kind].icon, "text-ink-muted"),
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
        ),
        h.p
          .class("text-[0.8125rem] text-ink-muted")
          .children(
            version === null && versions > 1
              ? `${kinds[kind].name}, ${versions.toLocaleString()} versions`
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
          onPress: Message.Requested({ change: "RestoreToLibrary", target, name }),
        })
          .attr("aria-label", `Restore ${name}`)
          .children("Restore"),
        Button(h, {
          tone: "quiet",
          disabled: busy,
          focusableWhenDisabled: true,
          onPress: Message.AskedToErase({ target, name }),
        })
          .attr("aria-label", `Delete permanently ${name}`)
          .children("Delete permanently"),
      ),
    );
}

const trashChange = notice("library-trash");

export const LibraryTrash = Html.component({
  name: "LibraryTrash",
  props: Schema.Struct({ owner: Schema.String, holdsPage: Schema.Boolean }),
  model: Schema.Struct({ erasing: Schema.NullOr(Erasure) }),
  message: Message,
  reads: { toasts: { provider: ToastProvider, optional: true } },
  queries: { trash: { query: ReadTrash, args: ({ props }) => ({ owner: props.owner }) } },
})
  .make({
    init: () => ({ erasing: null }),
    update: {
      Requested: ($, { change, target, name }) =>
        $.send(ToastProvider, trashChange.cleared).run(
          Command.map(ChangeItem.make({ owner: $.props.owner, change, target }), (outcome) =>
            Message.Finished({ name, outcome }),
          ),
        ),
      AskedToErase: ($, erasing) => $.evolve({ erasing }).send(ToastProvider, trashChange.cleared),
      Cancelled: ($) => $.evolve({ erasing: null }),
      Finished: ($, { name, outcome }) =>
        ChangeOutcome.match(outcome, {
          Changed: ({ change }) =>
            $.evolve({ erasing: null })
              .send(
                ToastProvider,
                trashChange.confirmed(
                  change === "RestoreToLibrary"
                    ? `Restored ${name}`
                    : `Permanently deleted ${name}`,
                ),
              )
              .run(HtmlCommand.focus(heading, () => Component.noop)),
          Refused: ({ message }) =>
            $.evolve({ erasing: null }).send(ToastProvider, trashChange.failed(message)),
        }),
      Retried: ($) => $.run(refreshTrash.make({})),
    },
    view: (h, { erasing }) => {
      const trash = keepLoaded(h.queries.trash);
      const entries = AsyncResult.isSuccess(trash) ? trash.value : null;
      const failure = failureOf(trash);
      const busy = h.isRunning(ChangeItem);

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
          erasing !== null &&
            Dialog(h, {
              key: "erase",
              title: `Permanently delete ${erasing.name}?`,
              open: true,
              onClose: Message.Cancelled(),
              dismissible: !busy,
              content: [
                h.div.class("space-y-4 text-sm").children(
                  h.p.children(
                    "Its files are erased from the Library’s storage. You can’t undo this.",
                  ),
                  h.div.class("flex flex-wrap justify-end gap-2").children(
                    Button(h, {
                      tone: "quiet",
                      disabled: busy,
                      focusableWhenDisabled: true,
                      onPress: Message.Cancelled(),
                    }).children("Cancel"),
                    Button(h, {
                      tone: "danger",
                      disabled: busy,
                      focusableWhenDisabled: true,
                      onPress: Message.Requested({ change: "EraseFromLibrary", ...erasing }),
                    }).children("Delete permanently"),
                  ),
                ),
              ],
            }),
        ],
      });
    },
  })
  .pipe(Component.provide([ReadTrash.layer, ChangeItem.layer]));
