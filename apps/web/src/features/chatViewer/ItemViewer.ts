import { Effect, Schema } from "effect";
import { Command, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ChevronLeft, ChevronRight, CloudOff, Maximize, Minimize } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { FrogMark } from "#/ui/Logo.ts";
import { escapeRegion, pageEscape } from "#/ui/pageEscape.ts";
import { addressUnder, LibraryVersion } from "@fleetfrog/protocol/library/libraryItem";
import { ShownFiles, ShownItem, type ShownFile } from "@fleetfrog/protocol/library/shownItem";

import { kinds } from "../library/libraryTypes.ts";
import { FileView } from "../library/preview/FileView.ts";
import { tallestReading } from "../library/preview/measureHeight.ts";
import { otherFirstRow, otherView } from "../library/preview/otherView.ts";
import { previewLoading, previewNotice } from "../library/preview/previewNotice.ts";
import { previewAdvice } from "../library/preview/previewPlace.ts";
import { ChatHost } from "./ChatHost.ts";
import { openInFleetFrog } from "./openInFleetFrog.ts";
import { filesToolBeside, readFiles } from "./shownResult.ts";

const Trouble = UiSchema.TaggedEnum({
  Disconnected: {},
  Refused: { reason: Schema.String },
  Unshown: {},
});
type Trouble = typeof Trouble.Type;

const State = UiSchema.TaggedEnum({ Opening: {}, Showing: {}, Troubled: { trouble: Trouble } });

const untroubled = (state: typeof State.Type) => ({
  reopened: false,
  state: state._tag === "Opening" ? state : State.Showing(),
});

const Message = UiSchema.TaggedEnum({
  OpenedFiles: { files: ShownFiles },
  FailedToOpen: { filesTool: Schema.String, trouble: Trouble },
  FoundTool: {},
  FailedFile: {},
  ChoseFile: { path: Schema.String },
  Retried: {},
  ToggledSource: {},
  ToggledFirstRow: {},
  ChangedScreen: { filled: Schema.Boolean },
  Measured: { height: Schema.Finite },
});
type Message = typeof Message.Type;

const EscapeFullScreen = pageEscape(
  "ChatViewer/escapeFullScreen",
  Message.ChangedScreen({ filled: false }),
  () => true,
);

export class OpenFiles extends Command.Service<OpenFiles>()("ChatViewer/openFiles", {
  args: { filesTool: Schema.String, ...LibraryVersion.fields },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      ChatHost,
      ({ callTool }) =>
        ({ filesTool, item, version }) =>
          callTool(filesTool, { item, version }).pipe(
            Effect.map((result) => {
              const { files, reason } = readFiles(result);

              if (files !== null) {
                return Message.OpenedFiles({ files });
              }

              const trouble =
                reason === null ? Trouble.Disconnected() : Trouble.Refused({ reason });

              return Message.FailedToOpen({ filesTool, trouble });
            }),
            Effect.orElseSucceed(() =>
              Message.FailedToOpen({ filesTool, trouble: Trouble.Disconnected() }),
            ),
          ),
    ),
  );
}

export class FillScreen extends Command.Service<FillScreen>()("ChatViewer/fillScreen", {
  args: { filled: Schema.Boolean },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      ChatHost,
      ({ fillScreen }) =>
        ({ filled }) =>
          fillScreen(filled),
    ),
  );
}

export class SetHeight extends Command.Service<SetHeight>()("ChatViewer/setHeight", {
  args: { height: Schema.Finite, several: Schema.Boolean },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      ChatHost,
      ({ setHeight, growTo }) =>
        ({ height, several }) =>
          several ? growTo(height) : setHeight(height),
    ),
  );
}

const barHeight = 44;

const Props = Schema.Struct({
  item: ShownItem,
  files: Schema.NullOr(ShownFiles),
  tool: Schema.NullOr(Schema.String),
  filled: Schema.Boolean,
  canFill: Schema.Boolean,
});

const openFiles = ({ tool, item: { item, version } }: typeof Props.Type) =>
  OpenFiles.make({ filesTool: filesToolBeside(tool), item, version });

const barButton =
  "grid size-8 shrink-0 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink";

export const ItemViewer = Html.component({
  name: "ItemViewer",
  props: Props,
  model: Schema.Struct({
    files: Schema.NullOr(ShownFiles),
    path: Schema.NullOr(Schema.String),
    reopened: Schema.Boolean,
    showsSource: Schema.Boolean,
    firstRowIsData: Schema.Boolean,
    state: State,
  }),
  message: Message,
}).make({
  init: ($) => {
    const { files } = $.props;

    const model = {
      files,
      path: null,
      reopened: false,
      showsSource: false,
      firstRowIsData: false,
    };

    return files === null
      ? $.set({ ...model, state: State.Opening() }).run(openFiles($.props))
      : $.set({ ...model, state: State.Showing() });
  },
  onPropsChange: ({ tool }, previous) =>
    filesToolBeside(tool) === filesToolBeside(previous.tool) ? undefined : Message.FoundTool(),
  update: {
    OpenedFiles: ($, { files }) => $.evolve({ files, state: State.Showing() }),
    FailedToOpen: ($, { filesTool, trouble }) =>
      filesTool === filesToolBeside($.props.tool)
        ? $.evolve({ state: State.Troubled({ trouble }) })
        : $.run(openFiles($.props)),
    FoundTool: ($) =>
      $.model.state._tag === "Troubled"
        ? $.evolve({ state: State.Opening() }).run(openFiles($.props))
        : $.model,
    FailedFile: ($) =>
      $.model.reopened
        ? $.evolve({ state: State.Troubled({ trouble: Trouble.Unshown() }) })
        : $.evolve({ reopened: true, state: State.Opening() }).run(openFiles($.props)),
    ChoseFile: ($, { path }) =>
      $.evolve({
        ...untroubled($.model.state),
        path,
        showsSource: false,
        firstRowIsData: false,
      }),
    Retried: ($) =>
      $.model.files === null
        ? $.evolve({ state: State.Opening() }).run(openFiles($.props))
        : $.evolve({ reopened: false, state: State.Showing() }),
    ToggledSource: ($) =>
      $.evolve({ ...untroubled($.model.state), showsSource: !$.model.showsSource }),
    ToggledFirstRow: ($) => $.evolve({ firstRowIsData: !$.model.firstRowIsData }),
    ChangedScreen: ($, { filled }) => $.run(FillScreen.make({ filled })),
    Measured: ($, { height }) =>
      $.run(
        SetHeight.make({
          height: Math.min(tallestReading, barHeight + height),
          several: ($.model.files?.files.length ?? 0) > 1,
        }),
      ),
  },
  view: (h, { files, path, showsSource, firstRowIsData, state }) => {
    const { item, filled, canFill } = h.props;
    const listed = files?.files ?? [];
    const file = listed.find((other) => other.path === path) ?? files?.lead;
    const position = listed.findIndex((listedFile) => listedFile.path === file?.path);
    const other = file === undefined ? null : otherView(file, { showsText: showsSource });

    const otherRow =
      file === undefined
        ? null
        : otherFirstRow(file, { showsText: showsSource, firstRowIsData, place: "chat" });

    const addressed = (shown: ShownFile) => ({
      ...shown,
      version: item.version,
      address: addressUnder(files?.address ?? "", shown.path),
    });

    const more = files !== null && files.fileCount > listed.length ? "+" : "";
    const count = listed.length > 1 ? `${position + 1} of ${listed.length}${more}` : null;

    const step = (by: 1 | -1) => {
      const next = listed.at((position + by) % listed.length);
      const label = by === 1 ? "Next file" : "Previous file";

      return h.button
        .key(label)
        .attrs({ type: "button", "aria-label": label, title: label })
        .on("click", Message.ChoseFile({ path: next?.path ?? "" }))
        .class(barButton)
        .children(Icon(h, by === 1 ? ChevronRight : ChevronLeft));
    };

    const troubled = (found: Trouble) => {
      const again = Button(h, { size: "compact", onPress: Message.Retried() }).children(
        "Try again",
      );

      switch (found._tag) {
        case "Disconnected":
          return previewNotice(
            h,
            CloudOff,
            "The preview didn’t load",
            "This chat isn’t connected to FleetFrog right now. Send a message in the chat, then try again, or open the item in FleetFrog.",
            again,
          );
        case "Refused":
          return previewNotice(h, CloudOff, "The preview didn’t load", found.reason, again);
        case "Unshown":
          return previewNotice(
            h,
            kinds[item.kind].icon,
            file?.path.split("/").at(-1) ?? item.title,
            `This file couldn’t be shown. ${previewAdvice.chat.open}`,
            again,
          );

        default: {
          const _exhaustive: never = found;

          return _exhaustive;
        }
      }
    };

    const main = h.main.class("flex h-full flex-col bg-surface text-sm");

    return (filled ? main.attr(escapeRegion, "").onMount(EscapeFullScreen({})) : main).children(
      h.header
        .key("bar")
        .class("flex h-11 shrink-0 items-center gap-1 border-b border-line ps-3 pe-1.5")
        .children(
          h.span.key("frog").class("me-1.5 shrink-0").children(FrogMark(h, "h-5")),
          h.div
            .key("title")
            .class("min-w-0 flex-1 pe-2 leading-tight")
            .children(
              h.h1
                .attrs({ dir: "auto", title: item.title })
                .class("truncate text-[0.8125rem] font-semibold")
                .children(item.title),
              h.p
                .attrs({ role: "status", title: file?.path })
                .class("truncate text-xs text-ink-muted tabular-nums")
                .children(
                  [item.archived && "Archived", `Version ${item.version}`, count, file?.path]
                    .filter(Boolean)
                    .join(" · "),
                ),
            ),
          count !== null && [step(-1), step(1)],
          otherRow !== null &&
            h.button
              .key("first-row")
              .attrs({ type: "button", "aria-label": otherRow.label, title: otherRow.label })
              .on("click", Message.ToggledFirstRow())
              .class(barButton)
              .children(Icon(h, otherRow.icon)),
          other !== null &&
            h.button
              .key("source")
              .attrs({ type: "button", "aria-label": other.label, title: other.label })
              .on("click", Message.ToggledSource())
              .class(barButton)
              .children(Icon(h, other.icon)),
          openInFleetFrog(h, item.link),
          canFill &&
            h.button
              .key("screen")
              .attrs({
                type: "button",
                "aria-label": filled ? "Leave full screen" : "Fill the screen",
                title: filled ? "Leave full screen" : "Fill the screen",
              })
              .on("click", Message.ChangedScreen({ filled: !filled }))
              .class(barButton)
              .children(Icon(h, filled ? Minimize : Maximize)),
        ),
      state._tag === "Troubled"
        ? h.div
            .key("trouble")
            .attr("role", "status")
            .class("min-h-0 flex-1 overflow-auto bg-canvas")
            .children(troubled(state.trouble))
        : files === null || file === undefined || state._tag === "Opening"
          ? h.div.key("opening").class("min-h-0 flex-1 bg-canvas").children(previewLoading(h))
          : FileView(h, {
              key: files.address,
              props: {
                title: item.title,
                kind: item.kind,
                file: addressed(file),
                showsSource,
                firstRowIsData,
                files: listed.map(addressed),
                place: "chat",
                pageScrolls: !filled,
                wantsPicture: false,
                ticks: null,
              },
              onEmit: {
                ChoseFile: ({ path: chosen }) => Message.ChoseFile({ path: chosen }),
                Pictured: () => undefined,
                Failed: () => Message.FailedFile(),
                Retried: () => undefined,
                Measured: ({ height }) => Message.Measured({ height }),
                ReadHeadings: () => undefined,
                Shown: () => undefined,
                Ticked: () => undefined,
                Changed: () => undefined,
              },
            }),
    );
  },
});
