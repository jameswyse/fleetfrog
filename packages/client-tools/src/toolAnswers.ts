import { Schema, Struct } from "effect";

import { Count } from "@fleetfrog/protocol/domain/count";
import {
  LastCommand,
  SessionCounts,
  SearchResults,
  SessionId,
  SessionList,
  SessionPage,
  SessionTimeline,
  ToolCall,
} from "@fleetfrog/protocol/domain/history";
import { LibraryFolderPath, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";
import { Project, ProjectLink, ProjectProblem } from "@fleetfrog/protocol/projects";

import { PromptAnswer } from "./promptSteps.ts";

export const ProjectsAnswer = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({ ...Struct.omit(Project.fields, ["links", "references"]), repos: Count }),
  ),
});

export const locatedProblem = [
  "problemId",
  "source",
  "reportedOrigin",
  "title",
  "description",
  "workaround",
  "reports",
  "updates",
  "updateCount",
  "status",
  "merged",
] as const;

const known = {
  libraryItems: Count,
  libraryFolders: Schema.Array(LibraryFolderPath),
  pinnedItems: Schema.Array(Schema.Struct(Struct.pick(LibraryListing.fields, ["item", "title"]))),
  problems: Schema.Array(Schema.Struct(Struct.pick(ProjectProblem.fields, locatedProblem))),
  moreProblems: Count,
};

const links = Schema.Array(
  Schema.Struct({ ...ProjectLink.fields, worktrees: Schema.optionalKey(Count) }),
);

export const ProjectAnswer = Schema.Struct({
  ...Project.fields,
  links,
  ...known,
  records: Schema.Tuple([]),
});

export const LocateAnswer = Schema.Struct({
  matches: Schema.Array(
    Schema.Struct({
      ...Struct.pick(Project.fields, ["projectId", "name"]),
      links: Schema.optionalKey(links),
      references: Schema.optionalKey(Project.fields.references),
      ...Struct.map(known, Schema.optionalKey),
    }),
  ),
});

const place = {
  projectName: Schema.NullOr(Schema.String),
  machineName: Schema.NullOr(Schema.String),
  link: Schema.String,
};

export const listedSession = [
  "session",
  "latest",
  "title",
  "startedBy",
  "started",
  "tool",
  "project",
  "machine",
  "startedAt",
  "activeAt",
  "folder",
  "events",
  "incomplete",
  "endedShort",
  "match",
  "edit",
] as const;

export const SessionsAnswer = Schema.Struct({
  counts: Schema.optionalKey(
    Schema.NullOr(
      Schema.Array(
        Schema.Struct({
          ...SessionCounts.members[0].value.fields,
          ...Struct.pick(place, ["projectName", "machineName"]),
        }),
      ),
    ),
  ),
  lastCommand: Schema.optionalKey(Schema.Struct({ ...LastCommand.fields, link: Schema.String })),
  sessions: Schema.Array(
    Schema.Struct({
      ...Struct.pick(SessionList.fields.sessions.value.fields, listedSession),
      ...place,
    }),
  ),
  before: SessionList.fields.before,
  searchedTo: SessionList.fields.searchedTo,
});

export const SearchAnswer = Schema.Struct({
  hits: Schema.Array(
    Schema.Struct({
      ...Struct.omit(SearchResults.fields.hits.value.fields, ["numbering"]),
      ...place,
    }),
  ),
  before: SearchResults.fields.before,
  searchedTo: SearchResults.fields.searchedTo,
});

const { at, model, turn, call, name, body } = ToolCall.fields;

const SessionEvent = Schema.Struct({
  kind: Schema.Literals([
    "session",
    "context",
    "user",
    "assistant",
    "developer",
    "system",
    "call",
    "result",
    "compaction",
    "gap",
    "notice",
    "usage",
  ]),
  at,
  model,
  turn,
  body: Schema.optionalKey(body),
  call: Schema.optionalKey(call),
  name: Schema.optionalKey(name),
});

export const SessionAnswer = Schema.Struct({
  ...SessionPage.fields,
  session: SessionPage.fields.session.mapFields(Struct.omit(["startedTools"])),
  events: Schema.Array(
    Schema.Struct({
      ...SessionPage.fields.events.value.fields,
      event: SessionEvent,
      next: Schema.optionalKey(Count),
    }),
  ),
  link: Schema.String,
});

const { duration, ...prompt } = SessionTimeline.fields.prompts.value.fields;

export const TimelineAnswer = Schema.Struct({
  total: Schema.optionalKey(SessionTimeline.fields.total),
  prompts: Schema.optionalKey(
    Schema.Array(Schema.Struct({ ...prompt, durationMs: duration, link: Schema.String })),
  ),
  after: Schema.optionalKey(SessionTimeline.fields.after),
  latest: Schema.optionalKey(Schema.NullOr(SessionId)),
  prompt: Schema.optionalKey(PromptAnswer),
});
