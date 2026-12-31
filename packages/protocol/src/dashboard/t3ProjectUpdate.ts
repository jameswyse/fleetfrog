import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";

import { GroupColor } from "../domain/group.ts";
import { MachineId } from "../domain/machine.ts";
import { T3Project, T3Unavailable } from "../domain/t3Projects.ts";
import { ClientAuthentication, Denied, ProjectsUnavailable } from "./clientRpcs.ts";
import { DirectoryIcon } from "./projectDirectory.ts";

const PlannedFolder = Schema.Struct({
  path: Schema.String,
  repository: Schema.NullOr(Schema.String),
});
export type PlannedFolder = typeof PlannedFolder.Type;

const change = { key: Schema.String, chosen: Schema.Boolean };

export const PlannedT3Change = Schema.TaggedUnion({
  Add: {
    ...change,
    folders: Schema.Array(PlannedFolder),
    beside: Schema.NullOr(Schema.String),
  },
  Update: {
    ...change,
    renamedFrom: Schema.NullOr(Schema.String),
    icon: Schema.Boolean,
    folders: Schema.Array(PlannedFolder),
    restores: Schema.Boolean,
    holdsOtherRepositories: Schema.Boolean,
  },
  Archive: {
    ...change,
    title: Schema.String,
    folders: Schema.Array(Schema.String),
    unfinished: Schema.Boolean,
    ownSettings: T3Project.fields.ownSettings,
  },
  FolderTaken: { by: Schema.String },
});
export type PlannedT3Change = typeof PlannedT3Change.Type;

export const PlannedT3Project = Schema.Struct({
  projectId: Schema.String,
  name: Schema.String,
  icon: DirectoryIcon,
  color: Schema.NullOr(GroupColor),
  machines: Schema.Array(
    Schema.Struct({ machineId: MachineId, changes: Schema.Array(PlannedT3Change) }),
  ),
});
export type PlannedT3Project = typeof PlannedT3Project.Type;

export const T3MachineProblem = Schema.Literals([
  ...T3Unavailable.literals,
  "Offline",
  "OldAgent",
  "NoAnswer",
]);
export type T3MachineProblem = typeof T3MachineProblem.Type;

export const T3ProjectsPlan = Schema.Struct({
  projects: Schema.Array(PlannedT3Project),
  machines: Schema.Array(
    Schema.Struct({
      machineId: MachineId,
      label: Schema.String,
      problem: Schema.NullOr(T3MachineProblem),
    }),
  ),
});
export type T3ProjectsPlan = typeof T3ProjectsPlan.Type;

export const T3ChangeNotMade = Schema.TaggedUnion({
  ProjectChanged: {},
  FolderUnavailable: { path: Schema.String },
  InvalidPicture: {},
  PictureNotSaved: {},
  Refused: { detail: Schema.NullOr(Schema.String) },
  Unfinished: {},
  NotReached: {},
});
export type T3ChangeNotMade = typeof T3ChangeNotMade.Type;

export const T3MachineResult = Schema.Struct({
  machineId: MachineId,
  result: Schema.TaggedUnion({
    Updated: {
      notMade: Schema.Array(Schema.Struct({ key: Schema.String, reason: T3ChangeNotMade })),
      stopped: Schema.NullOr(T3Unavailable),
    },
    PlanChanged: {},
    Unavailable: { problem: T3MachineProblem },
  }),
});
export type T3MachineResult = typeof T3MachineResult.Type;

export const ChosenT3Changes = Schema.Struct({
  machineId: MachineId,
  keys: Schema.NonEmptyArray(Schema.String),
});
export type ChosenT3Changes = typeof ChosenT3Changes.Type;

export const T3SyncReview = Schema.Struct({
  projects: Schema.Array(PlannedT3Project),
  machines: Schema.Array(Schema.Struct({ machineId: MachineId, label: Schema.String })),
  changes: Schema.NonEmptyArray(ChosenT3Changes),
});
export type T3SyncReview = typeof T3SyncReview.Type;

const error = Schema.Union([Denied, ProjectsUnavailable]);

export const T3ProjectRpcs = RpcGroup.make(
  Rpc.make("PlanT3Projects", { success: T3ProjectsPlan, error }),
  Rpc.make("UpdateT3Projects", {
    payload: { changes: Schema.NonEmptyArray(ChosenT3Changes) },
    success: T3MachineResult,
    error,
    stream: true,
  }),
).middleware(ClientAuthentication);
