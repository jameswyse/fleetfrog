import { Option } from "effect";
import {
  Archive,
  Box,
  ChartColumn,
  ChartNoAxesCombined,
  FolderGit2,
  Gauge,
  GitCompareArrows,
  LibraryBig,
  MessagesSquare,
  Moon,
  Plus,
  Server,
  Settings2,
  Sun,
  Trash2,
  TriangleAlert,
  UserRound,
  type IconNode,
} from "lucide";

import { redirectFor } from "#/app/redirectFor.ts";
import { AppRoute, titles } from "#/app/routes.ts";
import { agentNames } from "#/ui/agentNames.ts";
import { projectIcon } from "#/ui/ProjectLabel.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";

import { kinds } from "../library/libraryTypes.ts";
import { projectTitle } from "../projects/projectLabels.ts";
import { sessionTitle } from "../sessions/sessionsView.ts";
import { visibleSettings } from "../settings/settingsPages.ts";
import { placeKey } from "./placeKey.ts";

import type { FoundNames } from "@fleetfrog/protocol/dashboard/foundNames";
import type { Fleet, Machine } from "@fleetfrog/protocol/domain/fleet";
import type { HistoryTool } from "@fleetfrog/protocol/domain/history";
import type { PreferencesPatch } from "@fleetfrog/protocol/domain/preferences";
import type { Role } from "@fleetfrog/protocol/domain/user";

import type { Snapshot } from "../projects/directoryModel.ts";

type Mark =
  | { readonly _tag: "Icon"; readonly icon: IconNode }
  | { readonly _tag: "Agent"; readonly agent: HistoryTool }
  | { readonly _tag: "Machine"; readonly machine: Machine }
  | { readonly _tag: "Project"; readonly icon: string | null }
  | { readonly _tag: "File"; readonly icon: string };

type Opens =
  | { readonly _tag: "Page"; readonly route: AppRoute }
  | { readonly _tag: "Change"; readonly patch: PreferencesPatch };

export interface Place {
  readonly key: string;
  readonly name: string;
  readonly within: string;
  readonly project?: { readonly name: string; readonly icon: string | null };
  readonly words: string;
  readonly mark: Mark;
  readonly opens: Opens;
}

export interface Known {
  readonly access: Role | "Open";
  readonly fleet: Fleet | null;
  readonly repositories: Fleet["repositories"];
  readonly projects: Snapshot | null;
  readonly names: FoundNames;
  readonly dark: boolean;
  readonly blurred: boolean;
}

const icon = (node: IconNode): Mark => ({ _tag: "Icon", icon: node });

const pageAt = (
  route: AppRoute,
  place: Pick<Place, "name" | "within" | "mark" | "project"> & { readonly words?: string },
): Place => ({ words: "", ...place, key: placeKey(route), opens: { _tag: "Page", route } });

const mainPages = [
  { route: AppRoute.Fleet(), mark: icon(Server), words: "machines computers" },
  { route: AppRoute.Projects(), mark: icon(Box) },
  { route: AppRoute.Repositories(), mark: icon(FolderGit2), words: "repositories git" },
  { route: AppRoute.Library(), mark: icon(LibraryBig), words: "files documents" },
  { route: AppRoute.Sessions(), mark: icon(MessagesSquare), words: "history agents" },
  { route: AppRoute.Usage(), mark: icon(ChartColumn), words: "cost spending tokens" },
  { route: AppRoute.Limits(), mark: icon(Gauge), words: "plan subscription quota resets credits" },
  {
    route: AppRoute.Insights(),
    mark: icon(ChartNoAxesCombined),
    words: "agent time tools failures models performance",
  },
  { route: AppRoute.Alerts(), mark: icon(TriangleAlert), words: "problems warnings notifications" },
  { route: AppRoute.Pair(), mark: icon(Plus), words: "pair connect install agent" },
  { route: AppRoute.Archive(), mark: icon(Archive), words: "archived repositories" },
  { route: AppRoute.Trash(), mark: icon(Trash2), words: "deleted restore" },
].map(({ route, mark, words = "" }) =>
  pageAt(route, { name: titles[route._tag], within: "", words: `page ${words}`, mark }),
);

const compareVersions = pageAt(AppRoute.Fleet({ search: { compare: true } }), {
  name: "Compare coding agent and developer tool versions",
  within: "Fleet",
  words: "installed outdated behind node node.js pnpm git docker",
  mark: icon(GitCompareArrows),
});

const settingsPlaces = (access: Known["access"]) =>
  visibleSettings(access).flatMap(({ pages }) =>
    pages.flatMap((page) => [
      pageAt(page.route, {
        name: page.name,
        within: "Settings",
        words: page.synonyms ?? "",
        mark: icon(page.icon),
      }),
      ...page.settings.map(({ name, synonyms = "", route = page.route }) => ({
        ...pageAt(route, {
          name,
          within: `Settings › ${page.name}`,
          words: synonyms,
          mark: icon(page.icon),
        }),
        key: route === page.route ? `${placeKey(route)}#${name}` : placeKey(route),
      })),
    ]),
  );

const changes = ({ dark, blurred }: Known): ReadonlyArray<Place> => [
  {
    key: "change:theme",
    name: dark ? "Switch to light" : "Switch to dark",
    within: "Action",
    words: "theme appearance colour color mode",
    mark: icon(dark ? Sun : Moon),
    opens: { _tag: "Change", patch: { colorScheme: dark ? "light" : "dark" } },
  },
  {
    key: "change:blur",
    name: blurred ? "Show emails and usernames" : "Blur emails and usernames",
    within: "Action",
    words: "privacy hide",
    mark: icon(UserRound),
    opens: { _tag: "Change", patch: { blurPersonal: !blurred } },
  },
];

const machinePlaces = ({ fleet }: Known) =>
  (fleet?.machines ?? []).map((machine) =>
    pageAt(AppRoute.Machine({ params: { machineId: machine.id } }), {
      name: machineLabel(machine),
      within: "Machine",
      words: `${machine.info.hostname} ${machine.info.prettyName ?? ""}`,
      mark: { _tag: "Machine", machine },
    }),
  );

const projectPlaces = ({ projects }: Known) =>
  (projects?.projects ?? []).map((project) =>
    pageAt(AppRoute.Project({ params: { projectId: project.projectId } }), {
      name: projects === null ? project.name : projectTitle(projects, project),
      within: "Project",
      mark: {
        _tag: "Project",
        icon:
          projects?.directory.appearances.find(({ projectId }) => projectId === project.projectId)
            ?.icon ?? null,
      },
    }),
  );

const repositoryPlaces = ({ repositories }: Known) =>
  repositories.map(({ key, name, label, checkouts }) =>
    pageAt(AppRoute.Repositories({ search: { repo: key } }), {
      name,
      within: [
        label === name ? "Repo" : label,
        checkouts.some(({ checkout }) => checkout.unavailable) && "Checkout unavailable",
      ]
        .filter(Boolean)
        .join(" · "),
      words: "repo repository",
      mark: icon(FolderGit2),
    }),
  );

export function namedPlaces({ names, projects }: Pick<Known, "names" | "projects">) {
  const inProject = (kind: string, id: string | null) => {
    const name = projects?.projects.find(({ projectId }) => projectId === id)?.name;

    return name === undefined
      ? { within: kind }
      : { within: kind, project: { name, icon: projectIcon(projects, id) } };
  };

  return [
    ...names.items.map(({ item, title, project, kind, icon: chosen }) =>
      pageAt(AppRoute.LibraryItem({ params: { item } }), {
        name: title,
        ...inProject(kinds[kind].name, project),
        words: "library",
        mark: chosen ? { _tag: "File", icon: chosen } : icon(kinds[kind].icon),
      }),
    ),
    ...names.sessions.map(({ session, title, project, tool }) =>
      pageAt(AppRoute.Session({ params: { session } }), {
        name: sessionTitle({ title }),
        ...inProject("Session", project),
        words: agentNames[tool],
        mark: { _tag: "Agent", agent: tool },
      }),
    ),
    ...names.problems.map(({ problem, title, project }) => ({
      ...pageAt(
        AppRoute.Project({ params: { projectId: project }, search: { tab: "problems", problem } }),
        {
          name: title,
          ...inProject("Problem", project),
          mark: icon(TriangleAlert),
        },
      ),
      key: `problem:${problem}`,
    })),
  ];
}

const isOpenTo = (access: Known["access"]) => (place: Place) =>
  place.opens._tag === "Change" || redirectFor(place.opens.route, access) === null;

export function knownPlaces(known: Known): ReadonlyArray<Place> {
  return [
    ...mainPages,
    compareVersions,
    ...machinePlaces(known),
    ...projectPlaces(known),
    ...repositoryPlaces(known),
    ...settingsPlaces(known.access),
    ...changes(known),
    ...namedPlaces(known),
  ].filter(isOpenTo(known.access));
}

interface Loading {
  readonly fleet: boolean;
  readonly repositories: boolean;
  readonly projects: boolean;
  readonly names: boolean;
}

const namedBy: Partial<Record<AppRoute["_tag"], keyof Loading>> = {
  Machine: "fleet",
  Repositories: "repositories",
  Project: "projects",
  Session: "names",
  LibraryItem: "names",
};

function isLoading(route: AppRoute, loading: Loading) {
  const source = namedBy[route._tag];

  return source !== undefined && loading[source];
}

const mostRecent = 8;

export function recentPlaces(
  places: ReadonlyArray<Place>,
  visits: ReadonlyArray<string>,
  loading: Loading,
): ReadonlyArray<Place> {
  const byKey = new Map(places.map((place) => [place.key, place]));

  const visited = visits.flatMap((key) => {
    const place = byKey.get(key);

    if (place !== undefined) {
      return [place];
    }

    return AppRoute.parse(key).pipe(
      Option.filter((route) => isLoading(route, loading)),
      Option.match({
        onNone: () => [],
        onSome: (route) => [
          pageAt(route, { name: titles[route._tag], within: "", mark: icon(Settings2) }),
        ],
      }),
    );
  });

  const others = mainPages.filter(({ key }) => byKey.has(key) && !visits.includes(key));

  return [...visited, ...others].slice(0, mostRecent);
}
