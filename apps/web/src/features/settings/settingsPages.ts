import {
  Activity,
  Bell,
  BrushCleaning,
  CircleDollarSign,
  DatabaseBackup,
  Info,
  KeyRound,
  LibraryBig,
  MessagesSquare,
  MonitorCog,
  Plug,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Timer,
  UserRound,
  Users,
} from "lucide";

import { redirectFor } from "#/app/redirectFor.ts";
import { AppRoute } from "#/app/routes.ts";
import { integrationIcons } from "#/ui/integrationIcons.ts";
import { alertConditions, visibleConditions } from "@fleetfrog/protocol/domain/alert";
import { wordsIn } from "@fleetfrog/protocol/domain/wordsIn";

import type { IconNode } from "lucide";

import type { Role } from "@fleetfrog/protocol/domain/user";

interface Setting {
  readonly name: string;
  readonly synonyms?: string;
  readonly route?: AppRoute;
}

interface SettingsPage {
  readonly route: AppRoute;
  readonly name: string;
  readonly icon: IconNode;
  readonly synonyms?: string;
  readonly settings: ReadonlyArray<Setting>;
}

interface SettingsGroup {
  readonly name: string;
  readonly pages: ReadonlyArray<SettingsPage>;
}

const sharedPreferences: ReadonlyArray<Setting> = [
  { name: "Theme", synonyms: "appearance colour color scheme dark light" },
  { name: "Show temperatures in Fahrenheit", synonyms: "celsius degrees units" },
  { name: "Blur emails and usernames", synonyms: "privacy hide" },
];

const appearance: SettingsPage = {
  route: AppRoute.Account(),
  name: "Appearance",
  icon: UserRound,
  settings: sharedPreferences,
};

const profile: SettingsPage = {
  route: AppRoute.Account(),
  name: "Profile",
  icon: UserRound,
  synonyms: "account password preferences link sso provider",
  settings: [
    { name: "Picture", synonyms: "photo avatar" },
    { name: "Name" },
    { name: "GitHub username", synonyms: "pull requests reviews" },
    ...sharedPreferences,
    { name: "Run scripts in Library pages", synonyms: "javascript html" },
  ],
};

const settingsGroups = (access: Role | "Open"): ReadonlyArray<SettingsGroup> => [
  {
    name: "FleetFrog",
    pages: [
      {
        route: AppRoute.About(),
        name: "About",
        icon: Info,
        synonyms: "version build release notes help support website guide database",
        settings: [{ name: "Report a problem", synonyms: "bug issue feedback" }],
      },
      {
        route: AppRoute.AgentSettings({ search: {} }),
        name: "Agents",
        icon: MonitorCog,
        synonyms: "machines permission management versions update",
        settings: [
          {
            name: "Agent permissions",
            synonyms: "folders git sessions containers docker transfer files send receive clean-up",
          },
        ],
      },
    ],
  },
  {
    name: "Personal",
    pages: [
      access === "Open" ? appearance : profile,
      {
        route: AppRoute.ClientSettings(),
        name: "Clients",
        icon: Plug,
        synonyms: "cli",
        settings: [
          { name: "MCP address", synonyms: "connect url" },
          { name: "Create token", synonyms: "api dashboard" },
          { name: "Agent instructions", synonyms: "claude.md agents.md" },
        ],
      },
    ],
  },
  {
    name: "Features",
    pages: [
      {
        route: AppRoute.Scanning(),
        name: "Scanning",
        icon: RefreshCw,
        synonyms: "intervals polling",
        settings: [
          { name: "Git status when no dashboard is on screen" },
          { name: "Git status when a dashboard is on screen" },
          { name: "New repositories", synonyms: "repos search discover" },
          { name: "GitHub when no dashboard is on screen", synonyms: "prs pull requests branches" },
        ],
      },
      {
        route: AppRoute.SessionSettings(),
        name: "Sessions",
        icon: MessagesSquare,
        synonyms: "history",
        settings: [
          {
            name: "Collection",
            synonyms:
              "machines agents providers codex claude code deepseek grok build pi opencode kimi antigravity gemini google zcode zai glm",
          },
        ],
      },
      {
        route: AppRoute.LibrarySettings(),
        name: "Library",
        icon: LibraryBig,
        synonyms: "files",
        settings: [
          ...(access === "admin"
            ? [
                { name: "Maximum upload size", synonyms: "limit" },
                { name: "All Libraries", synonyms: "disk space free" },
              ]
            : []),
          { name: "Storage used", synonyms: "allowance space" },
        ],
      },
      {
        route: AppRoute.CleanupSettings(),
        name: "Cleanup",
        icon: BrushCleaning,
        settings: [{ name: "Ignored branches", synonyms: "branch to ignore tidy skip" }],
      },
      {
        route: AppRoute.AutomationSettings(),
        name: "Automation",
        icon: Timer,
        synonyms: "automatic by itself chores background",
        settings: [
          { name: "Update agents", synonyms: "upgrade version" },
          { name: "Empty the repos trash", synonyms: "delete purge retention days" },
        ],
      },
      {
        route: AppRoute.PriceSettings(),
        name: "Prices",
        icon: CircleDollarSign,
        synonyms: "costs usage money",
        settings: [
          { name: "Set prices", synonyms: "tokens private deployment" },
          { name: "GitHub Actions runners", synonyms: "jobs labels minutes CI" },
          { name: "Models without a price", synonyms: "unpriced missing" },
        ],
      },
    ],
  },
  {
    name: "Integrations",
    pages: [
      {
        route: AppRoute.GithubSettings(),
        name: "GitHub",
        icon: integrationIcons.github,
        synonyms:
          "pull requests prs owners organisations organizations actions billing costs jobs runners",
        settings: [
          { name: "Token", synonyms: "personal access connect" },
          { name: "Repository owners", synonyms: "ignored" },
        ],
      },
      {
        route: AppRoute.BoatSettings(),
        name: "Boat",
        icon: integrationIcons.boat,
        synonyms: "cloud sandboxes",
        settings: [{ name: "Key", synonyms: "api token connect" }],
      },
      {
        route: AppRoute.ExeDevSettings(),
        name: "exe.dev",
        icon: integrationIcons.exeDev,
        synonyms: "cloud sandboxes vms virtual machines",
        settings: [{ name: "Token", synonyms: "api key connect" }],
      },
      {
        route: AppRoute.FlySettings(),
        name: "Fly.io",
        icon: integrationIcons.fly,
        synonyms: "cloud sandboxes sprites flyctl",
        settings: [{ name: "Token", synonyms: "api key connect" }],
      },
      {
        route: AppRoute.TailscaleSettings(),
        name: "Tailscale",
        icon: integrationIcons.tailscale,
        synonyms: "tailnet vpn devices",
        settings: [
          { name: "Client secret", synonyms: "oauth connect" },
          { name: "Not in FleetFrog", synonyms: "unpaired ignored devices add machine" },
        ],
      },
    ],
  },
  {
    name: "Access",
    pages: [
      {
        route: AppRoute.Authentication(),
        name: "Sign-in",
        icon: KeyRound,
        synonyms: "authentication login methods tailscale",
        settings: [
          { name: "Email and password" },
          { name: "OpenID Connect", synonyms: "oidc sso" },
          { name: "Gravatar", synonyms: "pictures avatars" },
        ],
      },
      {
        route: AppRoute.Users(),
        name: "Users",
        icon: Users,
        synonyms: "accounts people roles admins passwords",
        settings: [{ name: "Add user", synonyms: "invite" }],
      },
      {
        route: AppRoute.Oidc(),
        name: "OpenID Connect",
        icon: ShieldCheck,
        synonyms: "oidc sso single sign-on provider",
        settings: [
          { name: "Name", synonyms: "provider" },
          { name: "Issuer URL" },
          { name: "Client ID" },
          { name: "Client secret" },
          { name: "Redirect URI", synonyms: "callback url" },
          { name: "Sign-in button", synonyms: "icon" },
          { name: "Admin group", synonyms: "roles" },
          { name: "Sign-in group", synonyms: "restrict" },
        ],
      },
    ],
  },
  {
    name: "Operations",
    pages: [
      {
        route: AppRoute.BackupSettings(),
        name: "Backups",
        icon: DatabaseBackup,
        synonyms: "restore",
        settings: [
          { name: "Bucket", synonyms: "s3 object storage" },
          { name: "Mounted folder", synonyms: "NAS disk volume backup drive" },
          { name: "Endpoint" },
          { name: "Region" },
          { name: "Folder" },
          { name: "Access key ID", synonyms: "credentials" },
          { name: "Secret access key", synonyms: "credentials" },
          { name: "Schedule", synonyms: "every day at time hour frequency" },
          { name: "Backups to keep", synonyms: "latest daily weekly monthly yearly retention" },
          { name: "Encryption", synonyms: "encrypt backup key restore" },
        ],
      },
      {
        route: AppRoute.AlertSettings(),
        name: "Alerts",
        icon: Bell,
        synonyms: "notifications warnings conditions turn off mute",
        settings: visibleConditions({ signedIn: access !== "Open" }).map((condition) => ({
          name: alertConditions[condition].label,
        })),
      },
      {
        route: AppRoute.AuditLog(),
        name: "Audit log",
        icon: ScrollText,
        synonyms: "activity history",
        settings: [
          {
            name: "Running",
            synonyms: "actions progress cancel",
            route: AppRoute.Running(),
          },
        ],
      },
      {
        route: AppRoute.TracingSettings(),
        name: "Tracing",
        icon: Activity,
        synonyms: "opentelemetry otlp performance diagnostics",
        settings: [{ name: "Send traces" }, { name: "Sends to" }, { name: "Last export" }],
      },
    ],
  },
];

export function visibleSettings(access: Role | "Open"): ReadonlyArray<SettingsGroup> {
  return settingsGroups(access)
    .map((group) => ({
      ...group,
      pages: group.pages.filter(({ route }) => redirectFor(route, access) === null),
    }))
    .filter(({ pages }) => pages.length > 0);
}

export function isPageOpen({ route }: SettingsPage, current: AppRoute) {
  return route._tag === (current._tag === "Running" ? "AuditLog" : current._tag);
}

const mentions = (text: string, term: string) =>
  wordsIn(text).some((word) => word.startsWith(term));

export interface FoundSetting {
  readonly name: string;
  readonly within: string;
  readonly icon: IconNode;
  readonly route: AppRoute;
}

export function findSettings(
  groups: ReadonlyArray<SettingsGroup>,
  query: string,
): ReadonlyArray<FoundSetting> {
  const terms = wordsIn(query);

  if (terms.length === 0) {
    return [];
  }

  const places = groups.flatMap((group) => group.pages.map((page) => ({ group, page })));

  const pages = places.flatMap(({ group, page: { name, synonyms = "", icon, route } }) =>
    terms.every((term) => mentions(`${name} ${synonyms} ${group.name}`, term))
      ? [{ name, within: group.name, icon, route }]
      : [],
  );

  const settings = places.flatMap(({ group, page }) =>
    page.settings.flatMap(({ name, synonyms = "", route = page.route }) => {
      const own = `${name} ${synonyms}`;

      const matches =
        terms.some((term) => mentions(own, term)) &&
        terms.every((term) => mentions(`${own} ${page.name} ${page.synonyms ?? ""}`, term));

      return matches
        ? [
            {
              name,
              within: `${group.name} › ${page.name}`,
              icon: page.icon,
              route,
            },
          ]
        : [];
    }),
  );

  return [...pages, ...settings];
}
