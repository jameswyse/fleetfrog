import { Story, probe } from "@alchemy.run/domain/Story";
import { Effect } from "effect";
import { assert, test } from "ubqtest";

import { testEffect } from "@fleetfrog/testing/effectTest";

import { AdmissionRevision } from "./AdmissionRevision.context.ts";
import { AddReference, ReferenceAdded } from "./Project/AddReference.command.ts";
import { CorrectRepository, RepositoryCorrected } from "./Project/CorrectRepository.command.ts";
import { CreateProject, ProjectCreated } from "./Project/CreateProject.command.ts";
import { DeleteProject } from "./Project/DeleteProject.command.ts";
import { DuplicateLink } from "./Project/DuplicateLink.rejection.ts";
import { EditReference, ReferenceEdited } from "./Project/EditReference.command.ts";
import { LinkMissing } from "./Project/LinkMissing.rejection.ts";
import { LinkRepository, RepositoryLinked } from "./Project/LinkRepository.command.ts";
import { OrderServices, ServicesOrdered } from "./Project/OrderServices.command.ts";
import { OwnerProjects } from "./Project/OwnerProjects.view.ts";
import { Project } from "./Project/Project.aggregate.ts";
import { ProjectMissing } from "./Project/ProjectMissing.rejection.ts";
import { ProjectNotVisible } from "./Project/ProjectNotVisible.rejection.ts";
import { RemoveReference, ReferenceRemoved } from "./Project/RemoveReference.command.ts";
import { RenameProject, ProjectRenamed } from "./Project/RenameProject.command.ts";
import { RevisionConflict } from "./Project/RevisionConflict.rejection.ts";
import { UnlinkRepository, RepositoryUnlinked } from "./Project/UnlinkRepository.command.ts";
import { Projects, Handlers } from "./Projects.model.ts";

const story = Story.make(Projects, { layer: Handlers });
const id = { owner: "owner", projectId: "orchard" };
const ref = Project.ref("owner:orchard");
const create = { ...id, name: "Orchard" };
const created = new ProjectCreated(create);
const link = { linkId: "one", key: "remote:backend", purpose: "API" };
const other = { linkId: "two", key: "remote:dashboard", purpose: "Web" };
const linked = new RepositoryLinked({ ...id, link });

const reference = {
  linkId: "folder",
  label: "Source",
  purpose: "API",
  target: { _tag: "Folder", machineId: "machine", path: "/orchard" },
} as const;

const account = {
  ...reference,
  linkId: "account",
  target: { _tag: "AwsAccount", accountId: "123456789012" },
} as const;

const admitted = (revision: number) => Story.provide(AdmissionRevision, revision);
const { then: events } = Story;

test(
  "independent additions survive retries and repeating an import preserves name and purpose",
  testEffect(() =>
    story(
      Story.when(new CreateProject(create)),
      admitted(1),
      Story.when(new LinkRepository({ ...id, link }), { commandId: "add" }),
      admitted(2),
      Story.when(new LinkRepository({ ...id, link: other })),
      admitted(3),
      Story.when(new RenameProject({ ...id, name: "Orchard Labs", revision: 3 })),
      admitted(4),
      Story.when(new LinkRepository({ ...id, link }), { commandId: "add" }),
      Story.when(new CreateProject(create)),
      Story.when(
        new LinkRepository({ ...id, link: { ...link, linkId: "three", purpose: "Other" } }),
      ),
      events(
        ref,
        created,
        linked,
        new RepositoryLinked({ ...id, link: other }),
        new ProjectRenamed({ ...id, name: "Orchard Labs" }),
      ),
      Story.view(OwnerProjects, id.owner, (projects) =>
        assert.deepEqual(projects, [
          {
            name: "Orchard Labs",
            projectId: id.projectId,
            revision: 4,
            links: [
              { ...link, revision: 2 },
              { ...other, revision: 3 },
            ],
            references: [],
            retired: [],
          },
        ]),
      ),
    ),
  ),
);

test(
  "a delayed command can only add a path to its admitted revision",
  testEffect(() =>
    story(
      Story.given(ref, created),
      admitted(0),
      Story.when(new LinkRepository({ ...id, link })),
      Story.rejected(new ProjectNotVisible({ projectId: id.projectId })),
      Story.when(new AddReference({ ...id, reference })),
      Story.rejected(new ProjectNotVisible({ projectId: id.projectId })),
      admitted(1),
      Story.when(new AddReference({ ...id, reference })),
      events(ref, new ReferenceAdded({ ...id, reference })),
      admitted(2),
      Story.when(new LinkRepository({ ...id, link })),
      events(ref, linked),
      Story.state(ref, (p) => assert.match(p, { revision: 3 })),
    ),
  ),
);

test(
  "only the observed revision can change or remove a repository and retired IDs stay retired",
  testEffect(() =>
    story(
      admitted(0),
      Story.when(new RenameProject({ ...id, name: "New", revision: 1 })),
      Story.rejected(new ProjectMissing({ projectId: id.projectId })),
      Story.given(ref, created, linked, new RepositoryLinked({ ...id, link: other })),
      admitted(3),
      Story.when(new CorrectRepository({ ...id, link, revision: 1 })),
      Story.rejected(new RevisionConflict({ expected: 1, actual: 2 })),
      Story.when(new CorrectRepository({ ...id, link: { ...link, key: other.key }, revision: 2 })),
      Story.rejected(new DuplicateLink({ linkId: "two" })),
      Story.when(new CorrectRepository({ ...id, link: { ...link, purpose: "New" }, revision: 2 })),
      events(ref, new RepositoryCorrected({ ...id, link: { ...link, purpose: "New" } })),
      admitted(4),
      Story.when(new UnlinkRepository({ ...id, linkId: "one", revision: 2 })),
      Story.rejected(new RevisionConflict({ expected: 2, actual: 4 })),
      Story.when(new UnlinkRepository({ ...id, linkId: "one", revision: 4 })),
      events(ref, new RepositoryUnlinked({ ...id, linkId: "one" })),
      admitted(5),
      Story.when(new UnlinkRepository({ ...id, linkId: "one", revision: 4 })),
      Story.rejected(new LinkMissing({ linkId: "one" })),
      Story.when(new LinkRepository({ ...id, link })),
      events(ref),
      Story.state(ref, (p) => assert.match(p, { retired: ["one"], revision: 5 })),
    ),
  ),
);

test(
  "editing a reference cannot duplicate another target or add a folder before the project is visible",
  testEffect(() =>
    story(
      Story.given(ref, created, new ReferenceAdded({ ...id, reference: account })),
      admitted(0),
      Story.when(
        new EditReference({
          ...id,
          reference: { ...account, target: reference.target },
          revision: 2,
        }),
      ),
      Story.rejected(new ProjectNotVisible({ projectId: id.projectId })),
      admitted(2),
      Story.when(new AddReference({ ...id, reference })),
      events(ref, new ReferenceAdded({ ...id, reference })),
      admitted(3),
      Story.when(
        new EditReference({
          ...id,
          reference: { ...account, target: reference.target },
          revision: 2,
        }),
      ),
      Story.rejected(new DuplicateLink({ linkId: reference.linkId })),
      Story.state(ref, (p) => assert.match(p, { revision: 3 })),
    ),
  ),
);

test(
  "edited references require a fresh revision to remove",
  testEffect(() =>
    story(
      Story.given(ref, created, new ReferenceAdded({ ...id, reference })),
      admitted(2),
      Story.when(
        new EditReference({ ...id, reference: { ...reference, label: "API" }, revision: 2 }),
      ),
      events(ref, new ReferenceEdited({ ...id, reference: { ...reference, label: "API" } })),
      Story.when(
        new EditReference({ ...id, reference: { ...reference, label: "API" }, revision: 2 }),
      ),
      Story.rejected(new ProjectNotVisible({ projectId: id.projectId })),
      admitted(3),
      Story.when(new RemoveReference({ ...id, linkId: "folder", revision: 2 })),
      Story.rejected(new RevisionConflict({ expected: 2, actual: 3 })),
      Story.when(new RemoveReference({ ...id, linkId: "folder", revision: 3 })),
      events(ref, new ReferenceRemoved({ ...id, linkId: "folder" })),
      Story.state(ref, (p) => assert.match(p, { references: [], retired: ["folder"] })),
    ),
  ),
);

test(
  "deletion erases names, paths and accounts from the log and permanently retires the project",
  testEffect(() =>
    story(
      Story.given(
        ref,
        created,
        new ReferenceAdded({ ...id, reference }),
        new ReferenceAdded({
          ...id,
          reference: account,
        }),
      ),
      admitted(2),
      Story.when(new DeleteProject({ ...id, revision: 3 })),
      Story.rejected(new ProjectNotVisible({ projectId: id.projectId })),
      admitted(3),
      Story.when(new DeleteProject({ ...id, revision: 2 })),
      Story.rejected(new RevisionConflict({ expected: 2, actual: 3 })),
      Story.when(new DeleteProject({ ...id, revision: 3 })),
      Story.when(new DeleteProject({ ...id, revision: 3 })),
      Story.when(new CreateProject(create)),
      Story.rejected(new ProjectMissing({ projectId: id.projectId })),
      events(ref),
      Story.state(ref, null),
      Story.view(OwnerProjects, id.owner, Story.none),
      probe(({ internals }) =>
        Effect.gen(function* () {
          const store = internals.aggregates.get("Project");
          assert(store?.events);
          assert.deepEqual(yield* store.events(ref.id), []);
        }),
      ),
    ),
  ),
);

test(
  "service order follows the project revision and preserves folders and individual link revisions",
  testEffect(() => {
    const board = {
      ...account,
      linkId: "board",
      target: { _tag: "JiraBoard", site: "garden", boardId: "1" },
    } as const;

    const order = (...linkIds: string[]) => new OrderServices({ ...id, revision: 4, linkIds });

    return story(
      Story.given(
        ref,
        created,
        new ReferenceAdded({ ...id, reference: account }),
        new ReferenceAdded({ ...id, reference }),
        new ReferenceAdded({ ...id, reference: board }),
      ),
      admitted(4),
      Story.when(order("folder")),
      Story.rejected(new LinkMissing({ linkId: "folder" })),
      Story.when(order("board", "board")),
      Story.rejected(new DuplicateLink({ linkId: "board" })),
      Story.when(order("board")),
      events(ref, new ServicesOrdered({ ...id, linkIds: ["board"] })),
      Story.state(ref, (p) =>
        assert.match(p, {
          revision: 5,
          references: [
            { linkId: "board", revision: 4 },
            { linkId: "folder", revision: 3 },
            { linkId: "account", revision: 2 },
          ],
        }),
      ),
      admitted(5),
      Story.when(order("account")),
      Story.rejected(new RevisionConflict({ expected: 4, actual: 5 })),
      Story.when(new OrderServices({ ...id, revision: 5, linkIds: ["board", "account"] })),
      events(ref),
    );
  }),
);
