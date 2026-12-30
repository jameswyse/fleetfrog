import { Deferred, Effect, Layer, Predicate, Ref, Stream } from "effect";
import { Reactivity } from "effect/reactivity";
import { RpcTest } from "effect/rpc";
import { Locator } from "effect/ui/testing";

import { MachineIcons } from "#/rpc/Hub.ts";
import { makeOwnerClient, OwnerClient, type OwnerConnection } from "#/rpc/OwnerClient.ts";
import { testProjectHub } from "#/rpc/testProjectHub.ts";
import {
  ClientAuthentication,
  ActionRpcs,
  ClientRpcs,
  Conflict,
  CurrentCaller,
  Denied,
  HistoryRpcs,
  LibraryRpcs,
  NameRpcs,
  ProjectRpcs,
} from "@fleetfrog/protocol/dashboard/clientRpcs";
import { NativeSessionId, SessionId, windowSize } from "@fleetfrog/protocol/domain/history";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { StorageUnavailable } from "@fleetfrog/protocol/domain/storageUnavailable";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { machine as testMachine } from "../fleet/testFleet.ts";
import { usageCosting } from "../usage/testUsage.ts";

import type { Rpc, RpcGroup } from "effect/rpc";

import type { ClientGrant } from "@fleetfrog/protocol/dashboard/clientGrants";
import type { HistoryChange } from "@fleetfrog/protocol/dashboard/history";
import type { FileRequest, FileResult } from "@fleetfrog/protocol/domain/fileTransfer";
import type {
  ConversationEntry,
  EventMoves,
  ListedSession,
  PromptSender,
  PromptSteps,
  ReplyStep,
  SessionMatches,
  SessionOutline,
  ToolStep,
} from "@fleetfrog/protocol/domain/history";
import type { LibraryCounts, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";
import type {
  ProblemClosing,
  ProblemReport,
  PostProblemUpdate,
  ProjectProblem,
  ProjectRecord,
  DashboardRecordInput,
  RecordTarget,
} from "@fleetfrog/protocol/projects";

export const orchard = "f036d74d-b741-4c46-a7ea-cf941322049a";
export const workshop = "f036d74d-9bad-4101-9980-137910dc4934";
export const server = "4fb1a9b0-0000-4000-8000-3f1c5a0a7d11";
export const studio = "f5e72945-9dfe-4537-9617-cd0af1b41e7c";
export const pumpSession = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a01");
export const lidSession = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a02");
export const valveSession = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a03");
export const stockSession = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a04");
export const valvePath = "/srv/orchard/src/valve.ts";

export const pumpCopy = SessionId.make("a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c0a05");

const laptop = MachineId.make("f5e72945-9dfe-4537-9617-cd0af1b41e7d");
const { info } = testMachine;

const pictured = [
  { id: laptop, customIcon: { _tag: "Device", name: "macbook" }, info },
  { id: MachineId.make(studio), customIcon: { _tag: "Device", name: "mac-studio" }, info },
] as const;

export const studioPicture = Locator.attr("src", "/icons/devices/mac-studio.svg");

const owner = UserId.make("0f0f7f8e-3f0a-4a53-9d5e-2d8f4b7f1c11");

export const emptyGroup = "cd88d17c-68bf-4a98-80e6-77adf73adbe1";

export const snapshot = {
  directory: {
    revision: 0,
    groups: [{ id: emptyGroup, name: "Empty", color: null, icon: null }],
    appearances: [],
  },
  projects: [
    { projectId: orchard, name: "Orchard", revision: 1, links: [], references: [] },
    { projectId: workshop, name: "Workshop", revision: 1, links: [], references: [] },
  ],
  machines: [
    { machineId: studio, label: "Studio", features: { repositories: true, sessions: true } },
    { machineId: server, label: "Server", features: { repositories: true, sessions: false } },
  ],
  repositories: [],
};

export function listed(
  changes: Pick<ListedSession, "session" | "title" | "project"> & Partial<ListedSession>,
): ListedSession {
  return {
    conversation: changes.session,
    latest: null,
    tool: "codex",
    machine: studio,
    events: 600,
    incomplete: false,
    startedAt: "2026-09-01T02:00:00.000Z",
    activeAt: "2026-09-01T03:30:00.000Z",
    folder: "/srv/orchard",
    reply: null,
    subagent: null,
    startedBy: null,
    started: 0,
    startedTools: [],
    prompts: 2,
    worked: 840_000,
    ...changes,
  };
}

const pumpTitle = "Which pump suits the orchard?";

const sessions = [
  listed({
    session: pumpSession,
    title: pumpTitle,
    project: orchard,
    started: 1,
    startedTools: ["codex"],
  }),
  listed({
    session: lidSession,
    title: "Print a lid",
    incomplete: true,
    project: null,
    startedBy: { kind: "app", session: null, title: null },
  }),
  listed({
    session: valveSession,
    title: "Compare the valves",
    project: orchard,
    startedBy: { kind: "app", session: pumpSession, title: pumpTitle },
    started: 1,
    startedTools: ["claude-code"],
  }),
  listed({
    session: stockSession,
    title: "Check the stock",
    tool: "claude-code",
    project: orchard,
    startedBy: { kind: "subagent", session: valveSession, title: "Compare the valves" },
  }),
];

const named = (
  known: ReadonlyArray<ListedSession>,
  isWanted: (session: ListedSession & { readonly title: string }) => boolean,
) => ({
  sessions: known.flatMap((listing) => {
    const { session, title, project, tool } = listing;

    return title !== null && isWanted({ ...listing, title })
      ? [{ session, title, project, tool }]
      : [];
  }),
  items: [],
  problems: [],
});

const pageSize = 50;

export const lidHelper = (index: number) =>
  listed({
    session: SessionId.make(`a1f9f1a2-51a5-4f0e-8f0c-0d2f6f1c1${String(index).padStart(3, "0")}`),
    title: `Lid helper ${index}`,
    project: null,
    startedBy: { kind: "app", session: lidSession, title: "Print a lid" },
  });

const said = (ordinal: number, kind: "user" | "assistant", text: string): ConversationEntry => ({
  ordinal,
  kind,
  at: null,
  model: null,
  text,
  length: text.length,
});

export const longReply = {
  ordinal: 504,
  text: "# Fitting the pump\n\n" + "- Tighten the clamp.\n".repeat(600),
};

export const wrappedPrompt = {
  ordinal: 510,
  text:
    "<t3_code_instructions>\n" +
    "Oil the hinge before you delegate.\n".repeat(231) +
    "</t3_code_instructions>\n\n<user_request>\n" +
    '[T3 Code: the agent in T3 thread "greenhouse" sent this message, not the user.]\n\n' +
    "Drain the pond\n</user_request>\n\n" +
    "<runtime_info>\nYou run in the greenhouse.\n</runtime_info>",
};

export const longCall = {
  ordinal: 511,
  text: JSON.stringify({ content: "Water the orchard.\n".repeat(13_000), mode: "0644" }),
};

const longResult = {
  ordinal: 502,
  text: "Sent. Order 81 from event 502\n".padEnd(48_000, "-") + "Spare valves are out of stock.",
};

const conversation: ReadonlyArray<ConversationEntry> = [
  said(0, "user", "Which pump suits the orchard?"),
  { ordinal: 1, kind: "call", name: "Read", summary: "pumps.csv", result: 2, failure: null },
  said(3, "assistant", "The **diaphragm** pump."),
  said(4, "assistant", "It lifts 40 m."),
  said(500, "user", "Order the spare valves"),
  {
    ordinal: 501,
    kind: "call",
    name: "Bash",
    summary: "order valves",
    result: 502,
    failure: { outcome: "failed", exitCode: 2 },
  },
  said(503, "assistant", "Ordered."),
];

const sentAt = "2026-09-01T03:00:00.000Z";

function outline(session: ListedSession): SessionOutline {
  const { prompts: _, match: __, conversation: ___, ...header } = session;

  return {
    session: {
      ...header,
      repository: null,
      threadLink: null,
      matchedProject: session.project,
      requiredProjects: session.project === null ? [] : [session.project],
      nativeSession: NativeSessionId.make("0b1d5f0e-4f5c-4f0e-9a56-3f3b7c1d2e01"),
    },
    moves: [],
    tokens: { known: 1200, complete: true },
    cost: null,
    prompts: [
      ...(session.session === pumpSession
        ? [{ ordinal: 0, at: sentAt, fromAgent: false, text: "Which pump suits the orchard?" }]
        : []),
      { ordinal: 500, at: sentAt, fromAgent: false, text: "Order the spare valves" },
    ],
    started: [],
    startingPrompt: null,
    saves: [],
    subagents: 0,
    otherCopies: 0,
    earlierCopies: [],
    eventsWithSubagents: session.events,
    activityVersion: "4 a",
    counted: true,
  };
}

const sentBySession = ({ session, title, tool }: ListedSession): PromptSender => ({
  kind: "agent",
  app: "T3 Code",
  session: { session, title, tool },
});

const span = (start: number, end: number) => ({ start: start * 1000, end: end * 1000 });

const replied = (
  ordinal: number,
  [start, end]: readonly [number, number],
  excerpt: string | null,
): ReplyStep => ({
  kind: "reply",
  ordinal,
  ...span(start, end),
  texts: excerpt === null ? [] : [ordinal],
  excerpt,
  model: "claude-opus-5-6",
  tokens: { input: 1000, cached: 800, output: 50 },
  cost: { known: 0.25, complete: true },
});

export const ran = (
  ordinal: number,
  [start, end]: readonly [number, number],
  summary: string,
): ToolStep => ({
  kind: "tool",
  ordinal,
  ...span(start, end),
  result: ordinal + 1,
  name: "Bash",
  summary,
  failure: null,
});

export const orderedValves: PromptSteps = {
  startedAt: "2026-09-01T03:00:00.000Z",
  runs: [
    {
      session: pumpSession,
      ordinal: 500,
      parent: null,
      title: "Which pump suits the orchard?",
      ...span(0, 100),
      cost: { known: 1.5, complete: true },
      steps: [
        replied(501, [0, 10], null),
        { ...ran(501, [10, 30], "order valves"), failure: { outcome: "failed", exitCode: 2 } },
        replied(503, [80, 100], "Ordered."),
      ],
    },
    {
      session: lidSession,
      ordinal: 1,
      parent: 0,
      title: "Compare the suppliers",
      ...span(30, 80),
      cost: { known: 1, complete: true },
      steps: [replied(3, [30, 40], "Comparing."), ran(4, [40, 80], "open catalogue")],
    },
  ],
};

const unexpected = () => Effect.die("Unexpected request");

export const noLibrary = {
  LibraryItems: unexpected,
  LibraryCounts: unexpected,
  LibraryItem: unexpected,
  LibraryNeighbours: unexpected,
  LibraryStatus: unexpected,
  LibrarySpace: unexpected,
  ReadLibraryFile: unexpected,
  SavePageStorage: unexpected,
  DownloadFromLibrary: unexpected,
  ShowFromLibrary: unexpected,
  StartLibrarySave: unexpected,
  CancelLibrarySave: unexpected,
  EditLibraryItem: unexpected,
  RenameLibraryFolder: unexpected,
  ArchiveLibraryItem: unexpected,
  UnarchiveLibraryItem: unexpected,
  SaveLibraryPreview: unexpected,
  LibraryTrash: unexpected,
  TrashFromLibrary: unexpected,
  RestoreToLibrary: unexpected,
  EraseFromLibrary: unexpected,
  MissingLibraryFiles: unexpected,
};

const isMatched = ({ session }: ListedSession) =>
  session === pumpSession || session === valveSession;

export const makeTestHub = Effect.fnUntraced(function* (
  library: Layer.Layer<Rpc.ToHandler<RpcGroup.Rpcs<typeof LibraryRpcs>>>,
  transfer?: (request: FileRequest) => FileResult,
) {
  const records: ProjectRecord[] = [];
  const problems: ProjectProblem[] = [];
  const grants: ClientGrant[] = [];
  const requests: Array<{ readonly tag: string; readonly payload: unknown }> = [];
  const purged = yield* Ref.make<ReadonlyArray<typeof SessionId.Type>>([]);
  const signedOut = yield* Ref.make(false);
  const projectsRefused = yield* Ref.make(false);
  const interrupted = yield* Ref.make<(tag: string, payload: unknown) => boolean>(() => false);
  const older = yield* Ref.make(false);
  const lidTitled = yield* Ref.make(true);
  const pausesSearches = yield* Ref.make(false);
  const added = yield* Ref.make(0);
  const moves = yield* Ref.make<EventMoves>([]);
  const addedBySubagent = yield* Ref.make(0);
  const recordsFailure = yield* Ref.make(false);
  const helpers = yield* Ref.make(0);
  const lastDirectHelper = yield* Ref.make(999);
  const usage = yield* Ref.make(usageCosting({}));
  const steps = yield* Ref.make(orderedValves);
  const counted = yield* Ref.make(true);
  const matches = yield* Ref.make<typeof SessionMatches.Type>([{ ordinal: 502, offset: 6 }]);
  const copied = yield* Ref.make(false);
  const agentMessages = yield* Ref.make<ReadonlyArray<number>>([]);
  const pumpSaves = yield* Ref.make<SessionOutline["saves"]>([]);
  const sender = yield* Ref.make<typeof SessionId.Type | null>(null);
  const continued = yield* Ref.make<ReadonlyMap<string, string>>(new Map());
  const held = new Map<string, Deferred.Deferred<void>>();

  const answer =
    <Payload, A, E>(tag: string, run: (payload: Payload) => Effect.Effect<A, E>) =>
    (payload: Payload) =>
      Effect.gen(function* () {
        requests.push({ tag, payload });
        const gate = held.get(tag);

        if (gate !== undefined) {
          yield* Deferred.await(gate);
        }

        return (yield* Ref.get(interrupted))(tag, payload)
          ? yield* new StorageUnavailable()
          : yield* run(payload);
      });

  const hold = Effect.fnUntraced(function* (tag: string) {
    const gate = yield* Deferred.make<void>();
    held.set(tag, gate);

    const release = Effect.suspend(() => {
      held.delete(tag);

      return Deferred.succeed(gate, undefined);
    });

    return { release };
  });

  const open = Effect.fnUntraced(function* (id: typeof SessionId.Type) {
    const gone = yield* Ref.get(purged);

    const recordings = (yield* Ref.get(copied))
      ? sessions.flatMap((item) =>
          item.session === pumpSession
            ? [
                { ...item, latest: pumpCopy },
                { ...item, session: pumpCopy },
              ]
            : [item],
        )
      : sessions;

    const found = recordings.find(({ session }) => session === id && !gone.includes(id));

    return found ?? (yield* new Denied());
  });

  const visible = Effect.gen(function* () {
    const gone = yield* Ref.get(purged);
    const count = yield* Ref.get(helpers);
    const lastDirect = yield* Ref.get(lastDirectHelper);
    const front = (yield* Ref.get(copied)) ? pumpCopy : pumpSession;

    const latest = yield* Ref.get(continued);

    return [
      ...sessions.map((item) =>
        item.session === lidSession
          ? { ...item, started: count }
          : item.session === pumpSession
            ? { ...item, session: front }
            : item,
      ),
      ...Array.from({ length: count }, (_, index) => {
        const helper = lidHelper(index + 1);
        const { session, title } = lidHelper(lastDirect);

        return index < lastDirect
          ? helper
          : { ...helper, startedBy: { kind: "app" as const, session, title } };
      }),
    ].flatMap((item) =>
      gone.includes(item.session)
        ? []
        : [{ ...item, activeAt: latest.get(item.session) ?? item.activeAt }],
    );
  });

  const allowed = Effect.gen(function* () {
    return (yield* Ref.get(signedOut)) ? yield* new Denied() : yield* visible;
  });

  const handlers = ProjectRpcs.merge(HistoryRpcs, NameRpcs, ActionRpcs).toLayer(
    ProjectRpcs.merge(HistoryRpcs, NameRpcs, ActionRpcs).of({
      CheckDockerUpdates: () => Effect.fail(new Denied()),
      ReadDockerLogs: () => Effect.fail(new Denied()),
      ReadActionsUsage: () => Effect.fail(new Denied()),
      TransferFiles: answer("TransferFiles", ({ request }: { request: FileRequest }) =>
        transfer ? Effect.succeed(transfer(request)) : Effect.fail(new Denied()),
      ),
      ReadContainers: () => Effect.fail(new Denied()),
      ControlDocker: () => Effect.fail(new Denied()),
      RequestServiceUpdate: () => Effect.fail(new Denied()),
      RequestDockerCleanup: () => Effect.fail(new Denied()),
      Actions: () => Effect.fail(new Denied()),
      Act: () => Effect.fail(new Denied()),
      ReadProjects: answer("ReadProjects", () => Effect.succeed(snapshot)),
      ReadRecords: () => Effect.succeed([...records]),
      Record: answer(
        "Record",
        Effect.fnUntraced(function* (input: DashboardRecordInput) {
          const { projectId, commandId, kind, title, explanation, replaces, message } = input;
          const recordId = crypto.randomUUID();
          const index = records.findIndex((record) => record.recordId === replaces);
          const found = records[index];

          if (replaces !== undefined && found?.replacedBy !== null) {
            return yield* new Conflict();
          }

          if (found !== undefined) {
            records[index] = { ...found, replacedBy: recordId };
          }

          records.unshift({
            projectId,
            recordId,
            kind,
            title,
            explanation: explanation ?? null,
            recordedAt: "2026-09-02T00:00:00.000Z",
            recordedBy: null,
            confirmedAt: kind === "result" ? "2026-09-02T00:00:00.000Z" : null,
            replacedBy: null,
            library: input.library ? { ...input.library, title: "Lid" } : null,
            source: message
              ? {
                  session: message.session,
                  from: message.ordinal,
                  title: "Pump",
                  tool: "claude-code",
                  machine: studio,
                }
              : null,
          });

          return { projectId, commandId, recordId, status: "Recorded" as const };
        }),
      ),
      RankedProblems: () => Effect.succeed({ problems: [], more: 0 }),
      ReadProblems: () => Effect.succeed([...problems]),
      OpenProblems: () =>
        Effect.succeed([
          {
            projectId: orchard,
            problems: problems.filter(({ status }) => status === "open").length,
          },
        ]),
      PostProblemUpdate: answer(
        "PostProblemUpdate",
        ({ projectId, commandId }: PostProblemUpdate) =>
          Effect.succeed({
            projectId,
            commandId,
            recordId: crypto.randomUUID(),
            status: "Recorded" as const,
          }),
      ),
      EditProblemUpdate: answer("EditProblemUpdate", Effect.succeed),
      DeleteProblemUpdate: answer("DeleteProblemUpdate", Effect.succeed),
      ReportProblem: answer(
        "ReportProblem",
        Effect.fnUntraced(function* (report: ProblemReport) {
          const {
            projectId,
            commandId,
            problem,
            title = "",
            description = null,
            workaround = null,
          } = report;

          const recordId = crypto.randomUUID();
          const index = problems.findIndex(({ problemId }) => problemId === problem);
          const found = problems[index];

          if (problem !== undefined && found === undefined) {
            return yield* new Conflict();
          }

          if (found === undefined) {
            problems.push({
              problemId: recordId,
              title,
              description,
              workaround,
              cost: null,
              status: "open",
              cameBack: false,
              reports: 1,
              reportedAt: "2026-09-02T00:00:00.000Z",
              reportedBy: null,
              source: null,
              closing: null,
            });
          } else {
            problems[index] = { ...found, title, description, workaround };
          }

          return { projectId, commandId, recordId, status: "Recorded" as const };
        }),
      ),
      MergeProblems: answer("MergeProblems", Effect.succeed),
      SeparateProblem: answer("SeparateProblem", Effect.succeed),
      CloseProblem: answer(
        "CloseProblem",
        Effect.fnUntraced(function* ({ projectId, commandId, problem, as }: ProblemClosing) {
          const recordId = crypto.randomUUID();
          const index = problems.findIndex(({ problemId }) => problemId === problem);
          const found = problems[index];

          if (found === undefined) {
            return yield* new Conflict();
          }

          problems[index] = {
            ...found,
            status: as,
            closing: {
              recordId,
              note: null,
              closedAt: "2026-09-02T00:00:00.000Z",
              closedBy: null,
            },
          };

          return { projectId, commandId, recordId, status: "Recorded" as const };
        }),
      ),
      ConfirmRecord: answer("ConfirmRecord", Effect.succeed),
      DeleteRecord: answer("DeleteRecord", (target: typeof RecordTarget.Type) =>
        Effect.sync(() => {
          const index = problems.findIndex(({ closing }) => closing?.recordId === target.recordId);
          const found = problems[index];

          if (found !== undefined) {
            problems[index] = { ...found, status: "open", closing: null };
          }

          const deleted = problems.findIndex(({ problemId }) => problemId === target.recordId);

          if (deleted !== -1) {
            problems.splice(deleted, 1);
          }

          return target;
        }),
      ),
      Guide: unexpected,
      ReadMachines: unexpected,
      ReadPullRequests: unexpected,
      ReadRepositories: unexpected,
      WatchProjects: () =>
        Stream.fromEffect(
          answer("WatchProjects", () =>
            Effect.flatMap(Ref.get(projectsRefused), (refused) =>
              refused ? Effect.fail(new Denied()) : Effect.succeed(snapshot),
            ),
          )({}),
        ).pipe(Stream.concat(Stream.never)),
      Create: unexpected,
      Rename: unexpected,
      Delete: unexpected,
      Link: unexpected,
      Correct: unexpected,
      Unlink: unexpected,
      AddReference: unexpected,
      EditReference: unexpected,
      RemoveReference: unexpected,
      OrderServices: unexpected,
      SaveGroup: unexpected,
      SaveGroups: unexpected,
      ArrangeGroups: unexpected,
      DeleteGroup: unexpected,
      SetAppearance: unexpected,
      ListGrants: answer("ListGrants", () => Effect.map(allowed, () => [...grants])),
      ReviewSignIn: unexpected,
      ApproveSignIn: unexpected,
      IssueGrant: answer("IssueGrant", unexpected),
      Update: unexpected,
      Revoke: ({ id }) =>
        Effect.sync(() => {
          grants.splice(0, grants.length, ...grants.filter((grant) => grant.id !== id));

          return { id };
        }),
      Activity: unexpected,
      FailedCalls: unexpected,
      InsightOverview: unexpected,
      Insights: unexpected,
      SkillInsights: unexpected,
      StoredInsights: unexpected,
      Usage: answer("Usage", () =>
        Effect.flatMap(Ref.get(signedOut), (denied) =>
          denied ? Effect.fail(new Denied()) : Ref.get(usage),
        ),
      ),
      PlanLimits: unexpected,
      Limits: unexpected,
      RefreshLimits: unexpected,
      Session: unexpected,
      EditedFiles: answer("EditedFiles", ({ session }) =>
        Effect.succeed({
          files: [
            {
              path: valvePath,
              inside: "src/valve.ts",
              added: 12,
              removed: 3,
              last: { session, numbering: 0, at: sentAt, ordinal: 502 },
            },
          ],
          more: 0,
        }),
      ),
      RepositoriesWithoutProject: () =>
        Effect.succeed([
          {
            repository: "remote:example.test/pump",
            sessions: 1,
            activeAt: "2026-09-02T00:00:00.000Z",
          },
          {
            repository: "remote:example.test/pond",
            sessions: 12,
            activeAt: "2026-09-01T00:00:00.000Z",
          },
        ]),
      CollectionCounts: () => Effect.succeed([]),
      PurgeCount: Effect.fnUntraced(function* () {
        if ((yield* Ref.get(interrupted))("PurgeCount", {})) {
          return yield* new StorageUnavailable();
        }

        if (yield* Ref.get(signedOut)) {
          return yield* new Denied();
        }

        return (yield* Ref.get(purged)).length;
      }),
      LastSuccessfulCommand: answer("LastSuccessfulCommand", ({ text }) =>
        Effect.succeed(
          text === "spare valves"
            ? {
                session: pumpSession,
                title: pumpTitle,
                prompt: 500,
                ordinal: 501,
                summary: "pnpm test valves",
              }
            : null,
        ),
      ),
      Sessions: answer("Sessions", ({ text, startedBy, before, order, edited }) =>
        Effect.gen(function* () {
          const items = (yield* allowed).toSorted((one, other) =>
            order === "active" ? (other.activeAt ?? "").localeCompare(one.activeAt ?? "") : 0,
          );

          const more = yield* Ref.get(older);
          const showsLidTitle = yield* Ref.get(lidTitled);

          if (text !== undefined && before === undefined && (yield* Ref.get(pausesSearches))) {
            const searchedTo = "2026-06-04T02:00:00.000Z";

            return { sessions: [], before: `${searchedTo}/${pumpSession}`, searchedTo };
          }

          if (text === "orchard pump") {
            return {
              words: true,
              sessions: items
                .filter((item) => item.session === pumpSession)
                .map((item) => ({ ...item, machine: server })),
              before: null,
            };
          }

          if (text !== undefined) {
            const match = { ordinal: 502, kind: "result", offset: 6, snippet: "Sent. Order 81" };

            return {
              ...(text === "order sent." && { words: true }),
              sessions: items.filter(isMatched).map((item) => ({ ...item, match })),
              before: null,
            };
          }

          if (edited !== undefined) {
            const edit = { path: valvePath, at: sentAt, ordinal: 502 };

            return {
              sessions: items.filter(isMatched).map((item) => ({ ...item, edit })),
              before: null,
            };
          }

          const beneath = items.filter(
            (item) => startedBy === undefined || (item.startedBy?.session ?? null) === startedBy,
          );

          const from = before === undefined ? 0 : pageSize;

          const page = beneath.slice(from, from + pageSize);
          const last = page.at(-1);
          const at = order === "active" ? last?.activeAt : last?.startedAt;

          return {
            sessions: page.map((item) =>
              item.session === lidSession && !showsLidTitle ? { ...item, title: null } : item,
            ),
            before:
              more || beneath.length > from + pageSize ? `${at ?? ""}/${last?.session}` : null,
          };
        }),
      ),
      RecentSessions: answer("RecentSessions", ({ project }) =>
        Effect.map(allowed, (items) =>
          items.filter((item) => item.project === project && item.startedBy?.kind !== "subagent"),
        ),
      ),
      SessionCounts: answer("SessionCounts", ({ text }) =>
        Effect.map(visible, (items) =>
          (text === undefined ? items : items.filter(isMatched)).map(
            ({ project, machine, tool, startedAt, activeAt }) => ({
              project,
              machine,
              tool,
              sessions: 1,
              startedAt,
              activeAt,
            }),
          ),
        ),
      ),
      Outline: answer("Outline", ({ session }) =>
        Effect.gen(function* () {
          const found = yield* open(session);
          const events = found.events + (yield* Ref.get(added));
          const moved = yield* Ref.get(moves);
          const started = session === lidSession ? yield* Ref.get(helpers) : found.started;
          const recorded = outline({ ...found, events, started, numbering: moved.length });

          const fromAgents = (yield* Ref.get(agentMessages)).map((ordinal) => ({
            ordinal,
            at: sentAt,
            fromAgent: true,
            text: `Agent message ${ordinal}`,
          }));

          const from = yield* Ref.get(sender);
          const sentBy = (yield* visible).find(({ session: id }) => id === from);

          return {
            ...recorded,
            prompts: [...recorded.prompts, ...fromAgents]
              .map((prompt) =>
                prompt.ordinal === 500 && sentBy
                  ? { ...prompt, fromAgent: true, sender: sentBySession(sentBy) }
                  : prompt,
              )
              .toSorted((one, other) => one.ordinal - other.ordinal),
            moves: moved,
            saves: session === pumpSession ? yield* Ref.get(pumpSaves) : [],
            started: (yield* visible)
              .filter(({ startedBy }) => startedBy?.session === session)
              .map(({ session: id, title, tool, started: count }) => ({
                session: id,
                title,
                tool,
                started: count,
                prompt: 500,
              })),
            startingPrompt: found.startedBy?.session ? { ordinal: 500 } : null,
            otherCopies: (yield* Ref.get(copied)) && found.conversation === pumpSession ? 1 : 0,
            earlierCopies:
              session === pumpCopy
                ? [
                    {
                      session: pumpSession,
                      activeAt: "2026-06-03T10:00:00.000Z",
                      prompts: 21,
                      onlyHere: [{ ordinal: 500, text: "Fit the spare valve" }],
                    },
                  ]
                : [],
            cost: { known: 13.74, complete: false },
            counted: yield* Ref.get(counted),
            eventsWithSubagents: events + (yield* Ref.get(addedBySubagent)),
            activityVersion: (yield* Ref.get(recordsFailure)) ? "4 b" : "4 a",
          };
        }),
      ),
      Conversation: answer("Conversation", ({ session, from }) =>
        Effect.gen(function* () {
          yield* open(session);
          const isRecorded = yield* Ref.get(recordsFailure);

          const later = Array.from({ length: yield* Ref.get(added) }, (_, index) =>
            said(600 + index, "assistant", `Later reply ${index + 1}.`),
          );

          const described = conversation.map((entry) =>
            entry.kind === "call" && isRecorded
              ? {
                  ...entry,
                  failure: { outcome: "failed" as const, exitCode: 2, recorded: true as const },
                }
              : entry,
          );

          const rest = [...described, ...later].filter(({ ordinal }) => ordinal >= from);

          return { entries: rest.slice(0, 3), next: rest[3]?.ordinal ?? null };
        }),
      ),
      Event: answer("Event", ({ session, ordinal, offset, size = windowSize }) =>
        Effect.map(open(session), () => {
          const long = [longReply, longResult, longCall, wrappedPrompt].find(
            (event) => event.ordinal === ordinal,
          );

          const text = long?.text ?? `Sent. Order 81 from event ${ordinal}`;

          return {
            kind: long === longReply ? "assistant" : "result",
            body: text.slice(offset, offset + size),
            length: text.length,
          };
        }),
      ),
      PromptTotals: answer("PromptTotals", ({ session }) =>
        Effect.as(open(session), [
          {
            ordinal: 0,
            startedAt: "2026-09-01T02:00:00.000Z",
            duration: 42_000,
            ownDuration: 42_000,
            cost: { known: 0.5, complete: true },
          },
          {
            ordinal: 500,
            startedAt: orderedValves.startedAt,
            duration: 100_000,
            ownDuration: 100_000,
            cost: { known: 1.5, complete: true },
          },
        ]),
      ),
      StartedTotals: answer("StartedTotals", ({ session }) =>
        Effect.zipWith(open(session), visible, (_session, items) => {
          const startedByAny = (
            starters: ReadonlyArray<typeof SessionId.Type>,
          ): ReadonlyArray<(typeof items)[number]> => {
            const found = items.filter(
              ({ startedBy }) =>
                startedBy?.session !== undefined &&
                startedBy.session !== null &&
                starters.includes(startedBy.session),
            );

            return found.length === 0
              ? []
              : [...found, ...startedByAny(found.map((item) => item.session))];
          };

          return startedByAny([session]).map(
            ({ session: id, startedBy, title, tool, machine, startedAt, activeAt }) => ({
              session: id,
              kind: startedBy?.kind ?? "app",
              startedBy: startedBy?.session === session ? null : (startedBy?.session ?? null),
              working:
                startedAt === null || activeAt === null
                  ? null
                  : [{ from: startedAt, to: activeAt }],
              title,
              tool,
              machine,
              startedAt,
              activeAt,
              cost: null,
            }),
          );
        }),
      ),
      PromptSteps: answer("PromptSteps", ({ session }) =>
        Effect.andThen(open(session), Ref.get(steps)),
      ),
      Timeline: unexpected,
      ReadAlerts: unexpected,
      ReadPastAlerts: unexpected,
      Search: unexpected,
      FindNames: answer("FindNames", ({ text }) =>
        Effect.map(visible, (known) =>
          named(known, ({ title }) => title.toLowerCase().includes(text.toLowerCase())),
        ),
      ),
      ReadNames: answer("ReadNames", (asked) =>
        Effect.map(visible, (known) =>
          named(known, ({ session }) => asked.sessions.includes(session)),
        ),
      ),
      SessionMatches: answer("SessionMatches", ({ session }) =>
        Effect.andThen(open(session), Ref.get(matches)),
      ),
      Move: answer("Move", ({ session, project }) => Effect.succeed({ session, project })),
      Purge: answer(
        "Purge",
        Effect.fnUntraced(function* ({ session, otherCopies }: HistoryChange["Purge"]) {
          const recordings =
            (yield* Ref.get(copied)) && [pumpSession, pumpCopy].includes(session)
              ? [pumpSession, pumpCopy]
              : [session];

          if (otherCopies !== recordings.length - 1) {
            return yield* new Conflict();
          }

          yield* Ref.update(purged, (gone) => [...gone, ...recordings]);

          return { owner, session };
        }),
      ),
    }),
  );

  const authentication = Layer.succeed(ClientAuthentication, (effect) =>
    Effect.provideService(effect, CurrentCaller, {
      _tag: "Owner",
      role: "admin",
      owner,
      projects: Effect.succeed("all" as const),
      history: Effect.succeed("all" as const),
      write: Effect.void,
    }),
  );

  const client = yield* RpcTest.makeClient(ClientRpcs, { flatten: true }).pipe(
    Effect.provide([handlers, library, authentication]),
  );

  const projectHub = yield* testProjectHub(() => client("WatchProjects", {}));

  const request: OwnerConnection["request"] = (call) =>
    call(client).pipe(Effect.catchTag("RpcClientError", Effect.die));

  const ownerLayer = Layer.mergeAll(
    Reactivity.layer,
    MachineIcons.toLayer(() => Stream.concat(Stream.make(pictured), Stream.never)),
    Layer.effect(
      OwnerClient,
      makeOwnerClient(() =>
        Effect.succeed({
          request,
          save: () => Effect.die("Unexpected project change"),
          arrange: () => Effect.die("Unexpected directory change"),
        }),
      ),
    ),
  );

  return {
    requests,
    records,
    problems,
    grants,
    request,
    usage,
    matches,
    steps,
    counted,
    lidTitled,
    hold,
    copyPump: Ref.set(copied, true),
    refuse: Ref.set(signedOut, true),
    refuseProjects: Ref.set(projectsRefused, true),
    interrupt: Ref.set(interrupted, () => true),
    interruptOnly: (only: string) => Ref.set(interrupted, (tag) => tag === only),
    interruptConversationFrom: (from: number) =>
      Ref.set(
        interrupted,
        (tag, payload) =>
          tag === "Conversation" && Predicate.isObject(payload) && payload.from === from,
      ),
    interruptEventFrom: (offset: number) =>
      Ref.set(
        interrupted,
        (tag, payload) =>
          tag === "Event" && Predicate.isObject(payload) && payload.offset === offset,
      ),
    recover: Effect.all([
      Ref.set(interrupted, () => false),
      Ref.set(signedOut, false),
      Ref.set(projectsRefused, false),
    ]),
    keepOlder: Ref.set(older, true),
    pauseSearches: Ref.set(pausesSearches, true),
    addLidHelpers: (count: number) => Ref.set(helpers, count),
    nestLidHelpersAfter: (last: number) => Ref.set(lastDirectHelper, last),
    continueAt: (session: typeof SessionId.Type, at: string) =>
      Ref.update(continued, (latest) => new Map(latest).set(session, at)),
    renumber: Ref.set(moves, [[{ from: 100, by: 10 }]]),
    saveFromPump: (...saves: SessionOutline["saves"]) => Ref.set(pumpSaves, saves),
    addAgentMessages: (...ordinals: ReadonlyArray<number>) => Ref.set(agentMessages, ordinals),
    sendFrom: (session: typeof SessionId.Type) => Ref.set(sender, session),
    addEvent: Ref.update(added, (count) => count + 1),
    recordFailure: Ref.set(recordsFailure, true),
    addSubagentEvent: Ref.update(addedBySubagent, (count) => count + 1),
    purge: (session: typeof SessionId.Type) => Ref.update(purged, (gone) => [...gone, session]),
    ownerLayer,
    layer: Layer.merge(projectHub.layer, ownerLayer),
  };
});

export const sessionHubWithLibrary = (
  items: ReadonlyArray<LibraryListing>,
  counts: typeof LibraryCounts.Type = [],
) =>
  makeTestHub(
    LibraryRpcs.toLayer({
      ...noLibrary,
      LibraryItems: () => Effect.succeed({ items, next: null }),
      LibraryCounts: () => Effect.succeed(counts),
      LibraryStatus: () => Effect.succeed({ unavailable: null, maximumFileBytes: 2_000_000_000 }),
    }),
  );

export const testSessionHub = sessionHubWithLibrary([]);
