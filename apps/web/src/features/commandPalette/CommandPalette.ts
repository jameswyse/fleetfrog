import { Effect, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlSubscription } from "effect/ui/html";
import { ToastProvider } from "effect/ui/kit";
import { Search, X } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { DialogFrame } from "#/ui/DialogFrame.ts";
import { Icon } from "#/ui/Icon.ts";
import { PanelLoading } from "#/ui/Loading.ts";
import { notice } from "#/ui/notice.ts";
import { onApple } from "#/ui/onApple.ts";
import { SaveState } from "#/ui/SaveState.ts";
import { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";
import { Role } from "@fleetfrog/protocol/domain/user";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { SavePreference } from "../preferences/SavePreference.ts";
import { SearchText } from "../sessions/sessionQueries.ts";
import { placeKey } from "./placeKey.ts";
import { loadVisits, saveVisit } from "./visits.ts";

const PaletteSearch = Component.lazy("PaletteSearch", () =>
  import("./PaletteSearch.ts").then((module) => module.PaletteSearch),
);

const Opening = Schema.Struct({ visits: Schema.Array(Schema.String), dark: Schema.Boolean });

const Message = UiSchema.TaggedEnum({
  Toggled: {},
  Opened: { opening: Opening },
  Closed: {},
  Moved: {},
  Went: { route: AppRoute },
  Changed: { patch: PreferencesPatch },
  FinishedSave: { state: SaveState },
  AskedSessions: { text: SearchText },
});

const Events = UiSchema.TaggedEnum({ AskedSessions: { text: SearchText } });

const viewer = Schema.String;

const open = Command.make(
  "CommandPalette/open",
  { args: { viewer, scheme: Schema.NullOr(Schema.Literals(["light", "dark"])) } },
  ({ viewer: owner, scheme }) =>
    Effect.promise(() => PaletteSearch.preload().catch(() => undefined)).pipe(
      Effect.map(() =>
        Message.Opened({
          opening: {
            visits: loadVisits(owner),
            dark:
              scheme === null
                ? window.matchMedia("(prefers-color-scheme: dark)").matches
                : scheme === "dark",
          },
        }),
      ),
    ),
);

const remember = Command.make(
  "CommandPalette/remember",
  { args: { viewer, place: Schema.String } },
  ({ viewer: owner, place }) => Effect.sync(() => saveVisit(owner, place)),
);

const isSamePage = (a: AppRoute, b: AppRoute) => AppRoute.print(a) === AppRoute.print(b);

const saved = notice("command-palette");
const shortcut = onApple ? "⌘K" : "Ctrl K";
const modifier = onApple ? { meta: true } : { ctrl: true };

export const CommandPalette = Html.component({
  name: "CommandPalette",
  props: Schema.Struct({
    route: AppRoute,
    owner: Schema.NullOr(Schema.String),
    access: Schema.Union([Role, Schema.Literal("Open")]),
  }),
  model: Schema.Struct({ opening: Schema.NullOr(Opening), returnsFocus: Schema.Boolean }),
  message: Message,
  events: Events,
  reads: { toasts: ToastProvider },
  queries: { preferences: { query: CurrentPreferences, args: () => ({}) } },
})
  .make({
    init: ($) =>
      $.set({ opening: null, returnsFocus: true }).run(
        remember
          .make({ viewer: $.props.owner ?? "open", place: placeKey($.props.route) })
          .pipe(Command.asNoop),
      ),
    onPropsChange: ({ route }, previous) =>
      placeKey(route) === placeKey(previous.route) ? undefined : Message.Moved(),
    update: {
      Toggled: ($) => {
        if ($.model.opening !== null) {
          return $.set({ opening: null, returnsFocus: true });
        }

        const { preferences } = $.queries;

        const { colorScheme } = AsyncResult.isSuccess(preferences)
          ? preferences.value
          : { colorScheme: "system" as const };

        return $.run(
          open.make({
            viewer: $.props.owner ?? "open",
            scheme: colorScheme === "system" ? null : colorScheme,
          }),
        );
      },
      Opened: ($, { opening }) => $.set({ opening, returnsFocus: true }),
      Closed: ($) => $.set({ opening: null, returnsFocus: true }),
      Moved: ($) =>
        $.set({ opening: null, returnsFocus: false }).run(
          remember
            .make({ viewer: $.props.owner ?? "open", place: placeKey($.props.route) })
            .pipe(Command.asNoop),
        ),
      Went: ($, { route }) =>
        $.set({ opening: null, returnsFocus: isSamePage(route, $.props.route) }).run(
          Router.push(AppRoute, route).pipe(Command.asNoop),
        ),
      Changed: ($, { patch }) =>
        $.set({ opening: null, returnsFocus: true })
          .send(ToastProvider, saved.cleared)
          .run(
            Command.map(SavePreference.make({ patch }), (state) => Message.FinishedSave({ state })),
          ),
      FinishedSave: ($, { state }) =>
        state._tag === "Failed" ? $.send(ToastProvider, saved.failed(state.message)) : $.model,
      AskedSessions: ($, { text }) =>
        $.set({
          opening: null,
          returnsFocus: isSamePage(AppRoute.Sessions(), $.props.route),
        }).emit(Events.AskedSessions({ text })),
    },
    subscriptions: ({ model }) => [
      HtmlSubscription.shortcuts(
        ["k", "K"].map((key) => ({
          key,
          ...modifier,
          shift: false,
          whileTyping: true,
          whileModal: model.opening !== null,
          message: Message.Toggled(),
        })),
      ),
    ],
    view: (h, { opening, returnsFocus }) => {
      const { route, owner, access } = h.props;

      return h.div.class("contents").children(
        h.button
          .attrs({
            type: "button",
            "aria-label": "Search everything",
            "aria-haspopup": "dialog",
            "aria-keyshortcuts": onApple ? "Meta+K" : "Control+K",
            title: `Search everything (${shortcut})`,
          })
          .on("click", Message.Toggled())
          .class(
            "flex size-10 shrink-0 items-center justify-center gap-2 rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink max-xs:w-8 lg:h-9 lg:w-auto lg:border lg:border-line lg:px-2.5",
          )
          .children(
            Icon(h, Search),
            h.kbd
              .attr("aria-hidden", "true")
              .class("font-sans text-xs max-lg:hidden")
              .children(shortcut),
          ),
        DialogFrame(h, {
          key: "palette",
          open: opening !== null,
          onClose: Message.Closed(),
          closesOnPressOutside: true,
          returnFocus: returnsFocus,
          className:
            "relative mx-auto mt-[12dvh] flex h-[min(30rem,76dvh)] w-[min(40rem,calc(100vw-2rem))] flex-col overflow-hidden rounded-xl border max-sm:mt-2 max-sm:h-[min(26rem,50dvh)] max-sm:w-[calc(100vw-1rem)]",
          content: (dialog) => [
            dialog.title(h.h2.class("sr-only")).children("Search everything"),
            opening !== null &&
              PaletteSearch(h, {
                key: "search",
                props: { owner, access, here: placeKey(route), ...opening },
                onEmit: (event) => event,
                fallback: ({ _tag }) =>
                  _tag === "Failure"
                    ? h.p
                        .attr("role", "alert")
                        .class("px-4 py-6 pe-12 text-sm text-ink-muted")
                        .children(
                          "Unable to load search. Check your connection and reload the page.",
                        )
                    : PanelLoading(h, "Loading search…", "py-6"),
              }),
            dialog
              .close(
                h.button
                  .attr("aria-label", "Close")
                  .class(
                    "absolute end-2 top-2 grid size-9 place-items-center rounded-md text-ink-muted hover:bg-surface-raised hover:text-ink",
                  ),
              )
              .children(Icon(h, X)),
          ],
        }),
      );
    },
  })
  .pipe(Component.provide(SavePreference.layer));
