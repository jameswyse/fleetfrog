import { Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { ArrowLeft } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { keepLoaded } from "#/rpc/keepLoaded.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { Icon } from "#/ui/Icon.ts";
import { RefreshNotice } from "#/ui/RefreshNotice.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { LibraryTarget, type LibraryTrash } from "@fleetfrog/protocol/library/libraryItem";

import { emptyPanel } from "../../overview/overviewFeedback.ts";
import { failureOf } from "../../sessions/sessionFailure.ts";
import { instant } from "../../sessions/sessionsView.ts";
import { describeFailure } from "../libraryFailure.ts";
import { ReadTrash, refreshTrash } from "../libraryQueries.ts";
import { kinds } from "../libraryTypes.ts";
import { ChangeItem, ChangeOutcome, ItemChange } from "./ChangeItem.ts";

type Trashed = (typeof LibraryTrash.Type)[number];

const Erasure = Schema.Struct({ target: LibraryTarget, name: Schema.String });

const Message = UiSchema.TaggedEnum({
  Requested: { change: ItemChange, target: LibraryTarget, name: Schema.String },
  AskedToErase: Erasure.fields,
  Cancelled: {},
  Finished: { name: Schema.String, outcome: ChangeOutcome },
  Retried: {},
});
type Message = typeof Message.Type;

const heading = Html.ref("Library trash", "h1");
const day = new Intl.DateTimeFormat(undefined, { dateStyle: "medium" });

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
    .class("flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3")
    .children(
      Icon(h, kinds[kind].icon, "text-ink-muted"),
      h.div.class("min-w-0 flex-1 max-sm:basis-48").children(
        h.p.class("wrap-anywhere").children(
          h.a
            .attrs({ href: AppRoute.LibraryItem.href({ params: { item } }), dir: "auto" })
            .class("font-semibold hover:text-accent-text hover:underline")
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
            ` · kept until ${day.format(new Date(erasedAfter))}`,
          ),
      ),
      h.div.class("flex flex-wrap gap-2").children(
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

export const LibraryTrashPage = Html.component({
  name: "LibraryTrashPage",
  props: Schema.Struct({ owner: Schema.String, overview: AppRoute.subset(["Library"]) }),
  model: Schema.Struct({
    erasing: Schema.NullOr(Erasure),
    done: Schema.NullOr(Schema.String),
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
  queries: { trash: { query: ReadTrash, args: ({ props }) => ({ owner: props.owner }) } },
})
  .make({
    init: () => ({ erasing: null, done: null, problem: null }),
    update: {
      Requested: ($, { change, target, name }) =>
        $.evolve({ done: null, problem: null }).run(
          Command.map(ChangeItem.make({ owner: $.props.owner, change, target }), (outcome) =>
            Message.Finished({ name, outcome }),
          ),
        ),
      AskedToErase: ($, erasing) => $.evolve({ erasing, done: null, problem: null }),
      Cancelled: ($) => $.evolve({ erasing: null }),
      Finished: ($, { name, outcome }) =>
        ChangeOutcome.match(outcome, {
          Changed: ({ change }) =>
            $.evolve({
              erasing: null,
              done:
                change === "RestoreToLibrary"
                  ? `Restored ${name}.`
                  : `Permanently deleted ${name}.`,
            }).run(HtmlCommand.focus(heading, () => Component.noop)),
          Refused: ({ message }) => $.evolve({ erasing: null, problem: message }),
        }),
      Retried: ($) => $.run(refreshTrash.make({})),
    },
    head: () => [Head.title("Library trash · FleetFrog")],
    view: (h, { erasing, done, problem }) => {
      const trash = keepLoaded(h.queries.trash);
      const entries = AsyncResult.isSuccess(trash) ? trash.value : null;
      const failure = failureOf(trash);
      const busy = h.isRunning(ChangeItem);

      return h.div
        .class("mx-auto w-full max-w-repositories flex-1 space-y-4 px-4 pt-4 pb-16 sm:px-8")
        .children(
          h.div.class("flex items-center gap-2").children(
            h.a
              .attrs({
                href: AppRoute.print(h.props.overview),
                "aria-label": "Back to the Library",
                title: "Back to the Library",
              })
              .class(
                "-ms-2 grid size-9 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
              )
              .children(Icon(h, ArrowLeft, "size-4.5 rtl:-scale-x-100")),
            h.div.children(
              h.h1
                .ref(heading)
                .attrs({ tabindex: "-1", autofocus: "" })
                .class("text-lg leading-snug font-semibold")
                .children("Trash"),
              h.p
                .attr("role", "status")
                .class("text-[0.8125rem] text-ink-muted")
                .children(done ?? "Deleted items and versions stay here for 30 days."),
            ),
          ),
          problem !== null &&
            h.p.key("problem").attr("role", "alert").class("text-sm text-danger").children(problem),
          RefreshNotice(h, {
            subject: "the trash",
            results: [h.queries.trash],
            onRetry: Message.Retried(),
          }),
          failure !== undefined &&
            h.div
              .key("failure")
              .class(emptyPanel)
              .children(
                h.p.attr("role", "alert").children(describeFailure(failure, "load the trash")),
                Button(h, { onPress: Message.Retried() }).children("Try again"),
              ),
          failure === undefined &&
            entries === null &&
            h.p
              .key("loading")
              .class("py-16 text-center text-sm text-ink-muted")
              .children("Loading the trash…"),
          entries !== null &&
            (entries.length === 0
              ? h.div
                  .key("empty")
                  .class(emptyPanel)
                  .children(
                    h.p.class("font-semibold text-ink").children("The trash is empty"),
                    h.p.children("Items and versions you delete from the Library appear here."),
                  )
              : h.ul
                  .key("entries")
                  .attr("aria-label", "Deleted items and versions")
                  .class("divide-y divide-line rounded-xl border border-line bg-surface text-sm")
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
        );
    },
  })
  .pipe(Component.provide([ReadTrash.layer, ChangeItem.layer]));
