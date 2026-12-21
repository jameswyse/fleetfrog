import { hash, randomUUID } from "node:crypto";

import { InMemory } from "@alchemy.run/domain/InMemory";
import { Context, Deferred, Effect, Layer, Schedule } from "effect";
import { SqlClient } from "effect/sql";
import { assert, test } from "ubqtest";

import { AdmissionRevision } from "@fleetfrog/domain/AdmissionRevision.context";
import { CreateProject } from "@fleetfrog/domain/Project/CreateProject.command";
import { DeleteProject } from "@fleetfrog/domain/Project/DeleteProject.command";
import { OwnerProjects } from "@fleetfrog/domain/Project/OwnerProjects.view";
import { Project } from "@fleetfrog/domain/Project/Project.aggregate";
import { Handlers, Projects } from "@fleetfrog/domain/Projects.model";
import { UserId } from "@fleetfrog/protocol/domain/user";
import { liveEffect } from "@fleetfrog/testing/effectTest";

import { readDirectory } from "../../projects/projectDirectory.ts";
import { domainStore, ProjectStore } from "../../projects/projectStore.ts";
import { testLostCommit } from "../../projects/testLostCommit.ts";
import { testHubConfig } from "../../testHubConfig.ts";
import { upgradedTestDatabase } from "./testDatabaseUpgrade.ts";

const owner = UserId.make(randomUUID());
const live = randomUUID();
const removed = randomUUID();

const upgrade = upgradedTestDatabase(
  "0014_projects",
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`insert into users(id,email,display_name,role,created_at)
    values (${owner},'owner@example.test','Owner','admin','2026-01-01T00:00:00.000Z')`;
    yield* sql`insert into project_installation(id,storage) values(1,'cluster')`;
    yield* sql`insert into project_appearance(owner,project_id,icon) values
      (${owner},${live},'apple'),(${owner},${removed},'apple')`;
  }),
);

test(
  "upgrade checks the aggregate behind each listed project before accepting access",
  liveEffect(() =>
    Effect.gen(function* () {
      const records = yield* Project;
      const view = yield* OwnerProjects;
      const key = hash("sha256", owner);

      for (const projectId of [live, removed]) {
        const receipt = yield* records.send(
          new CreateProject({ owner: key, projectId, name: "Orchard\0North" }),
        );

        yield* view.get(key, { atLeast: receipt });
      }

      const listed = yield* view.get(key);
      yield* records
        .send(new DeleteProject({ owner: key, projectId: removed, revision: 1 }))
        .pipe(Effect.provideService(AdmissionRevision, 1));
      const gate = yield* Deferred.make<void>();

      let failed = false;

      const sql = yield* SqlClient.SqlClient;

      const context = yield* Layer.build(domainStore).pipe(
        Effect.provideService(
          SqlClient.SqlClient,
          testLostCommit(sql, sql`select 1 from project_installation where seeded`),
        ),
        Effect.provideService(OwnerProjects, {
          ...view,
          get: () =>
            Effect.gen(function* () {
              yield* Deferred.await(gate);

              if (!failed) {
                failed = true;

                return yield* Effect.die(new Error("runner storage unavailable"));
              }

              return listed;
            }),
        }),
      );

      const store = Context.get(context, ProjectStore);
      assert.equal((yield* Effect.flip(store.list(owner)))._tag, "ProjectsUnavailable");
      yield* Deferred.succeed(gate, undefined);

      const projects = yield* store.list(owner).pipe(
        Effect.retry({
          while: (e) => e._tag === "ProjectsUnavailable",
          schedule: Schedule.spaced("10 millis"),
        }),
        Effect.timeout("4 seconds"),
      );

      assert.equal(projects[0]?.name, "Orchard\0North");
      assert.deepEqual(
        projects.map((p) => p.projectId),
        [live],
      );
      assert.deepEqual(
        (yield* readDirectory(owner))?.appearances.map((p) => p.projectId),
        [live],
      );
      const restarted = Context.get(yield* Layer.build(Layer.fresh(domainStore)), ProjectStore);
      assert.deepEqual(yield* restarted.list(owner), projects);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          upgrade,
          testHubConfig({ projects: "cluster" }),
          Projects.layer(Handlers).pipe(Layer.provide(InMemory)),
        ),
      ),
    ),
  ),
);
