import { Effect } from "effect";

import { CurrentCaller, Denied, SkillRpcs } from "@fleetfrog/protocol/dashboard/clientRpcs";

import { rpcStorage } from "../persistence/storageFailure.ts";
import { snapshot } from "../persistence/transaction.ts";
import { editDraft } from "./editDraft.ts";
import { findRepositorySkills, importSkills } from "./import/importSkills.ts";
import { readMachineSkills } from "./machineSkills.ts";
import { publishSkills, restoreSkills } from "./publishSkills.ts";
import { requestSkillsPublish, waitingPublishRequests } from "./requestSkillsPublish.ts";
import { skillsReader } from "./skillAccess.ts";
import { refuse } from "./skillItem.ts";
import { readContents, readDraft, readPublished, readVersions } from "./skillStorage.ts";

export const SkillHandlers = SkillRpcs.toLayer({
  ReadSkills: () =>
    Effect.gen(function* () {
      const owner = yield* skillsReader;
      const caller = yield* CurrentCaller;

      return yield* Effect.all({
        published: readPublished(owner),
        draft: readDraft(owner),
        versions: readVersions(owner),
        requests: caller._tag === "Owner" ? waitingPublishRequests(owner) : Effect.succeed([]),
      });
    }).pipe(snapshot),
  ReadMachineSkills: () => Effect.flatMap(skillsReader, readMachineSkills).pipe(rpcStorage),
  ReadSkillVersion: ({ version }) =>
    Effect.gen(function* () {
      const found = yield* readPublished(yield* skillsReader, version);

      return found ?? (yield* refuse(`There's no version ${version}.`));
    }).pipe(rpcStorage),
  ReadSkillFile: ({ checksum }) =>
    Effect.flatMap(skillsReader, (owner) => readContents(owner, checksum)).pipe(rpcStorage),
  EditSkillsDraft: (input) => editDraft(input).pipe(rpcStorage),
  PublishSkills: (input) => publishSkills(input).pipe(rpcStorage),
  RestoreSkills: (input) => restoreSkills(input).pipe(rpcStorage),
  FindRepositorySkills: (input) => findRepositorySkills(input).pipe(rpcStorage),
  ImportSkills: (input) => importSkills(input).pipe(rpcStorage),
  RequestSkillsPublish: (input) =>
    Effect.gen(function* () {
      const caller = yield* CurrentCaller;

      return caller._tag === "Grant"
        ? yield* requestSkillsPublish(caller, input)
        : yield* new Denied();
    }).pipe(rpcStorage),
});
