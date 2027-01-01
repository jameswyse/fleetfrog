import { Option, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Autocomplete } from "effect/ui/kit";
import { MessagesSquare, Search } from "lucide";

import { AppRoute } from "#/app/routes.ts";
import { fleetQuery, currentFleet, repositoryQuery } from "#/rpc/fleetQuery.ts";
import { loadedValue } from "#/rpc/keepLoaded.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { Icon } from "#/ui/Icon.ts";
import { MachineGlyph } from "#/ui/machineIcons/MachineIcon.ts";
import { PickedIcon } from "#/ui/PickedIcon.ts";
import { isPlainClick } from "#/ui/plainClick.ts";
import { plural } from "#/ui/plural.ts";
import { ProjectLabel } from "#/ui/ProjectLabel.ts";
import { FoundNames, longestName, mostNamesRead } from "@fleetfrog/protocol/dashboard/foundNames";
import { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";
import { Role } from "@fleetfrog/protocol/domain/user";

import { CurrentPreferences } from "../preferences/PreferencesService.ts";
import { LiveProjects } from "../projects/projectCommands.ts";
import { noText } from "../sessions/sessionList.ts";
import { isSearchable, lengthOf, SearchText } from "../sessions/sessionQueries.ts";
import { FindNames, ReadNames } from "./nameQueries.ts";
import { knownPlaces, namedPlaces, recentPlaces } from "./places.ts";
import { rankPlaces } from "./rankPlaces.ts";

import type { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";

import type { Snapshot } from "../projects/directoryModel.ts";
import type { Place } from "./places.ts";

const shortestHubSearch = 2;
const mostRanked = 20;
const saidKey = "said";

const noNames: FoundNames = { sessions: [], items: [], problems: [] };

const Message = UiSchema.TaggedEnum({
  Typed: { text: Schema.String },
  Refreshed: {},
  Learned: { names: FoundNames },
  Picked: { key: Schema.String },
});

export const Events = UiSchema.TaggedEnum({
  Went: { route: AppRoute },
  Changed: { patch: PreferencesPatch },
  AskedSessions: { text: SearchText },
});

const Props = Schema.Struct({
  access: Schema.Union([Role, Schema.Literal("Open")]),
  owner: Schema.NullOr(Schema.String),
  here: Schema.String,
  visits: Schema.Array(Schema.String),
  dark: Schema.Boolean,
});

const Model = Schema.Struct({
  text: SearchText,
  shown: Schema.Array(Schema.String),
  names: FoundNames,
});

const trimmed = (text: typeof SearchText.Type) => Redacted.value(text).trim();

function visitedIds(visits: ReadonlyArray<string>) {
  const routes = visits.flatMap((key) => {
    const route = AppRoute.parse(key);

    return route._tag === "Some" ? [route.value] : [];
  });

  return {
    sessions: routes
      .flatMap((route) => (route._tag === "Session" ? [route.params.session] : []))
      .slice(0, mostNamesRead),
    items: routes
      .flatMap((route) => (route._tag === "LibraryItem" ? [route.params.item] : []))
      .slice(0, mostNamesRead),
  };
}

const isRepository = (key: string) =>
  AppRoute.parse(key).pipe(
    Option.exists(
      (route) =>
        (route._tag === "Repositories" || route._tag === "RepositoryGrid") &&
        route.search.repo !== undefined,
    ),
  );

function newestOf<Named>(
  key: (named: Named) => string,
  newer: ReadonlyArray<Named>,
  older: ReadonlyArray<Named>,
) {
  return [...new Map([...older, ...newer].map((named) => [key(named), named])).values()];
}

const mergeNames = (newer: FoundNames, older: FoundNames): FoundNames => ({
  sessions: newestOf(({ session }) => session, newer.sessions, older.sessions),
  items: newestOf(({ item }) => item, newer.items, older.items),
  problems: newestOf(({ problem }) => problem, newer.problems, older.problems),
});

function mark<M>(h: Html.H<M>, { key, mark: shown }: Place) {
  switch (shown._tag) {
    case "Icon":
      return Icon(h, shown.icon, "text-ink-muted");
    case "Agent":
      return AgentIcon(h, shown.agent);
    case "Machine":
      return MachineGlyph(h, { key, machine: shown.machine, className: "text-ink-muted" });
    case "Project":
      return PickedIcon(h, {
        key,
        icon: shown.icon,
        fallback: "project",
        className: "size-4 text-ink-muted",
      });
    case "File":
      return PickedIcon(h, {
        key,
        icon: shown.icon,
        fallback: "file",
        className: "size-4 text-ink-muted",
      });

    default: {
      const _exhaustive: never = shown;

      return _exhaustive;
    }
  }
}

interface Sources {
  readonly props: typeof Props.Type;
  readonly names: FoundNames;
  readonly queries: {
    readonly hub: Parameters<typeof currentFleet>[0];
    readonly details: Parameters<typeof currentFleet>[0];
    readonly preferences: AsyncResult.AsyncResult<{ readonly blurPersonal: boolean }>;
    readonly projects: Parameters<typeof loadedValue<Snapshot | null, Denied>>[0];
  };
}

function placesFrom({ props: { access, dark }, names, queries }: Sources) {
  const { hub, details, preferences, projects } = queries;

  return knownPlaces({
    access,
    fleet: currentFleet(hub),
    repositories: currentFleet(details)?.repositories ?? [],
    projects: loadedValue(projects),
    names,
    dark,
    blurred: AsyncResult.isSuccess(preferences) && preferences.value.blurPersonal,
  });
}

function joinBelow(shown: ReadonlyArray<string>, ranked: ReadonlyArray<Place>) {
  const best = ranked.slice(0, mostRanked).map(({ key }) => key);

  return [...shown, ...best.filter((key) => !shown.includes(key))];
}

const row =
  "cursor-pointer rounded-md text-sm data-disabled:cursor-default data-disabled:text-ink-muted data-highlighted:bg-accent-soft data-highlighted:outline data-highlighted:-outline-offset-1 data-highlighted:outline-accent";

const rowContent = "flex min-h-11 items-center gap-3 px-3 py-2 sm:min-h-10";

export const PaletteSearch = Html.component({
  name: "PaletteSearch",
  props: Props,
  model: Model,
  message: Message,
  events: Events,
  queries: {
    hub: { ...fleetQuery, onChange: () => Message.Refreshed() },
    details: {
      ...repositoryQuery,
      args: ({ props: { visits }, model: { text } }) =>
        trimmed(text) !== "" || visits.some(isRepository) ? repositoryQuery.args() : undefined,
      onChange: () => Message.Refreshed(),
    },
    preferences: { query: CurrentPreferences, args: () => ({}) },
    projects: {
      query: LiveProjects,
      args: ({ props: { owner } }) => (owner === null ? undefined : { owner }),
      onChange: () => Message.Refreshed(),
    },
    visited: {
      query: ReadNames,
      args: ({ props: { owner, visits } }) => {
        const ids = visitedIds(visits);

        return owner === null || ids.sessions.length + ids.items.length === 0
          ? undefined
          : { owner, ...ids };
      },
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Learned({ names: result.value }) : undefined,
    },
    found: {
      query: FindNames,
      debounce: "80 millis",
      args: ({ props: { owner }, model: { text } }) =>
        owner === null || lengthOf(text) < shortestHubSearch
          ? undefined
          : { owner, text: Redacted.make(trimmed(text)) },
      onChange: (result) =>
        AsyncResult.isSuccess(result) ? Message.Learned({ names: result.value }) : undefined,
    },
  },
})
  .make({
    init: () => ({ text: noText, shown: [], names: noNames }),
    update: {
      Typed: ($, { text }) => {
        const ranked = rankPlaces(
          placesFrom({ props: $.props, names: $.model.names, queries: $.queries }),
          text,
          $.props.visits,
        );

        return $.evolve({
          text: Redacted.make(text),
          shown: joinBelow([], ranked),
        });
      },
      Refreshed: ($) => {
        const { text, shown } = $.model;
        const places = placesFrom({ props: $.props, names: noNames, queries: $.queries });
        const ranked = rankPlaces(places, Redacted.value(text), $.props.visits);

        return $.evolve({ shown: joinBelow(shown, ranked) });
      },
      Learned: ($, { names }) => {
        const { text, shown, names: known } = $.model;
        const places = namedPlaces({ names, projects: loadedValue($.queries.projects) });
        const ranked = rankPlaces(places, Redacted.value(text), $.props.visits);

        return $.evolve({
          names: mergeNames(names, known),
          shown: joinBelow(shown, ranked),
        });
      },
      Picked: ($, { key }) => {
        const { text, names } = $.model;

        if (key === saidKey) {
          return $.emit(Events.AskedSessions({ text }));
        }

        const opens = placesFrom({ props: $.props, names, queries: $.queries }).find(
          (place) => place.key === key,
        )?.opens;

        if (opens?._tag === "Change") {
          return $.emit(Events.Changed({ patch: opens.patch }));
        }

        const route = opens?.route ?? Option.getOrNull(AppRoute.parse(key));

        return route === null ? $.model : $.emit(Events.Went({ route }));
      },
    },
    view: (h, { text, shown, names }) => {
      const { owner, here, visits } = h.props;
      const { hub, details, projects, visited, found } = h.queries;
      const typed = trimmed(text);
      const places = placesFrom({ props: h.props, names, queries: h.queries });
      const byKey = new Map(places.map((place) => [place.key, place]));

      const loading = {
        fleet: currentFleet(hub) === null,
        repositories: currentFleet(details) === null,
        projects: owner !== null && AsyncResult.isInitial(projects),
        names: owner !== null && AsyncResult.isInitial(visited),
      };

      const rows =
        typed === ""
          ? recentPlaces(places, visits, loading).filter(({ key }) => key !== here)
          : shown.flatMap((key) => byKey.get(key) ?? []);

      const failed = AsyncResult.isFailure(found);

      const answered =
        failed || (AsyncResult.isSuccess(found) && trimmed(found.value.text) === typed);

      const awaitsNames = owner !== null && lengthOf(text) >= shortestHubSearch && !answered;
      const searching = awaitsNames || (typed !== "" && loading.repositories);
      const offersSaid = owner !== null && typed !== "";
      const keys = [...rows.map(({ key }) => key), ...(offersSaid ? [saidKey] : [])];

      const link = (key: string) =>
        h.a
          .attr("tabindex", "-1")
          .on(
            "click",
            (keysHeld) => (isPlainClick(keysHeld) ? Message.Picked({ key }) : undefined),
            {
              preventDefault: true,
            },
          );

      return Autocomplete(h, {
        props: {
          open: false,
          inline: true,
          value: Redacted.value(text),
          items: keys.map((key) => ({
            value: key,
            label: key,
            disabled: key === saidKey && !isSearchable(text),
          })),
          filter: "none",
          autoHighlight: "always",
          keepHighlight: true,
        },
        onEmit: {
          RequestedOpen: () => undefined,
          RequestedClose: () => undefined,
          Updated: ({ value, reason }) =>
            reason === "item-press"
              ? Message.Picked({ key: value })
              : Message.Typed({ text: value }),
          Highlighted: () => undefined,
          Settled: () => undefined,
        },
        view: (list) =>
          h.div.class("flex min-h-0 flex-1 flex-col").children(
            h.div.class("flex shrink-0 items-center border-b border-line ps-4 pe-12").children(
              Icon(h, Search, "text-ink-muted"),
              list.input(
                h.input
                  .attrs({
                    "aria-label": "Search everything",
                    placeholder: "Search everything",
                    autocomplete: "off",
                    autocapitalize: "off",
                    spellcheck: "false",
                    enterkeyhint: "go",
                    maxlength: String(longestName),
                    dir: "auto",
                  })
                  .class(
                    "min-h-13 min-w-0 flex-1 bg-transparent px-3 text-base outline-none placeholder:text-ink-muted",
                  ),
              ),
            ),
            list
              .list(h.div.attr("aria-label", "Results").class("flex min-h-0 flex-1 flex-col"))
              .children(
                h.div
                  .attr("role", "presentation")
                  .class("min-h-0 flex-1 scroll-py-2 overflow-y-auto overscroll-contain p-2")
                  .children(
                    rows.map((place) =>
                      list
                        .item({ element: h.div.class(row), value: place.key })
                        .children(
                          (place.opens._tag === "Page"
                            ? link(place.key).attr("href", AppRoute.print(place.opens.route))
                            : h.div
                          )
                            .class(rowContent)
                            .children(
                              mark(h, place),
                              h.span
                                .class("flex min-w-0 flex-1 max-sm:flex-col sm:gap-3")
                                .children(
                                  h.span
                                    .attr("dir", "auto")
                                    .class("min-w-0 truncate sm:flex-1")
                                    .children(place.name),
                                  h.span
                                    .class(
                                      "truncate text-ink-muted max-sm:text-[0.8125rem] sm:max-w-2/5 sm:shrink-0",
                                    )
                                    .children(
                                      place.within,
                                      place.project && [
                                        " · ",
                                        ProjectLabel(h, place.key, place.project),
                                      ],
                                    ),
                                ),
                            ),
                        ),
                    ),
                    rows.length === 0 &&
                      h.p
                        .key("none")
                        .class("px-3 py-2 text-sm text-ink-muted")
                        .children(searching ? "Searching…" : "No names match."),
                    failed &&
                      typed !== "" &&
                      h.p
                        .key("failed")
                        .class("px-3 py-2 text-sm text-danger")
                        .children("Couldn't search sessions, the Library or problems."),
                  ),
                offersSaid &&
                  h.div
                    .key("said")
                    .attr("role", "presentation")
                    .class("shrink-0 border-t border-line p-2")
                    .children(
                      list
                        .item({ element: h.div.class(row), value: saidKey })
                        .children(
                          h.div
                            .class(rowContent)
                            .children(
                              Icon(h, MessagesSquare, "text-ink-muted"),
                              h.span
                                .class("min-w-0 flex-1 truncate")
                                .children("Search what was said in sessions"),
                              !isSearchable(text) &&
                                h.span
                                  .key("short")
                                  .class("shrink-0 text-ink-muted")
                                  .children("3 letters or more"),
                            ),
                        ),
                    ),
              ),
            list
              .status(h.div.class("sr-only"))
              .children(typed === "" || searching ? "" : plural(rows.length, "result")),
          ),
      });
    },
  })
  .pipe(Component.provide([LiveProjects.layer, FindNames.layer, ReadNames.layer]));
