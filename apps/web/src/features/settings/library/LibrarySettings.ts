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
import { saveFailure, SaveState, SaveStatus } from "#/ui/SaveState.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { SidebarPage } from "#/ui/SidebarLayout.ts";
import {
  LibrarySettings as Settings,
  LibraryUsage,
  maximumFileBytes,
  MissingLibraryFiles,
} from "@fleetfrog/protocol/library/libraryItem";

import { unavailableNotice } from "../../library/unavailableNotice.ts";

const gigabyte = 1_000_000_000;

class UsageUnread extends Schema.TaggedError<UsageUnread, { readonly brand: unique symbol }>()(
  "UsageUnread",
  { cause: Schema.Defect() },
) {}

class ReadUsage extends Query.Service<ReadUsage>()("LibrarySettings/usage", {
  args: {},
  success: LibraryUsage,
  reactivityKeys: () => ["librarySettings"],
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

const limitInput = Html.ref("Maximum upload size", "input");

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
                  : settingsLoadingMark(h, "Hub"),
              ]
            : [
                usage.unavailable !== null && unavailableNotice(h, usage.unavailable),
                SettingsSection(h, {
                  title: "Storage",
                  status: SaveStatus(h, { state: saving ? SaveState.Saving() : state }),
                  children: [
                    SettingsRow(h, {
                      title: "Maximum upload size",
                      htmlFor: "maximum-upload-size",
                      control: h.span
                        .class("flex items-center gap-2 text-sm max-xs:flex-wrap")
                        .children(
                          h.input
                            .ref(limitInput)
                            .attrs({
                              id: "maximum-upload-size",
                              type: "number",
                              inputmode: "decimal",
                              min: String(lowest / gigabyte),
                              max: String(highest / gigabyte),
                              step: "any",
                              required: "",
                              "aria-describedby": invalid ? "maximum-upload-size-error" : undefined,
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
                            .attrs({ id: "maximum-upload-size-error", role: "alert" })
                            .class("text-sm text-danger")
                            .children(
                              `Enter a size from ${lowest / gigabyte} to ${(highest / gigabyte).toLocaleString()} GB.`,
                            ),
                        ],
                      }),
                    }),
                    SettingsRow(h, {
                      title: "Storage used",
                      control: h.p
                        .class("text-sm tabular-nums sm:text-end")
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
                      title: "Missing files",
                      children: [
                        h.p
                          .class("px-5 py-4 max-xs:px-3 text-sm text-ink-muted")
                          .children("Copy these back into the Library’s folder from a backup."),
                        h.ul.class("divide-y divide-line text-sm").children(
                          without.map(({ item, title, version, paths }) =>
                            h.li
                              .key(`${item}-${version}`)
                              .class("px-5 py-3 max-xs:px-3 wrap-anywhere max-xs:wrap-break-word")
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
