import { Effect, Schema, SubscriptionRef } from "effect";
import { SqlClient } from "effect/sql";

import { ActionChanged, InvalidAction } from "@fleetfrog/protocol/dashboard/clientActions";
import { ActionRpcs, CurrentCaller, Denied } from "@fleetfrog/protocol/dashboard/clientRpcs";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import {
  hasBuiltInPriceOnly,
  listedPrice,
  undatedModel,
} from "@fleetfrog/protocol/domain/modelPrices";

import { AuditLog, requesterOf } from "../activity/auditLog.ts";
import { FleetFeed } from "../catalogue/fleetFeed.ts";
import { ChangeNotices } from "../dashboard/changeNotices.ts";
import { readingsFrom as githubReadingsFrom, GithubReadings } from "../github/githubReadings.ts";
import { githubStatus } from "../github/githubStatus.ts";
import { GithubStore, saveIgnoredOwners } from "../github/githubStore.ts";
import { MachineGroupStore } from "../machines/machineGroupStore.ts";
import { MachineStore } from "../machines/machineStore.ts";
import { rpcStorage } from "../persistence/storageFailure.ts";
import { privateLink } from "../projects/visibleMachines.ts";
import { AutomationStore } from "../settings/automationStore.ts";
import { changeMachineSettings } from "../settings/changeMachineSettings.ts";
import { changeSettings } from "../settings/changeSettings.ts";
import { CleanupStore } from "../settings/cleanupStore.ts";
import { LibrarySettingsStore, saveLibrarySettings } from "../settings/librarySettingsStore.ts";
import { PollingStore } from "../settings/pollingStore.ts";
import { PriceStore } from "../settings/priceStore.ts";
import { RepositoryLayoutStore } from "../settings/repositoryLayoutStore.ts";
import {
  readingsFrom as tailscaleReadingsFrom,
  TailscaleReadings,
} from "../tailscale/tailscaleReadings.ts";
import { tailscaleStatus } from "../tailscale/tailscaleStatus.ts";
import { changeIgnoredDevices, TailscaleStore } from "../tailscale/tailscaleStore.ts";
import {
  areaOf,
  areas,
  revisionOf,
  SettingAction,
  settingsPage,
  type Area,
} from "./settingActions.ts";

import type { AutomationSettings } from "@fleetfrog/protocol/domain/automation";
import type { OwnerEvent, SharedEvent } from "@fleetfrog/protocol/domain/hubEvent";
import type { UserId } from "@fleetfrog/protocol/domain/user";

import type { MachineRecord } from "../machines/machineStore.ts";

const decodeAction = Schema.decodeUnknownEffect(Schema.toCodecJson(SettingAction), {
  onExcessProperty: "error",
});

const invalid = () => new InvalidAction();
const changed = () => new ActionChanged();

const requireSettings = Effect.gen(function* () {
  const caller = yield* CurrentCaller;

  if (caller._tag !== "Grant") {
    return yield* new Denied();
  }

  yield* caller.settings;

  return caller;
});

function machineSettings(machine: MachineRecord) {
  const { id, customName, customIcon, purpose, links, diskFigure, groupId } = machine;

  return {
    machineId: id,
    name: machineLabel(machine),
    customName,
    customIcon,
    purpose,
    links: links.some(privateLink) ? null : links,
    diskFigure,
    groupId,
  };
}

const member = (machine: MachineRecord) => ({
  machineId: machine.id,
  name: machineLabel(machine),
  groupId: machine.groupId,
});

export const ActionHandlers = ActionRpcs.toLayer(
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const audit = yield* AuditLog;
    const notices = yield* ChangeNotices;
    const feed = yield* FleetFeed;
    const machines = yield* MachineStore;
    const groups = yield* MachineGroupStore;
    const layouts = yield* RepositoryLayoutStore;
    const library = yield* LibrarySettingsStore;
    const github = yield* GithubStore;
    const githubReadings = yield* GithubReadings;
    const tailscale = yield* TailscaleStore;
    const tailscaleReadings = yield* TailscaleReadings;
    const settings = yield* changeSettings;
    const machineChanges = yield* changeMachineSettings;

    const values = {
      scanning: SubscriptionRef.get((yield* PollingStore).settings),
      cleanup: SubscriptionRef.get((yield* CleanupStore).settings),
      prices: SubscriptionRef.get((yield* PriceStore).settings),
      automation: SubscriptionRef.get((yield* AutomationStore).settings),
      library: SubscriptionRef.get(library.settings),
    };

    const groupSettings = Effect.gen(function* () {
      return { groups: yield* groups.all, machines: (yield* machines.all).map(member) };
    });

    const read = Effect.fnUntraced(function* (area: Area, owner: UserId, target?: string) {
      if (target !== undefined && area !== "machines" && area !== "prices") {
        return yield* invalid();
      }

      switch (area) {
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
            return yield* invalid();
          }

          return settingsPage(area, machineSettings(found));
        }

        case "machine-groups":
          return settingsPage(area, yield* groupSettings);

        case "github": {
          const saved = yield* SubscriptionRef.get(github.connection);

          if (!saved) {
            return { current: null, help: "Connect GitHub in Settings > GitHub." };
          }

          const { owners } = githubStatus(
            saved,
            githubReadingsFrom(saved, yield* SubscriptionRef.get(githubReadings)),
          );

          return settingsPage(
            area,
            {
              ignored: saved.ignored,
              owners: owners.filter(({ token }) => token === null).map((entry) => entry.owner),
            },
            revisionOf(area, saved.ignored),
          );
        }

        case "tailscale": {
          const saved = yield* SubscriptionRef.get(tailscale.connection);

          if (!saved) {
            return { current: null, help: "Connect Tailscale in Settings > Tailscale." };
          }

          const { ignored, unpaired } = tailscaleStatus(
            saved,
            tailscaleReadingsFrom(saved, yield* SubscriptionRef.get(tailscaleReadings)),
            yield* machines.tailscaleNodes,
          );

          return settingsPage(
            area,
            {
              ignored: saved.ignored,
              devices: [...ignored, ...unpaired].map(({ nodeId, name }) => ({ nodeId, name })),
            },
            revisionOf(area, saved.ignored),
          );
        }

        case "prices": {
          const overrides = yield* values.prices;

          if (target === undefined) {
            return settingsPage(area, overrides);
          }

          const model = undatedModel(target);
          const override = overrides.find((entry) => entry.model === model) ?? null;

          return settingsPage(
            area,
            { model, override, listed: listedPrice(model) ?? null },
            revisionOf(area, overrides),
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
      action: SettingAction,
      revision: string,
    ) {
      const caller = yield* requireSettings;
      const area = areaOf[action._tag];

      if (area !== "repos" && caller.role !== "admin") {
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

      const checkAutomation = Effect.fnUntraced(function* (current: AutomationSettings) {
        yield* check(current);
        const days = action._tag === "UpdateAutomation" ? action.input.emptyTrashDays : undefined;

        if (
          days !== null &&
          days !== undefined &&
          (current.emptyTrashDays === null || days < current.emptyTrashDays)
        ) {
          return yield* invalid();
        }

        return undefined;
      });

      const update = settings(record);
      const edit = machineChanges(record);

      switch (action._tag) {
        case "UpdatePrice":
          return yield* update.UpdatePrice(
            action.input,
            Effect.fnUntraced(function* (current) {
              yield* check(current);
              const { model, price } = action.input;

              if (price !== null && hasBuiltInPriceOnly(model, current)) {
                return yield* invalid();
              }

              return undefined;
            }),
          );
        case "UpdatePolling":
          return yield* update.UpdatePolling(action.input, check);
        case "UpdateCleanup":
          return yield* update.UpdateCleanup(action.input, check);
        case "UpdateAutomation":
          return yield* update.UpdateAutomation(action.input, checkAutomation);
        case "SetLibrarySettings":
          return yield* saveLibrarySettings(library, action.input, record, check).pipe(
            Effect.andThen(notices.publish("everyone", ["librarySettings"])),
          );
        case "ChangeIgnoredGithubOwners":
          return yield* saveIgnoredOwners(
            github,
            action.input,
            record,
            Effect.fnUntraced(function* (previous) {
              if (
                !previous ||
                previous.connections.some((connection) => connection.owner === action.input.owner)
              ) {
                return yield* invalid();
              }

              yield* check(previous.ignored);

              const { owners } = githubStatus(
                previous,
                githubReadingsFrom(previous, yield* SubscriptionRef.get(githubReadings)),
              );

              if (
                !previous.ignored.includes(action.input.owner) &&
                !owners.some((entry) => entry.owner === action.input.owner)
              ) {
                return yield* invalid();
              }

              return undefined;
            }),
          );
        case "ChangeIgnoredTailscaleDevices":
          return yield* tailscale.save(
            (previous) => changeIgnoredDevices(previous, action.input),
            Effect.fnUntraced(function* (previous) {
              if (!previous) {
                return yield* invalid();
              }

              yield* check(previous.ignored);

              const { unpaired } = tailscaleStatus(
                previous,
                tailscaleReadingsFrom(previous, yield* SubscriptionRef.get(tailscaleReadings)),
                yield* machines.tailscaleNodes,
              );

              if (
                !previous.ignored.includes(action.input.nodeId) &&
                !unpaired.some(({ nodeId }) => nodeId === action.input.nodeId)
              ) {
                return yield* invalid();
              }

              if (changeIgnoredDevices(previous, action.input) !== previous) {
                yield* note("tailscale");
              }

              return undefined;
            }),
          );
        case "SetRepositoryLayout":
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

        case "RenameMachine":
        case "SetMachineLinks":
        case "SetMachinePurpose":
        case "SetMachineIcon":
        case "SetMachineDiskFigure":
        case "SaveMachineGroup":
        case "SetMachineGroup":
        case "ArrangeMachineGroups":
        case "DeleteMachineGroup":
          return yield* Effect.gen(function* () {
            if ("machineId" in action.input) {
              const machine = yield* machines.findForChange(action.input.machineId);
              yield* check(machineSettings(machine));

              if (
                action._tag === "SetMachineLinks" &&
                (machine.links.some(privateLink) || action.input.links.some(privateLink))
              ) {
                return yield* invalid();
              }

              if (
                action._tag === "SetMachineGroup" &&
                action.input.groupId !== null &&
                !(yield* groups.all).some(({ id }) => id === action.input.groupId)
              ) {
                return yield* invalid();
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
                return yield* invalid();
              }

              if (action._tag === "DeleteMachineGroup" && !ids.has(action.input.groupId)) {
                return yield* invalid();
              }

              if (
                action._tag === "SaveMachineGroup" &&
                action.input.machines.some((id) => !known.has(id))
              ) {
                return yield* invalid();
              }
            }

            switch (action._tag) {
              case "RenameMachine":
                return yield* edit.RenameMachine(action.input);
              case "SetMachineLinks":
                return yield* edit.SetMachineLinks(action.input);
              case "SetMachinePurpose":
                return yield* edit.SetMachinePurpose(action.input);
              case "SetMachineIcon":
                yield* edit.SetMachineIcon(action.input);

                return yield* note("icon");
              case "SetMachineDiskFigure":
                yield* edit.SetMachineDiskFigure(action.input);

                return yield* note("disk");
              case "SaveMachineGroup":
                yield* edit.SaveMachineGroup(action.input);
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
          }).pipe(sql.withTransaction, Effect.andThen(feed.invalidate), Effect.uninterruptible);

        default: {
          const exhaustive: never = action;

          return exhaustive;
        }
      }
    });

    return {
      Actions: ({ area: requested, target }) =>
        Effect.gen(function* () {
          const caller = yield* requireSettings;
          const available = caller.role === "admin" ? areas : ["repos"];

          if (requested === undefined && target === undefined) {
            return { areas: available };
          }

          const area = areas.find((value) => value === requested);

          if (!area) {
            return yield* invalid();
          }

          if (!available.includes(area)) {
            return yield* new Denied();
          }

          return { areas: available, ...(yield* read(area, caller.owner, target)) };
        }).pipe(rpcStorage),
      Act: ({ action, revision, input }) =>
        decodeAction({ _tag: action, input }).pipe(
          Effect.mapError(invalid),
          Effect.flatMap((change) => apply(change, revision)),
          Effect.catchTags({
            RepositoryLayoutChanged: () => Effect.fail(changed()),
            MachineNotFound: () => Effect.fail(invalid()),
            MachineGroupChanged: () => Effect.fail(changed()),
            MachineGroupNameTaken: () => Effect.fail(invalid()),
            InvalidImage: () => Effect.fail(invalid()),
          }),
          Effect.as({ applied: action }),
          rpcStorage,
        ),
    };
  }),
);
