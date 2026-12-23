import { Effect, Option, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Query, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { Hub } from "#/rpc/Hub.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { ClientError, OwnerClient } from "#/rpc/OwnerClient.ts";
import { formatBytes } from "#/ui/formatBytes.ts";
import { settingsLoadingMark } from "#/ui/Loading.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import {
  LibrarySettings as Settings,
  LibraryUsage,
  maximumFileBytes,
  MissingLibraryFiles,
} from "@fleetfrog/protocol/library/libraryItem";

import { unavailableNotice } from "../../library/unavailableNotice.ts";
import { saveFailure, SaveState, SaveStatus } from "../SaveState.ts";
import { SettingsRow, SettingsSection } from "../SettingsSection.ts";

const gigabyte = 1_000_000_000;

class UsageUnread extends Schema.TaggedError<UsageUnread, { readonly brand: unique symbol }>()(
  "UsageUnread",
  { cause: Schema.Defect() },
) {}

class ReadUsage extends Query.Service<ReadUsage>()("LibrarySettings/usage", {
  args: {},
  success: LibraryUsage,
  error: UsageUnread,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => () =>
        hub
          .watch((client) => Stream.fromEffect(client.ReadLibraryUsage()))
          .pipe(
            Stream.runHead,
            Effect.flatMap(Effect.fromOption),
            Effect.flatMap((read) =>
              read._tag === "Ready" ? Effect.succeed(read.value) : Effect.fail(read.message),
            ),
            Effect.mapError((cause) => new UsageUnread({ cause })),
          ),
    ),
  );
}

class ReadMissing extends Query.Service<ReadMissing>()("LibrarySettings/missing", {
  args: { owner: Schema.String },
  success: MissingLibraryFiles,
  error: ClientError,
  staleTime: "30 seconds",
  refetchInterval: "30 seconds",
}) {
  static readonly layer = this.toLayer(({ owner }) =>
    OwnerClient.use((api) => api.request(owner, (client) => client("MissingLibraryFiles", {}))),
  );
}

class SaveLimit extends Command.Service<SaveLimit>()("LibrarySettings/save", {
  args: LibraryUsage.fields,
  success: Schema.Void,
  error: SaveState,
  invalidates: () => [ReadUsage.entry({})],
  writes: (_, usage) => [ReadUsage.set({}, usage)],
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ maximumFileBytes: limit }) =>
          hub
            .write((client) => client.SetLibrarySettings({ settings: { maximumFileBytes: limit } }))
            .pipe(Effect.mapError(saveFailure)),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Typed: { value: Schema.String },
  PressedEnter: {},
  Left: {},
  Finished: { state: SaveState },
});

const limitInput = Html.ref("Largest Library file", "input");

const parseLimit = (typed: string) =>
  typed.trim() === ""
    ? Option.none()
    : Schema.decodeOption(Settings)({
        maximumFileBytes: Math.round(Number(typed) * gigabyte),
      });

const { lowest, highest } = maximumFileBytes;

export const LibrarySettings = Html.component({
  name: "LibrarySettings",
  props: Schema.Struct({ owner: Schema.String }),
  model: Schema.Struct({
    draft: Schema.NullOr(Schema.String),
    invalid: Schema.Boolean,
    state: SaveState,
  }),
  message: Message,
  queries: {
    usage: { query: ReadUsage, args: () => ({}) },
    missing: { query: ReadMissing, args: ({ props }) => ({ owner: props.owner }) },
  },
})
  .make({
    init: () => ({ draft: null, invalid: false, state: SaveState.Idle() }),
    update: {
      Typed: ($, { value }) => $.evolve({ draft: value }),
      PressedEnter: ($) => $.run(HtmlCommand.blur(limitInput, () => Component.noop)),
      Left: ($) => {
        const { draft } = $.model;
        const usage = loadedValue($.queries.usage);

        if (draft === null || usage === null) {
          return $.model;
        }

        const limit = parseLimit(draft);

        if (Option.isNone(limit)) {
          return $.evolve({ invalid: true });
        }

        return limit.value.maximumFileBytes === usage.maximumFileBytes
          ? $.evolve({ draft: null, invalid: false })
          : $.evolve({ invalid: false }).run(
              SaveLimit.make({ ...usage, ...limit.value }).pipe(
                Command.match({
                  onSuccess: () => Message.Finished({ state: SaveState.Saved() }),
                  onFailure: (state) => Message.Finished({ state }),
                }),
              ),
            );
      },
      Finished: ($, { state }) => $.evolve({ draft: null, state }),
    },
    view: (h, { draft, invalid, state }) => {
      const { usage: read, missing } = h.queries;
      const usage = loadedValue(read);
      const without = loadedValue(missing) ?? [];
      const saving = h.isRunning(SaveLimit);

      return SidebarPage(h, {
        title: "Library",
        content:
          usage === null
            ? [
                AsyncResult.isFailure(read)
                  ? h.p
                      .key("failure")
                      .attr("role", "alert")
                      .class("py-16 text-center text-sm text-ink-muted")
                      .children(
                        "Couldn’t load these settings. FleetFrog tries again every 30 seconds.",
                      )
                  : settingsLoadingMark(h),
              ]
            : [
                usage.unavailable !== null && unavailableNotice(h, usage.unavailable),
                SettingsSection(h, {
                  title: "Files for every account",
                  status: SaveStatus(h, { state: saving ? SaveState.Saving() : state }),
                  children: [
                    SettingsRow(h, {
                      title: "Largest file",
                      description:
                        "The Library refuses a bigger file. Files already saved aren’t affected.",
                      htmlFor: "largest-file",
                      control: h.span.class("flex items-center gap-2 text-sm").children(
                        h.input
                          .ref(limitInput)
                          .attrs({
                            id: "largest-file",
                            type: "number",
                            inputmode: "decimal",
                            min: String(lowest / gigabyte),
                            max: String(highest / gigabyte),
                            step: "any",
                            required: "",
                            "aria-describedby":
                              "largest-file-description" + (invalid ? " largest-file-error" : ""),
                            "aria-invalid": invalid ? "true" : undefined,
                          })
                          .disabled(saving)
                          .value(draft ?? String(usage.maximumFileBytes / gigabyte))
                          .on("input", ({ value }) => Message.Typed({ value }))
                          .on("keydown", ({ key, composing }) =>
                            key === "Enter" && !composing ? Message.PressedEnter() : undefined,
                          )
                          .on("blur", Message.Left())
                          .class(
                            "min-h-9 w-24 rounded-md border border-line bg-canvas px-2.5 text-end tabular-nums aria-invalid:border-danger disabled:opacity-60",
                          ),
                        h.span.class("text-ink-muted").children("GB"),
                      ),
                      ...(invalid && {
                        children: [
                          h.p
                            .attrs({ id: "largest-file-error", role: "alert" })
                            .class("text-sm text-danger")
                            .children(
                              `Enter a size from ${lowest / gigabyte} to ${(highest / gigabyte).toLocaleString()} GB.`,
                            ),
                        ],
                      }),
                    }),
                    SettingsRow(h, {
                      title: "Storage used",
                      description: "Every version, including anything in the trash.",
                      control: h.p
                        .class("text-end text-sm tabular-nums")
                        .children(
                          formatBytes(usage.used),
                          usage.free !== null &&
                            h.span
                              .class("block text-[0.8125rem] text-ink-muted")
                              .children(`${formatBytes(usage.free)} free`),
                        ),
                    }),
                  ],
                }),
                AsyncResult.isFailure(missing) &&
                  h.p
                    .key("unchecked")
                    .attr("role", "status")
                    .class("px-1 text-sm text-ink-muted")
                    .children(
                      "Couldn’t check for missing files. FleetFrog tries again every 30 seconds.",
                    ),
                without.length > 0 &&
                  h.div.key("missing").children(
                    SettingsSection(h, {
                      title: "Files missing from your items",
                      children: [
                        h.p
                          .class("px-5 py-4 text-sm text-ink-muted")
                          .children(
                            "FleetFrog knows about these files but can’t find them in the Library’s folder. Copy them back from a backup and they show again.",
                          ),
                        h.ul.class("divide-y divide-line text-sm").children(
                          without.map(({ item, title, version, paths }) =>
                            h.li
                              .key(`${item}-${version}`)
                              .class("px-5 py-3 wrap-anywhere")
                              .children(
                                h.a
                                  .attrs({
                                    href: AppRoute.LibraryVersion.href({
                                      params: { item, version },
                                    }),
                                    dir: "auto",
                                  })
                                  .class("font-medium text-accent-text hover:underline")
                                  .children(title),
                                ` · Version ${version}`,
                                h.p.class("text-ink-muted").children(paths.join(", ")),
                              ),
                          ),
                        ),
                      ],
                    }),
                  ),
              ],
      });
    },
  })
  .pipe(Component.provide([ReadUsage.layer, ReadMissing.layer, SaveLimit.layer]));
