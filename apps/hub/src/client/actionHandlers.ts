import { DateTime, Effect, Option, Schema, SchemaIssue, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";
import { icons } from "lucide";

import {
  deletionAreas,
  fleetAreas,
  requestsArea,
  syncToT3CodeArea,
  ActionChanged,
  InvalidAction,
} from "@fleetfrog/protocol/dashboard/clientActions";
import { ActionRpcs, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { lucideNames } from "@fleetfrog/protocol/domain/iconCatalogue";
import { machineLinkRequirements } from "@fleetfrog/protocol/domain/machineLink";
import { hasBuiltInPriceOnly } from "@fleetfrog/protocol/domain/modelPrices";
import { SandboxProvider, SandboxReading } from "@fleetfrog/protocol/domain/sandbox";

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { AgentSessions } from "../agents/agentSessions.ts";
import { changeMenuBar } from "../agents/changeMenuBar.ts";
import { manageAgent } from "../agents/manageAgent.ts";
import { Alerts } from "../alerts/alerts.ts";
import { machineSettings } from "../approvals/adminSettings.ts";
import { askForApproval, listRequests, lockRequests } from "../approvals/approvalRequests.ts";
import { askForDeletion, PersonalDeletion, readDeletion } from "../approvals/personalDeletions.ts";
import { emptiesSooner, settingSeen } from "../approvals/reviewAutomaticEmptying.ts";
import { publicPlan, reviewSettings } from "../approvals/reviewSettings.ts";
import { BucketBackups } from "../backups/bucketBackups.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { readingsFrom as githubReadingsFrom, GithubReadings } from "../github/githubReadings.ts";
import { githubStatus } from "../github/githubStatus.ts";
import { GithubStore, saveIgnoredOwners, type GithubSettings } from "../github/githubStore.ts";
import { collectionCounts } from "../history/manageHistory.ts";
import { hubVersion } from "../hubBuild.ts";
import { TraceControl } from "../hubTracing.ts";
import { knownIcon } from "../icons/iconPictures.ts";
import { readInstallation } from "../installation/readInstallation.ts";
import { ReleaseCheck } from "../installation/releaseCheck.ts";
import { libraryEditor } from "../library/libraryAccess.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { requestSandboxReading } from "../sandboxes/requestSandboxReading.ts";
import { SandboxConnections } from "../sandboxes/sandboxConnections.ts";
import { SandboxesPlaceStore } from "../sandboxes/sandboxesPlaceStore.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { changeMachineSettings } from "../settings/changeMachineSettings.ts";
import { changeSettings } from "../settings/changeSettings.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { LibrarySettingsStore, saveLibrarySettings } from "../settings/librarySettingsStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { PreferencesStore } from "../settings/preferencesStore.ts";
import { PriceStore } from "../settings/priceStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import { RunnerPriceStore, saveRunnerPrice } from "../settings/runnerPriceStore.ts";
import { askForT3Sync, readT3Sync, T3SyncAction } from "../t3Projects/requestT3Sync.ts";
import {
  readingsFrom as tailscaleReadingsFrom,
  TailscaleReadings,
} from "../tailscale/tailscaleReadings.ts";
import { tailscaleStatus } from "../tailscale/tailscaleStatus.ts";
import { changeIgnoredDevices, TailscaleStore } from "../tailscale/tailscaleStore.ts";
import { FleetAction, fleetActions, fleetAreasFor } from "./fleetActions.ts";
import { blockedAction, reportsNoRepositories } from "./gitActions.ts";
import { describeIcon, applyProjectAction, readProjectAction } from "./projectActions.ts";
import {
  areaOf,
  areas,
  layoutProblem,
  modelSettings,
  revisionOf,
  runnerSettings,
  SettingAction,
  settingsPage,
  type Area,
} from "./settingActions.ts";
import { repositoriesOffOnMachine } from "./turnOnRepositories.ts";

import type { OwnerEvent, SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";

import type { AlertState } from "../alerts/alerts.ts";
import type { Grant } from "../approvals/approvalRequests.ts";
import type { MachineRecord } from "../machines/machineStore.ts";

const decodeAction = Schema.decodeUnknownEffect(Schema.toCodecJson(SettingAction), {
  onExcessProperty: "error",
});

const decodeFleetAction = Schema.decodeUnknownEffect(Schema.toCodecJson(FleetAction), {
  onExcessProperty: "error",
});

const decodePersonalDeletion = Schema.decodeUnknownEffect(Schema.toCodecJson(PersonalDeletion), {
  onExcessProperty: "error",
});

const decodeT3SyncAction = Schema.decodeUnknownEffect(Schema.toCodecJson(T3SyncAction), {
  onExcessProperty: "error",
});

const invalid = (reason: string) => new InvalidAction({ reason });

const inputIssues = SchemaIssue.makeFormatterStandardSchemaV1({
  leafHook: (issue) => issue._tag,
  checkHook: () => "Invalid",
});

const symbols = lucideNames(Object.keys(icons));
const canonicalNames = new Set(symbols);
const bySpelling = new Map(symbols.map((name) => [name.replaceAll("-", ""), name]));

function canonicalName(name: string) {
  return canonicalNames.has(name) ? name : bySpelling.get(name.replaceAll("-", ""));
}

function canonicalIcon<T extends { readonly icon?: string | null }>(value: T) {
  if (!value.icon || value.icon.includes(":")) {
    return value;
  }

  const icon = canonicalName(value.icon);

  return icon ? { ...value, icon } : undefined;
}

const iconSearch = Effect.promise(() => import("../icons/iconSearch.ts"));

function chosenArt(action: SettingAction) {
  if (action._tag === "SetProjectAppearance") {
    return action.input.icon;
  }

  if (action._tag === "SaveMachineGroup" || action._tag === "SaveProjectGroup") {
    return action.input.group.icon;
  }

  if (action._tag === "SetMachineIcon") {
    const { icon } = action.input;

    return icon?._tag === "Device" || icon?._tag === "Logo"
      ? icon._tag.toLowerCase() + ":" + icon.name
      : null;
  }

  return null;
}

function canonicalAction(action: SettingAction): SettingAction | undefined {
  if (action._tag === "SetMachineIcon" && action.input.icon?._tag === "Symbol") {
    const name = canonicalName(action.input.icon.name);

    return name
      ? { ...action, input: { ...action.input, icon: { _tag: "Symbol", name } } }
      : undefined;
  }

  if (action._tag === "SetProjectAppearance") {
    const input = canonicalIcon(action.input);

    return input && { ...action, input };
  }

  if (action._tag === "SaveMachineGroup") {
    const group = canonicalIcon(action.input.group);

    return group && { ...action, input: { ...action.input, group } };
  }

  if (action._tag === "SaveProjectGroup") {
    const group = canonicalIcon(action.input.group);

    return group && { ...action, input: { ...action.input, group } };
  }

  return action;
}

function invalidInput({ issue }: Schema.SchemaError, action?: string) {
  const [first] = inputIssues(issue).issues;
  const path = first?.path?.map(String) ?? [];

  if (path[0] !== "input") {
    return invalid(
      "Choose an available action or ask your person to open Settings in the dashboard.",
    );
  }

  if (action === "SetMachineIcon" && path[1] === "icon") {
    return invalid(
      'Use a tagged icon such as {"_tag":"Logo","name":"docker"} or {"_tag":"Device","name":"mac-mini"}. Use null to reset it.',
    );
  }

  if (first?.message === "UnexpectedKey") {
    return invalid(`Remove the unexpected field from ${path.slice(0, -1).join(".")}.`);
  }

  const field = path.join(".");

  if (field === "input.icon" || field === "input.group.icon") {
    return invalid(
      "Choose a Lucide symbol, a 64×64 PNG data URL, logo:docker or device:mac-mini. Search with actions-list, area icons.",
    );
  }

  if (first?.message === "MissingKey") {
    return invalid(`Provide ${field}.`);
  }

  if (field === "input.runner") {
    return invalid("Set input.runner._tag to BuiltIn or Label.");
  }

  if (path[1] === "links") {
    return invalid(`Check ${field}. ${machineLinkRequirements}`);
  }

  return invalid(`Check ${field} against the input schema for this action.`);
}

const changed = () => new ActionChanged();

const projectAreas: readonly Area[] = ["problem", "project-groups", "move-session"];

const requireSettings = Effect.fnUntraced(function* (area: Area) {
  const caller = yield* CurrentCaller;

  if (caller._tag !== "Grant") {
    return yield* new Denied();
  }

  if (projectAreas.includes(area)) {
    yield* libraryEditor;

    if (area === "move-session" && (yield* caller.history) !== "all") {
      return yield* new Denied();
    }
  } else {
    yield* caller.settings;
  }

  return caller;
});

const encodeSandboxReading = Schema.encodeOption(Schema.toCodecJson(SandboxReading));

const ownAreas: readonly Area[] = ["about", "repos", "clients", "preferences", "account"];

const alertReader = { role: "admin", signedIn: true } as const;

const alertSettings = ({ active, turnedOff }: AlertState) => ({
  alerts: active.map(({ id, title, condition, subject, dismissed }) => ({
    id,
    title,
    condition,
    subject,
    dismissed,
  })),
  turnedOff: turnedOff.map(({ machineId: _, ...each }) => each),
});

const member = (machine: MachineRecord) => ({
  machineId: machine.id,
  name: machineLabel(machine),
  groupId: machine.groupId,
});

export const ActionHandlers = ActionRpcs.toLayer(
  Effect.gen(function* () {
    const operations = yield* fleetActions;
    const sql = yield* SqlClient.SqlClient;
    const audit = yield* AuditLog;
    const notices = yield* ChangeNotices;
    const feed = yield* FleetFeed;
    const sessions = yield* AgentSessions;
    const machines = yield* MachineStore;
    const groups = yield* MachineGroupStore;
    const preferences = yield* PreferencesStore;
    const layouts = yield* RepositoryLayoutStore;
    const library = yield* LibrarySettingsStore;
    const manage = yield* manageAgent;
    const review = yield* reviewSettings;
    const { privateRevision } = review;
    const backups = yield* BucketBackups;
    const sandboxes = yield* SandboxConnections;
    const placement = yield* SandboxesPlaceStore;
    const github = yield* GithubStore;
    const githubReadings = yield* GithubReadings;
    const tailscale = yield* TailscaleStore;
    const tailscaleReadings = yield* TailscaleReadings;
    const releases = yield* ReleaseCheck;
    const alerts = yield* Alerts;
    const settings = yield* changeSettings;
    const machineChanges = yield* changeMachineSettings;
    const setMenuBar = yield* changeMenuBar;

    const runnerPrices = yield* RunnerPriceStore;
    const modelPrices = yield* PriceStore;
    const tracing = yield* TraceControl;
    const automation = yield* AutomationStore;
    const installation = yield* readInstallation;

    const traceRevisionFields = (enabled: boolean) => ({
      enabled,
      receiverHash: tracing.receiverHash,
    });

    const availableOwners = Effect.fnUntraced(function* (saved: GithubSettings) {
      const { owners } = githubStatus(
        saved,
        githubReadingsFrom(saved, yield* SubscriptionRef.get(githubReadings)),
      );

      return owners.filter(({ token }) => token === null).map((entry) => entry.owner);
    });

    const values = {
      scanning: SubscriptionRef.get((yield* PollingStore).settings),
      cleanup: SubscriptionRef.get((yield* CleanupStore).settings),
      automation: SubscriptionRef.get(automation.settings),
      library: SubscriptionRef.get(library.settings),
    };

    const groupSettings = Effect.gen(function* () {
      return { groups: yield* groups.all, machines: (yield* machines.all).map(member) };
    });

    const read = Effect.fnUntraced(function* (
      area: Area,
      { owner, role, id: requester }: Pick<Grant, "owner" | "role" | "id">,
      target?: string,
    ) {
      if (
        target !== undefined &&
        area !== "machines" &&
        area !== "prices" &&
        !(area === "backups" && target === "folder") &&
        area !== "problem" &&
        area !== "move-session"
      ) {
        return yield* invalid("This area does not take a target. List it again without one.");
      }

      switch (area) {
        case "problem":
        case "project-groups":
        case "move-session":
          return yield* readProjectAction(owner, area, target);

        case "about": {
          const { hubCommit, newerVersion, machines: paired } = yield* feed.current(role);

          const visible = { hubVersion, hubCommit, machines: paired.length };

          if (role !== "admin") {
            return settingsPage(area, visible);
          }

          const { installedAt, ...details } = yield* installation;

          return settingsPage(area, {
            ...visible,
            newerVersion,
            installedAt: DateTime.formatIso(installedAt),
            ...details,
          });
        }

        case "users":
        case "sign-in":
        case "pairing":
          return yield* review.admin.read(area, owner);
        case "clients":
        case "preferences":
        case "account":
          return yield* review.personal.read(area, owner, requester);

        case "repos": {
          const saved = yield* layouts.get(owner);

          return settingsPage(area, saved.layout, String(saved.revision));
        }

        case "machines": {
          const all = yield* machines.all;

          if (target === undefined) {
            return {
              current: all.map(member),
              help: "Give a machine ID as target to see its settings and actions.",
            };
          }

          const found = all.find(({ id }) => id === target);

          if (!found) {
            return yield* invalid("Choose a machine ID from the machines area.");
          }

          const current = machineSettings(found);
          const caps = (yield* sessions.online).get(found.id)?.capabilities;
          const tiers = caps?.allowedTiers ?? found.lastPermissions ?? null;
          const menuBar = caps?.menuBarVisible;

          const revision = caps?.allowedTiers.includes("management")
            ? caps.settings?.revision
            : undefined;

          const folders = revision
            ? yield* manage(
                { machineId: found.id, revision, operation: { _tag: "Folders" } },
                owner,
              )
            : null;

          const caller = yield* CurrentCaller;

          const counts = yield* caller.history.pipe(
            Effect.flatMap((projects) =>
              projects === "all"
                ? collectionCounts(owner).pipe(
                    Effect.map((rows) => rows.find((entry) => entry.machine === found.id)?.counts),
                  )
                : Effect.undefined,
            ),
            Effect.catchTag("Denied", () => Effect.undefined),
          );

          return settingsPage(
            area,
            {
              ...current,
              ...(counts && { counts }),
              agent: {
                online: Boolean(caps),
                version: found.info.agentVersion,
                allowed: tiers && [
                  ...(found.allowsRepositories && supports(found, "repositories")
                    ? ["repositories"]
                    : []),
                  ...tiers,
                  ...(found.allowsT3Projects ? ["t3-projects"] : []),
                  ...(found.allowsSkills ? ["skills"] : []),
                  ...(found.libraryFolders ? ["library-folders"] : []),
                ],
                revision: revision ?? null,
                ...(caps?.settings && !revision && { optIn: "fleetfrog agent allow management" }),
                ...folders,
              },
              ...(menuBar !== undefined && { menuBar }),
            },
            revisionOf(area, current),
          );
        }

        case "machine-groups": {
          const current = yield* groupSettings;

          return settingsPage(
            area,
            { ...current, groups: current.groups.map(describeIcon) },
            revisionOf(area, current),
          );
        }

        case "github": {
          const saved = yield* SubscriptionRef.get(github.connection);

          if (!saved) {
            return settingsPage(area, null, privateRevision(area, saved), "ConnectGithub");
          }

          const status = githubStatus(
            saved,
            githubReadingsFrom(saved, yield* SubscriptionRef.get(githubReadings)),
          );

          return settingsPage(
            area,
            {
              ignored: saved.ignored,
              owners: yield* availableOwners(saved),
              moves: status.moves,
              connections: status.owners.flatMap(
                ({ owner: account, token, read: readable, unreadable }) =>
                  token
                    ? [
                        {
                          owner: account,
                          login: token.login,
                          rejected: token.rejected,
                          expiresAt: token.expiresAt && DateTime.formatIso(token.expiresAt),
                          read: readable,
                          unreadable,
                        },
                      ]
                    : [],
              ),
            },
            privateRevision(area, saved),
          );
        }

        case "tailscale": {
          const saved = yield* SubscriptionRef.get(tailscale.connection);

          if (!saved) {
            return settingsPage(area, null, privateRevision(area, saved), "ConnectTailscale");
          }

          const { ignored, unpaired, readAt, failure } = tailscaleStatus(
            saved,
            tailscaleReadingsFrom(saved, yield* SubscriptionRef.get(tailscaleReadings)),
            yield* machines.tailscaleNodes,
          );

          return settingsPage(
            area,
            {
              ignored: saved.ignored,
              readAt: readAt && DateTime.formatIso(readAt),
              failed: failure !== null,
              devices: [...ignored, ...unpaired].map(({ nodeId, name }) => ({ nodeId, name })),
            },
            privateRevision(area, saved),
          );
        }

        case "sandboxes": {
          const saved = yield* review.sandboxState();

          const providers = yield* Effect.forEach(
            SandboxProvider.literals,
            Effect.fnUntraced(function* (provider, index) {
              const connection = saved.providers[index];

              if (!connection) {
                return { provider, connected: false, failed: false, read: false };
              }

              const { failure, reading } = yield* requestSandboxReading(
                sandboxes[provider],
                connection,
              );

              const encoded = reading && Option.getOrNull(encodeSandboxReading(reading));

              const problem =
                failure?.message ??
                (reading && !encoded ? "The provider returned an invalid sandbox reading." : null);

              return {
                provider,
                connected: true,
                failed: problem !== null,
                read: encoded !== null,
                failure: problem,
                reading: encoded,
              };
            }),
            { concurrency: "unbounded" },
          );

          const machineGroups = yield* groups.all;
          yield* requireSettings(area);
          const latest = yield* review.sandboxState();

          if (latest.providers.some((connection, index) => connection !== saved.providers[index])) {
            return yield* invalid("A sandbox connection changed. Request the list again.");
          }

          return settingsPage(
            area,
            { providers, before: latest.before, groups: machineGroups.map(describeIcon) },
            privateRevision(area, latest),
          );
        }

        case "backups": {
          const state = yield* review.backupState();

          const drive =
            target === "folder"
              ? yield* backups.inspect.pipe(
                  Effect.catchTag("BucketFailure", ({ message }) => invalid(message)),
                )
              : undefined;

          const folder = yield* SubscriptionRef.get(backups.folderProgress);

          const { running, checked, finished, failed, next } = yield* SubscriptionRef.get(
            backups.progress,
          );

          return settingsPage(
            area,
            {
              settings: publicPlan(state.settings),
              ...(state.savedPolicy && { savedPolicy: state.savedPolicy }),
              ...(drive && { drive }),
              ...(state.folder && {
                mounted: {
                  ...state.folder,
                  running: folder.running && {
                    ...folder.running,
                    startedAt: DateTime.formatIso(folder.running.startedAt),
                  },
                  checked: folder.checked && { at: DateTime.formatIso(folder.checked.at) },
                  finished: folder.finished && {
                    at: DateTime.formatIso(folder.finished.at),
                    bytes: folder.finished.bytes,
                  },
                  failed: folder.failed && { at: DateTime.formatIso(folder.failed.at) },
                  next: folder.next && DateTime.formatIso(folder.next),
                },
              }),
              encrypted: state.recipient !== null,
              running: running && { ...running, startedAt: DateTime.formatIso(running.startedAt) },
              checked: checked && { at: DateTime.formatIso(checked.at) },
              finished: finished && { at: DateTime.formatIso(finished.at), bytes: finished.bytes },
              failed: failed && { at: DateTime.formatIso(failed.at) },
              next: next && DateTime.formatIso(next),
            },
            privateRevision(area, state),
          );
        }

        case "prices": {
          if (target !== undefined) {
            const models = yield* modelPrices.readForUpdate;

            return settingsPage(area, modelSettings(models, target), undefined, "UpdatePrice");
          }

          const { models, rates } = yield* sql.withTransaction(
            Effect.all({ models: modelPrices.readForUpdate, rates: runnerPrices.readForUpdate }),
          );

          return settingsPage(
            area,
            { models, runners: runnerSettings(rates) },
            revisionOf(area, { models, rates }),
          );
        }

        case "updates": {
          const { newerVersion } = yield* releases.checkNow.pipe(
            Effect.mapError(() =>
              blockedAction("The hub couldn't check for updates. Try again later."),
            ),
          );

          return settingsPage(area, { hubVersion, newerVersion });
        }

        case "alerts":
          return settingsPage(area, alertSettings(yield* alerts.state(alertReader)));

        case "tracing": {
          const { enabled, destination, development, viewer, lastSent, failure } =
            yield* tracing.read;

          return settingsPage(
            area,
            {
              enabled,
              sendsTo: destination,
              localOnly: development,
              viewer,
              lastSent: lastSent && DateTime.formatIso(lastSent),
              failure: failure && {
                since: DateTime.formatIso(failure.since),
                status: failure.status,
              },
            },
            revisionOf(area, traceRevisionFields(enabled)),
          );
        }

        case "scanning":
        case "cleanup":
        case "automation":
        case "library":
          return settingsPage(area, yield* values[area]);

        default: {
          const exhaustive: never = area;

          return exhaustive;
        }
      }
    });

    const apply = Effect.fn("Client.applySetting")(function* (
      requested: SettingAction,
      revision: string,
    ) {
      const area = areaOf[requested._tag];
      const caller = yield* requireSettings(area);

      if (!ownAreas.includes(area) && !projectAreas.includes(area) && caller.role !== "admin") {
        return yield* new Denied();
      }

      const { owner } = caller;

      const check = Effect.fnUntraced(function* (current: unknown) {
        yield* caller.settings;

        if (revision !== revisionOf(area, current)) {
          return yield* changed();
        }

        return undefined;
      });

      const record = (event: SharedEvent) =>
        audit.person(owner).pipe(Effect.flatMap((by) => audit.record(event, by, caller.id)));

      const note = (setting: Extract<OwnerEvent, { _tag: "ClientSettingChanged" }>["setting"]) =>
        audit.recordForOwner({
          owner,
          by: requesterOf(caller),
          event: { _tag: "ClientSettingChanged", setting },
          detail: {},
        });

      const icon = chosenArt(requested);

      if (icon && !knownIcon(icon)) {
        return yield* invalid((yield* iconSearch).unknownIcon(icon));
      }

      const action = canonicalAction(requested);

      if (!action) {
        return yield* invalid(
          "Choose a Lucide symbol such as tree-pine. Find names at https://lucide.dev/icons/.",
        );
      }

      const update = settings(record);
      const edit = machineChanges(record);

      switch (action._tag) {
        case "EditProblem":
        case "SeparateProblem":
        case "SaveProjectGroup":
        case "ArrangeProjectGroups":
        case "SetProjectAppearance":
          return yield* applyProjectAction(caller, action, revision);
        case "SetDisplay":
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`select id from users where id=${owner} for update`;
              yield* caller.settings;

              if (
                revision !== privateRevision("preferences", yield* review.personal.display(owner))
              ) {
                return yield* changed();
              }

              yield* preferences.update(owner, action.input);
              yield* note("preferences");

              return yield* sql.afterCommit(notices.publish(owner, ["preferences"]));
            }),
          );
        case "DisableGravatar":
        case "SetProviderIcon":
          return yield* review.admin.direct(action, revision, caller, note);
        case "CreateUser":
        case "UpdateUser":
        case "DemoteUser":
        case "SetUserPassword":
        case "UnlinkTailscale":
        case "DeleteUser":
        case "EnableTailscale":
        case "EnablePasswords":
        case "DisableSignIn":
        case "SetOidcSettings":
        case "EnableGravatar":
        case "PairMachine":
        case "ReconnectMachine":
        case "ChangeAgent":
        case "SetMachineSessions":
        case "SetSessionCollection":
        case "CreateToken":
        case "UpdateClient":
        case "RevokeClient":
        case "ChangePassword":
        case "LinkGithub":
        case "UnlinkGithub":
        case "EnableLibraryScripts":
        case "ShowPersonalDetails":
        case "DismissProblem":
        case "ReopenProblem":
        case "DeleteProjectGroup":
        case "MoveSession":
        case "ConnectGithub":
        case "DisconnectGithub":
        case "ConnectTailscale":
        case "DisconnectTailscale":
        case "ConnectSandboxes":
        case "DisconnectSandboxes":
        case "SetBackupFolder":
        case "DisableBackupFolder":
        case "BackUpToFolder":
        case "SetBackupSchedule":
        case "SetBackups":
        case "TurnOffBackups":
        case "BackUpNow":
        case "ShowBackupKey":
        case "SetBackupEncryption":
          return yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* lockRequests(owner);
              yield* requireSettings(area);
              const found = yield* review.inspect(owner, caller.id, action, "forDecision");

              if (revision !== found.revision) {
                return yield* changed();
              }

              if (found.problem) {
                return yield* invalid(found.problem);
              }

              return yield* askForApproval(caller, {
                action: "ChangeSettings",
                name: found.name,
                target: action._tag + "/" + found.target,
                input: { change: action },
                revision: found.facts,
                seen: [found.facts],
              });
            }),
          );
        case "PlaceSandboxes":
          return yield* placement.place(
            action.input.before,
            Effect.fnUntraced(function* () {
              yield* caller.settings;
              const next = action.input.before;
              const saved = yield* review.sandboxState("forDecision");

              if (next !== null && !(yield* groups.all).some(({ id }) => id === next)) {
                return yield* invalid("Choose a machine group ID or null.");
              }

              if (revision !== privateRevision(area, saved)) {
                return yield* changed();
              }

              if (saved.before !== next) {
                yield* note("groups");
              }

              return undefined;
            }),
          );
        case "UpdatePrice":
          return yield* update.UpdatePrice(
            action.input,
            Effect.fnUntraced(function* (current) {
              const { model, price } = action.input;
              const selected = modelSettings(current, model);

              if (revision === revisionOf(area, selected)) {
                yield* caller.settings;
              } else {
                yield* check({ models: current, rates: yield* runnerPrices.readForUpdate });
              }

              if (price !== null && hasBuiltInPriceOnly(model, current)) {
                return yield* invalid(
                  "This model already has a listed price and no override to edit.",
                );
              }

              return undefined;
            }),
          );
        case "UpdateRunnerPrice":
          return yield* saveRunnerPrice(runnerPrices, action.input, record, (rates) =>
            modelPrices.readForUpdate.pipe(Effect.flatMap((models) => check({ models, rates }))),
          );
        case "UpdatePolling":
          return yield* update.UpdatePolling(action.input, check);
        case "UpdateCleanup":
          return yield* update.UpdateCleanup(action.input, check);

        case "SetTracing": {
          const status = yield* tracing.read;

          if (status.destination === null || status.development) {
            return yield* invalid(
              "To control tracing here, set OTEL_EXPORTER_OTLP_TRACES_ENDPOINT instead of FLEETFROG_TRACE_PORT and restart the hub.",
            );
          }

          return yield* update.SetTracing(action.input, ({ enabled }) =>
            check(traceRevisionFields(enabled)),
          );
        }

        case "UpdateAutomation": {
          const { reason: _, ...patch } = action.input;
          const { emptyTrashDays, updateAgents } = patch;

          return yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* lockRequests(owner);
              const current = yield* automation.readForUpdate;
              yield* check(current);

              if (
                emptyTrashDays === undefined ||
                emptyTrashDays === null ||
                !emptiesSooner(current, { emptyTrashDays })
              ) {
                return yield* update.UpdateAutomation(patch);
              }

              if (updateAgents !== undefined) {
                return yield* invalid(
                  "Set emptyTrashDays on its own, because your person has to approve it.",
                );
              }

              return yield* askForApproval(caller, {
                action: "EmptyTrashAutomatically",
                target: "automation",
                name: `after ${emptyTrashDays} days`,
                input: action.input,
                revision,
                seen: [settingSeen(current)],
              });
            }),
          );
        }

        case "SetLibrarySettings":
          return yield* saveLibrarySettings(library, action.input, record, check).pipe(
            Effect.andThen(notices.publish("everyone", ["librarySettings"])),
          );

        case "DismissAlert":
          return yield* alerts.dismiss(
            alertReader,
            action.input,
            record,
            Effect.fnUntraced(function* (state) {
              yield* check(alertSettings(state));

              if (!state.active.some(({ id }) => id === action.input.id)) {
                return yield* invalid("Choose an alert ID from the alerts area.");
              }

              return undefined;
            }),
          );

        case "SwitchAlert": {
          const { known } = yield* alerts.turn(alertReader, action.input, record, (state) =>
            check(alertSettings(state)),
          );

          return known
            ? undefined
            : yield* invalid(
                action.input.on
                  ? "Choose an entry from turnedOff in the alerts area."
                  : "Choose a condition and subject from alerts-list.",
              );
        }

        case "ChangeIgnoredGithubOwners":
          return yield* saveIgnoredOwners(
            github,
            action.input,
            record,
            Effect.fnUntraced(function* (previous) {
              if (!previous) {
                return yield* invalid("Ask your person to connect GitHub in Settings > GitHub.");
              }

              yield* caller.settings;

              if (revision !== privateRevision(area, previous)) {
                return yield* changed();
              }

              if (
                !previous.ignored.includes(action.input.owner) &&
                !(yield* availableOwners(previous)).includes(action.input.owner)
              ) {
                return yield* invalid("Choose an owner from the GitHub area.");
              }

              return undefined;
            }),
          );
        case "ChangeIgnoredTailscaleDevices":
          return yield* tailscale.save(
            (previous) => changeIgnoredDevices(previous, action.input),
            Effect.fnUntraced(function* (previous) {
              if (!previous) {
                return yield* invalid(
                  "Ask your person to connect Tailscale in Settings > Tailscale.",
                );
              }

              yield* caller.settings;

              if (revision !== privateRevision(area, previous)) {
                return yield* changed();
              }

              const { unpaired } = tailscaleStatus(
                previous,
                tailscaleReadingsFrom(previous, yield* SubscriptionRef.get(tailscaleReadings)),
                yield* machines.tailscaleNodes,
              );

              if (
                !previous.ignored.includes(action.input.nodeId) &&
                !unpaired.some(({ nodeId }) => nodeId === action.input.nodeId)
              ) {
                return yield* invalid(
                  "Choose an ignored or unpaired device from the Tailscale area.",
                );
              }

              if (changeIgnoredDevices(previous, action.input) !== previous) {
                yield* note("tailscale");
              }

              return undefined;
            }),
          );

        case "SetRepositoryLayout": {
          const problem = layoutProblem(action.input);

          if (problem) {
            return yield* invalid(problem);
          }

          return yield* sql.withTransaction(
            Effect.gen(function* () {
              yield* sql`select id from users where id=${owner} for no key update`;
              yield* caller.settings;
              const current = yield* layouts.get(owner);

              if (revision !== String(current.revision)) {
                return yield* changed();
              }

              yield* layouts.save(owner, action.input, current.revision);
              yield* note("repos");

              return yield* sql.afterCommit(notices.publish(owner, ["repositoryLayout"]));
            }),
          );
        }

        case "RenameMachine":
        case "SetMachineSshName":
        case "SetMachineFleetStats":
        case "SetMachineLinks":
        case "SetMachinePurpose":
        case "SetMachineIcon":
        case "SetMachineDiskFigure":
        case "SaveMachineGroup":
        case "SetMachineGroup":
        case "SetArchiveFolder":
        case "SetMachineRepos":
        case "ArrangeMachineGroups":
        case "DeleteMachineGroup":
          return yield* Effect.gen(function* () {
            if ("machineId" in action.input) {
              const machine = yield* machines.findForChange(action.input.machineId);
              yield* check(machineSettings(machine));

              if (
                action._tag === "SetMachineGroup" &&
                action.input.groupId !== null &&
                !(yield* groups.all).some(({ id }) => id === action.input.groupId)
              ) {
                return yield* invalid(
                  "Choose a group ID from the machine-groups area or use null to ungroup the machine.",
                );
              }
            } else {
              yield* sql`lock table machine_groups in share row exclusive mode`;
              yield* sql`select id from machines order by id for no key update`;
              const current = yield* groupSettings;
              yield* check(current);
              const ids = new Set(current.groups.map(({ id }) => id));
              const known = new Set(current.machines.map(({ machineId }) => machineId));

              if (
                action._tag === "ArrangeMachineGroups" &&
                (new Set(action.input.groupIds).size !== ids.size ||
                  action.input.groupIds.length !== ids.size ||
                  action.input.groupIds.some((id) => !ids.has(id)))
              ) {
                return yield* invalid("Include each machine group ID exactly once in groupIds.");
              }

              if (action._tag === "DeleteMachineGroup" && !ids.has(action.input.groupId)) {
                return yield* invalid("Choose a group ID from the machine-groups area.");
              }

              if (
                action._tag === "SaveMachineGroup" &&
                action.input.machines.some((id) => !known.has(id))
              ) {
                return yield* invalid("Use only machine IDs listed in the machine-groups area.");
              }
            }

            switch (action._tag) {
              case "RenameMachine":
                return yield* edit.RenameMachine(action.input);
              case "SetMachineSshName":
                return yield* edit.SetMachineSshName(action.input);
              case "SetMachineFleetStats":
                return yield* edit.SetMachineFleetStats(action.input);
              case "SetMachineLinks":
                return yield* edit.SetMachineLinks(action.input);
              case "SetMachinePurpose":
                return yield* edit.SetMachinePurpose(action.input);

              case "SetMachineIcon": {
                yield* edit.SetMachineIcon(action.input);

                return yield* note("icon");
              }

              case "SetMachineDiskFigure":
                yield* edit.SetMachineDiskFigure(action.input);

                return yield* note("disk");

              case "SetArchiveFolder":
                return yield* edit.SetArchiveFolder({
                  machineId: action.input.machineId,
                  folder: action.input.archiveFolder,
                });
              case "SetMachineRepos":
                return yield* edit.SetMachineFeature({
                  machineId: action.input.machineId,
                  feature: "repositories",
                  enabled: action.input.repos,
                });
              case "SaveMachineGroup":
                {
                  const { group, machines: members } = action.input;

                  const previous =
                    group.icon === undefined
                      ? (yield* groups.all).find((g) => g.id === group.id)
                      : undefined;

                  yield* edit.SaveMachineGroup({
                    group: { icon: previous?.icon ?? null, ...group },
                    machines: members,
                  });
                }

                break;
              case "SetMachineGroup":
                yield* edit.SetMachineGroup(action.input);
                break;
              case "ArrangeMachineGroups":
                yield* edit.ArrangeMachineGroups(action.input);
                break;
              case "DeleteMachineGroup":
                yield* edit.DeleteMachineGroup(action.input);
                break;
            }

            return yield* note("groups");
          }).pipe(
            sql.withTransaction,
            Effect.andThen(feed.invalidate),
            Effect.andThen(
              action._tag === "SetArchiveFolder" || action._tag === "SetMachineRepos"
                ? sessions.reconfigure(action.input.machineId)
                : Effect.void,
            ),
            Effect.uninterruptible,
          );

        case "SetMenuBar":
          yield* check(machineSettings(yield* machines.find(action.input.machineId)));

          yield* setMenuBar({
            machineId: action.input.machineId,
            visible: action.input.menuBar,
          }).pipe(
            Effect.catchTag("MenuBarUnavailable", () =>
              Effect.fail(
                invalid(
                  "This machine didn't answer. It must be a connected Mac whose settings include menuBar.",
                ),
              ),
            ),
          );

          return yield* note("menuBar");

        default: {
          const exhaustive: never = action;

          return exhaustive;
        }
      }
    });

    return {
      Actions: ({ area: requested, target, cleanOnly, ...activity }) =>
        Effect.gen(function* () {
          const caller = yield* CurrentCaller;

          if (caller._tag !== "Grant") {
            return yield* new Denied();
          }

          if (requested !== "activity" && Object.keys(activity).length) {
            return yield* invalid("Use audit log filters with the activity area.");
          }

          const allowed = (check: typeof caller.settings) =>
            check.pipe(
              Effect.as(true),
              Effect.catchTag("Denied", () => Effect.succeed(false)),
            );

          const canChangeSettings = yield* allowed(caller.settings);
          const fleet = yield* allowed(caller.fleetActions);

          const editing = yield* Effect.isSuccess(libraryEditor);

          const canUpdateService =
            requested === requestsArea && (yield* allowed(caller.containerControl));

          const canReadCleanup =
            requested === requestsArea && (yield* allowed(caller.containerCleanup));

          const canPublishSkills =
            requested === requestsArea && (yield* allowed(caller.skillsEdit));

          if (
            !canChangeSettings &&
            !fleet &&
            !editing &&
            !canReadCleanup &&
            !canUpdateService &&
            !canPublishSkills
          ) {
            return yield* new Denied();
          }

          const sessionsAllowed = editing && (yield* allowed(Effect.asVoid(caller.history)));

          const available = [
            ...(canChangeSettings
              ? caller.role === "admin"
                ? areas.filter((a) => !projectAreas.includes(a))
                : ownAreas
              : []),
            ...(editing ? projectAreas.filter((a) => a !== "move-session" || sessionsAllowed) : []),
            ...(fleet ? fleetAreasFor(caller.role) : []),
            ...(editing
              ? deletionAreas.filter((area) => area !== "delete-session" || sessionsAllowed)
              : []),
            ...(fleet && caller.role === "admin" ? [syncToT3CodeArea] : []),
            ...(canChangeSettings || editing ? ["icons"] : []),
            requestsArea,
          ];

          if (requested === "icons" && available.includes(requested)) {
            const { current, help } = (yield* iconSearch).iconMatches(target ?? "");

            return {
              areas: available,
              current,
              help:
                help +
                " Pass a search term as target. Use the key for a group or project. For a machine, use the name after the colon.",
            };
          }

          if (requested === requestsArea) {
            return {
              areas: available,
              ...(yield* listRequests(
                caller,
                canReadCleanup,
                canUpdateService,
                fleet && caller.role === "admin",
                target,
              )),
            };
          }

          if (requested === syncToT3CodeArea) {
            return { areas: available, ...(yield* readT3Sync) };
          }

          const deletion = deletionAreas.find((area) => area === requested);

          if (deletion) {
            return { areas: available, ...(yield* readDeletion(deletion, target)).page };
          }

          const operation = fleetAreas.find((value) => value === requested);

          if (operation && fleet && !available.includes(operation)) {
            return yield* new Denied();
          }

          if (operation) {
            return {
              areas: available,
              ...(yield* operations.read(caller, operation, {
                activity,
                target,
                cleanOnly,
              })),
            };
          }

          if (requested === undefined && target === undefined) {
            return {
              areas: available,
              ...(fleet && caller.role === "admin" && { fileTransfers: true }),
            };
          }

          const area = areas.find((value) => value === requested);

          if (!area) {
            return yield* invalid(
              "Choose an available area or ask your person to open Settings in the dashboard.",
            );
          }

          if (!available.includes(area)) {
            return yield* new Denied();
          }

          return { areas: available, ...(yield* read(area, caller, target)) };
        }).pipe(rpcStorage),
      Act: ({ action, revision, input }) => {
        if (Object.hasOwn(PersonalDeletion.cases, action)) {
          return decodePersonalDeletion({ _tag: action, input }).pipe(
            Effect.mapError(invalidInput),
            Effect.flatMap((change) => askForDeletion(change, revision)),
            rpcStorage,
          );
        }

        if (Object.hasOwn(T3SyncAction.cases, action)) {
          return decodeT3SyncAction({ _tag: action, input }).pipe(
            Effect.mapError(invalidInput),
            Effect.flatMap((change) => askForT3Sync(change, revision)),
            rpcStorage,
          );
        }

        return Object.hasOwn(FleetAction.cases, action)
          ? decodeFleetAction({ _tag: action, input }).pipe(
              Effect.mapError(invalidInput),
              Effect.flatMap((change) => operations.run(change, revision)),
              Effect.catchTags({
                Forbidden: () => Effect.fail(new Denied()),
                MachineNotFound: () => Effect.fail(changed()),
                RepositoryNotFound: () => Effect.fail(changed()),
                NothingToRun: () =>
                  Effect.fail(
                    invalid("No checkout can run this action. Check the selection and rescan."),
                  ),
                NoCloneSource: () => Effect.fail(changed()),
              }),
              rpcStorage,
            )
          : decodeAction({ _tag: action, input }).pipe(
              Effect.mapError((error) => invalidInput(error, action)),
              Effect.flatMap((change) => apply(change, revision)),
              Effect.catchTags({
                RepositoryLayoutChanged: () => Effect.fail(changed()),
                MachineNotFound: () =>
                  Effect.fail(invalid("Choose a machine ID from the machines area.")),
                MachineGroupChanged: () => Effect.fail(changed()),
                InvalidArchiveFolder: ({ reason }) => Effect.fail(invalid(reason)),
                FeatureUnsupported: () => Effect.fail(invalid(reportsNoRepositories)),
                FeatureOffOnMachine: () => Effect.fail(invalid(repositoriesOffOnMachine)),
                MachineGroupNameTaken: () =>
                  Effect.fail(invalid("Choose a different name for this machine group.")),
                InvalidImage: () =>
                  Effect.fail(
                    invalid(
                      "Use a PNG, JPEG or WebP icon up to 512 KiB with the matching media type.",
                    ),
                  ),
              }),
              Effect.map((receipt) => receipt ?? { applied: action }),
              rpcStorage,
            );
      },
    };
  }),
);
