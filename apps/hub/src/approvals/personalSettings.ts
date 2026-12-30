import { Effect, Schema, Struct } from "effect";
import { SqlClient } from "effect/sql";

import { mcpPath } from "@fleetfrog/protocol/dashboard/clientApi";
import { Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { DisplayChange, ProjectSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import { distinguishingPrefix } from "@fleetfrog/protocol/domain/distinguishingPrefix";

import { AuthSettingsStore } from "../auth/authSettingsStore.ts";
import { UserStore } from "../auth/userStore.ts";
import { listGrants } from "../client/clientGrants.ts";
import { currentOrigin } from "../client/currentOrigin.ts";
import { inspectProjectChange } from "../client/projectActions.ts";
import { settingsPage } from "../client/settingActions.ts";
import { HubConfig } from "../hubConfig.ts";
import { libraryStorageByUser } from "../library/libraryBytes.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { shownClient, showUnseen } from "./untrustedText.ts";

import type { PersonalSetting } from "@fleetfrog/protocol/dashboard/settingApproval";
import type { UserId } from "@fleetfrog/protocol/domain/user";

export function clientHint(
  grants: ReadonlyArray<{ readonly id: string; readonly label: string | null }>,
  id: string,
) {
  const label = shownClient(grants.find((g) => g.id === id)?.label ?? null);

  return distinguishingPrefix(
    id,
    grants.filter((g) => shownClient(g.label) === label),
  );
}

const decodeProjects = Schema.decodeUnknownEffect(
  Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String })),
);

const decodeGithub = Schema.decodeUnknownEffect(
  Schema.Array(
    Schema.Struct({ id: Schema.NullOr(Schema.String), login: Schema.NullOr(Schema.String) }),
  ),
);

export const personalSettings = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const users = yield* UserStore;
  const auth = yield* AuthSettingsStore;
  const preferences = yield* PreferencesStore;
  const { demo } = yield* HubConfig;

  const display = Effect.fnUntraced(function* (owner: UserId) {
    return Struct.pick(yield* preferences.get(owner), Struct.keys(DisplayChange.fields));
  });

  const account = Effect.fnUntraced(function* (owner: UserId) {
    const record = yield* users
      .find(owner)
      .pipe(Effect.catchTag("UserNotFound", () => Effect.fail(new Denied())));

    const user = yield* users.describe(record);
    const methods = yield* auth.current;

    const [github] =
      yield* sql`select github_id as id, github_login as login from users where id=${owner}`.pipe(
        Effect.flatMap(decodeGithub),
      );

    return {
      current: {
        password: methods.passwords && user.hasPassword,
        provider: methods.provider ? (methods.oidc?.providerName ?? null) : null,
        linkedToProvider: user.linkedToProvider,
        tailscale: methods.tailscale,
        linkedToTailscale: user.linkedToTailscale,
        github: github?.login ?? null,
      },
      identity: [record.email, record.passwordHash, github?.id],
    };
  });

  const clients = Effect.fnUntraced(function* (owner: UserId, lock?: "forDecision") {
    const identities =
      yield* sql`select id,token_hash from project_grants where owner=${owner} order by id ${lock ? sql`for update` : sql``}`;

    const grants = (yield* listGrants(owner)).map(({ lastUsedAt: _, ...grant }) => ({
      ...grant,
      label: shownClient(grant.label),
    }));

    return { grants, identities };
  });

  return (revision: (area: string, state: unknown) => string) => {
    const read = Effect.fnUntraced(function* (
      area: "clients" | "preferences" | "account",
      owner: UserId,
      requester: string,
    ) {
      switch (area) {
        case "preferences": {
          const current = yield* display(owner);

          return settingsPage(area, current, revision(area, current));
        }

        case "account": {
          const saved = yield* account(owner);
          const storage = (yield* libraryStorageByUser(owner)).get(owner);

          return settingsPage(
            area,
            {
              ...saved.current,
              ...(storage && {
                storageAllowanceBytes: storage.storageAllowanceBytes,
                storageUsedBytes: storage.used,
              }),
              profile: (yield* currentOrigin) + "/account",
            },
            revision(area, saved),
          );
        }

        case "clients": {
          const saved = yield* clients(owner);
          const origin = yield* currentOrigin;

          return settingsPage(
            area,
            {
              requester,
              clients: saved.grants,
              settings: origin + "/settings/clients",
              mcp: origin + mcpPath,
            },
            revision(area, saved),
          );
        }

        default:
          return area satisfies never;
      }
    });

    const inspect = Effect.fnUntraced(function* (
      owner: UserId,
      change: PersonalSetting,
      lock?: "forDecision",
    ) {
      if (Schema.is(ProjectSetting)(change)) {
        return yield* inspectProjectChange(owner, change, lock);
      }

      if (change._tag === "ShowPersonalDetails" || change._tag === "EnableLibraryScripts") {
        const current = yield* display(owner);
        const scripts = change._tag === "EnableLibraryScripts";

        return {
          name: scripts ? "Run scripts in Library pages" : "Show emails and usernames",
          target: "preferences",
          revision: revision("preferences", current),
          identity: revision(
            "preferences",
            Struct.pick(current, ["colorScheme", "fahrenheit", "blurPersonal", "libraryScripts"]),
          ),
          values: {},
          problem: (scripts ? current.libraryScripts : !current.blurPersonal)
            ? "This preference is already set."
            : null,
        };
      }

      if (
        change._tag === "ChangePassword" ||
        change._tag === "LinkGithub" ||
        change._tag === "UnlinkGithub"
      ) {
        const saved = yield* account(owner);
        const login = saved.current.github;
        const password = change._tag === "ChangePassword";
        const link = change._tag === "LinkGithub";

        let problem = null;

        if (password) {
          if (!saved.current.password) {
            problem = "Password sign-in is unavailable for this account.";
          }
        } else if (demo) {
          problem = "The demo can't connect to GitHub.";
        } else if (link === Boolean(login)) {
          problem = link ? "Remove your GitHub username first." : "No GitHub username is set.";
        }

        return {
          name: password
            ? "Change your password"
            : link
              ? "Set your GitHub username"
              : "Remove your GitHub username",
          target: "account",
          revision: revision("account", saved),
          values: { login },
          problem,
        };
      }

      const saved = yield* clients(owner, lock);
      const id = change._tag === "CreateToken" ? null : change.input.clientId;
      const client = saved.grants.find((grant) => grant.id === id);
      const proposed = change._tag === "RevokeClient" ? null : change.input;
      const selected = proposed && proposed.projects !== "all" ? proposed.projects : [];

      const ids = [
        ...new Set([...selected, ...(client && client.projects !== "all" ? client.projects : [])]),
      ];

      const projects = ids.length
        ? yield* sql`select project_id as id,saved::json->>'name' as name from projects where owner=${owner}
          and saved is not null and pending is null and saved::json->>'name' in
            (select saved::json->>'name' from projects where owner=${owner} and ${sql.in("project_id", ids)})
          order by project_id ${lock ? sql`for share` : sql``}`.pipe(Effect.flatMap(decodeProjects))
        : [];

      const projectNames = Object.fromEntries(
        projects
          .filter((p) => ids.includes(p.id))
          .map(({ id: projectId, name }) => {
            const hint = distinguishingPrefix(
              projectId,
              projects.filter((p) => p.name === name),
            );

            return [projectId, showUnseen(name) + (hint ? " (" + hint + ")" : "")];
          }),
      );

      let problem = null;

      if (id && !client) {
        problem = "Choose a client from the clients area.";
      } else if (
        selected.length &&
        (client?.access === "edit" || proposed?.settingsWrite || proposed?.fleetActions)
      ) {
        problem = "Editing, changing settings and fleet actions require all projects.";
      } else if (selected.some((project) => !Object.hasOwn(projectNames, project))) {
        problem = "Choose available projects from projects-find.";
      }

      return {
        name:
          change._tag === "CreateToken"
            ? "Create a client token"
            : change._tag === "UpdateClient"
              ? "Change client access"
              : "Revoke client access",
        target: id ?? revision("token", change.input),
        revision: revision("clients", saved),
        grants: saved.grants,
        identity: [client, saved.identities.find((row) => row.id === id), projectNames],
        values: { ...(client && { client }), projectNames },
        problem,
      };
    });

    return { read, inspect, display };
  };
});
