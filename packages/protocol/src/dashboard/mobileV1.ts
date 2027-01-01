import { Schema } from "effect";

import { UsageReport } from "../domain/usage.ts";
import { PullRequestActions, PullRequestReviewers } from "./pullRequests.ts";

const text = Schema.NullOr(Schema.String);
const number = Schema.NullOr(Schema.Finite);

const capacity = Schema.Struct({ machines: Schema.Int, total: number });

export const MobileSignInV1 = Schema.Struct({
  accountId: Schema.String,
  expiresAt: Schema.String,
  canOrganizeLibrary: Schema.Boolean,
});

export const MobileFleetV1 = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({ id: Schema.String, name: Schema.String, color: text, icon: text }),
  ),
  stats: Schema.Struct({
    machines: Schema.Int,
    cpuCores: capacity,
    memoryBytes: capacity,
    diskBytes: capacity,
  }),
  machines: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      hostname: Schema.String,
      groupId: text,
      picture: Schema.String,
      icon: Schema.optionalKey(Schema.String),
      iconUrl: Schema.optionalKey(Schema.String),
      runningAgents: number,
      repoProblems: number,
      repositories: Schema.Array(Schema.Struct({ label: Schema.String, reason: Schema.String })),
      online: Schema.Boolean,
      bootedAt: text,
      outdated: Schema.Boolean,
      os: Schema.String,
      processor: text,
      agent: Schema.String,
      memory: number,
      usedMemory: number,
      cpu: number,
      gpu: number,
      temperature: number,
      sampledAt: text,
      disks: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          totalBytes: Schema.Finite,
          freeBytes: Schema.Finite,
        }),
      ),
    }),
  ),
  alerts: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      detail: Schema.String,
      machineId: text,
    }),
  ),
  requests: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      action: Schema.String,
      name: Schema.String,
      machine: text,
      reason: text,
      client: text,
      requestedAt: Schema.String,
    }),
  ),
});

const speed = {
  receivedBytesPerSecond: number,
  sentBytesPerSecond: number,
};

export const MobileLiveV1 = Schema.Struct({
  at: Schema.String,
  changed: Schema.Array(
    Schema.Struct({
      machineId: Schema.String,
      stopped: Schema.Boolean,
      cpu: number,
      usedMemory: number,
      gpu: number,
      temperature: number,
      ...speed,
    }),
  ),
});

export const MobileSandboxesV1 = Schema.Struct({
  count: Schema.NullOr(Schema.Int),
  providers: Schema.Array(
    Schema.Struct({
      provider: Schema.String,
      name: Schema.String,
      readAt: text,
      failure: text,
      sandboxes: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          name: Schema.String,
          state: Schema.String,
          awake: Schema.Boolean,
          awakeSince: text,
          vcpus: number,
          memoryBytes: number,
          diskBytes: number,
          cpu: number,
          memory: number,
          disk: number,
          dollarsPerHour: number,
          dollarsThisMonth: number,
          currency: Schema.String,
        }),
      ),
    }),
  ),
});

export const MobileReadingsV1 = Schema.Struct({
  until: Schema.String,
  readings: Schema.Array(
    Schema.Struct({
      at: Schema.String,
      receivedBytesPerSecond: Schema.optionalKey(number),
      sentBytesPerSecond: Schema.optionalKey(number),
      cpu: number,
      memory: number,
      gpu: number,
      temperature: number,
    }),
  ),
});

const costFields = { cost: number, unpriced: Schema.Finite };

export const MobileUsageV1 = Schema.Struct({
  ...costFields,
  previous: Schema.Struct({ ...costFields, tokens: Schema.Finite }),
  through: Schema.String,
  daily: Schema.Array(
    Schema.Struct({ day: Schema.String, tool: text, tokens: Schema.Finite, ...costFields }),
  ),
  plans: Schema.Array(
    Schema.Struct({
      tool: Schema.String,
      plan: text,
      account: Schema.Int,
      readAt: Schema.String,
      windows: Schema.Array(
        Schema.Struct({ minutes: number, name: text, remaining: number, resetsAt: text }),
      ),
    }),
  ),
  sessions: Schema.Int,
  tokens: Schema.Finite,
  uncounted: Schema.Int,
  agents: Schema.Array(
    Schema.Struct({ tool: text, sessions: Schema.Int, tokens: Schema.Finite, ...costFields }),
  ),
});

const usageTotals = Schema.Struct({
  ...costFields,
  from: Schema.String,
  to: Schema.String,
  tokens: Schema.Finite,
  claudeUsageMayBeIncompleteBefore: UsageReport.fields.claudeUsageMayBeIncompleteBefore,
});

export const MobileUsagePeriodV1 = Schema.Struct({
  ...usageTotals.fields,
  uncounted: UsageReport.fields.uncounted,
  previous: usageTotals,
  groups: Schema.Array(
    Schema.Struct({ ...costFields, id: text, label: text, tokens: Schema.Finite }),
  ),
  series: UsageReport.fields.series,
});

export const MobileLimitsV1 = Schema.Struct({
  plans: Schema.Array(
    Schema.Struct({
      ...MobileUsageV1.fields.plans.value.fields,
      id: Schema.String,
      provider: Schema.String,
      stale: Schema.Boolean,
      windows: Schema.Array(
        Schema.Struct({
          ...MobileUsageV1.fields.plans.value.fields.windows.value.fields,
          startsAt: text,
          pace: Schema.NullOr(
            Schema.Struct({ passed: Schema.Finite, difference: Schema.Int, runsOutAt: text }),
          ),
        }),
      ),
    }),
  ),
});

export const MobileSessionsV1 = Schema.Struct({
  sessions: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: text,
      machine: Schema.String,
      tool: Schema.String,
      activeAt: text,
    }),
  ),
});

export const MobileBlock = Schema.Struct({
  marker: Schema.optionalKey(Schema.String),
  depth: Schema.optionalKey(Schema.Int),
  kind: Schema.Literals(["heading", "paragraph", "quote", "table", "code", "rule"]),
  rows: Schema.optionalKey(Schema.Array(Schema.Array(Schema.String))),
  spans: Schema.Array(
    Schema.Struct({
      text: Schema.String,
      style: Schema.optionalKey(Schema.String),
      href: Schema.optionalKey(Schema.String),
    }),
  ),
});

export const MobileConversationV1 = Schema.Struct({
  steps: Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      name: Schema.String,
      summary: Schema.String,
      failed: Schema.Boolean,
    }),
  ),
  messages: Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      speaker: Schema.String,
      sender: Schema.optionalKey(Schema.String),
      senderTool: Schema.optionalKey(Schema.String),
      blocks: Schema.optionalKey(Schema.Array(MobileBlock)),
      text: Schema.String,
      truncated: Schema.Boolean,
    }),
  ),
  next: Schema.NullOr(Schema.Int),
  previous: Schema.optionalKey(Schema.NullOr(Schema.Int)),
  canJump: Schema.optionalKey(Schema.Boolean),
});

export const MobileProjectsV1 = Schema.Struct({
  groups: MobileFleetV1.fields.groups,
  projects: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      groupId: text,
      icon: text,
      problems: Schema.Int,
      repositories: Schema.Int,
    }),
  ),
});

const problem = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  description: text,
  workaround: text,
  reportedAt: Schema.String,
  descriptionBlocks: Schema.Array(MobileBlock),
  workaroundBlocks: Schema.Array(MobileBlock),
  reports: Schema.Int,
});

export const MobileProblemsV1 = Schema.Struct({
  links: Schema.Array(
    Schema.Struct({ id: Schema.String, label: Schema.String, detail: Schema.String }),
  ),
  problems: Schema.Array(problem),
  more: Schema.Int,
});

export const MobileProblemV1 = Schema.Struct({
  ...problem.fields,
  status: Schema.Literals(["open", "fixed", "dismissed"]),
});

export const MobileProblemPageV1 = Schema.Struct({
  total: Schema.Int,
  rows: Schema.Array(MobileProblemV1),
});

export const MobileProjectOverviewV1 = Schema.Struct({
  links: Schema.Array(
    Schema.Struct({
      ...MobileProblemsV1.fields.links.value.fields,
      url: text,
    }),
  ),
  counts: Schema.Struct({
    repositories: Schema.Int,
    pullRequests: Schema.NullOr(Schema.Int),
    problems: Schema.Int,
    openProblems: Schema.Int,
    workarounds: Schema.Int,
  }),
  pullRequestsPartial: Schema.Boolean,
  openProblem: Schema.NullOr(MobileProblemV1),
});

export const MobileRepositoriesV1 = Schema.Struct({
  total: Schema.Int,
  rows: Schema.Array(
    Schema.Struct({
      repository: Schema.String,
      label: Schema.String,
      purpose: Schema.optionalKey(Schema.String),
      url: text,
      defaultBranch: text,
      copies: Schema.Array(
        Schema.Struct({
          id: Schema.String,
          machineId: Schema.String,
          machine: Schema.String,
          online: Schema.Boolean,
          branch: text,
          path: Schema.String,
          archived: Schema.Boolean,
          unavailable: Schema.Boolean,
          observedAt: Schema.String,
          dirty: Schema.NullOr(Schema.Boolean),
          ahead: number,
          behind: number,
          conflicts: number,
        }),
      ),
    }),
  ),
});

export const MobilePullRequestsV1 = Schema.Struct({
  rows: Schema.Array(
    Schema.Struct({
      label: Schema.String,
      number: Schema.Int,
      title: Schema.String,
      branch: Schema.String,
      author: text,
      checks: text,
      actions: Schema.optionalKey(PullRequestActions),
      repository: Schema.optionalKey(Schema.String),
      defaultBranch: Schema.optionalKey(text),
      openedAt: Schema.optionalKey(text),
      readAt: Schema.optionalKey(Schema.String),
      comments: Schema.optionalKey(number),
      reviewDecision: Schema.optionalKey(text),
      mergeStateStatus: Schema.optionalKey(text),
      reviewers: Schema.optionalKey(Schema.NullOr(PullRequestReviewers)),
      status: Schema.String,
      additions: number,
      deletions: number,
      updatedAt: text,
      copies: Schema.Array(
        Schema.Struct({
          id: Schema.optionalKey(Schema.String),
          machineId: Schema.optionalKey(Schema.String),
          machine: Schema.String,
          state: text,
          session: Schema.NullOr(MobileSessionsV1.fields.sessions.value),
        }),
      ),
      draft: Schema.Boolean,
      stale: Schema.Boolean,
      section: Schema.String,
      url: text,
    }),
  ),
  total: Schema.Int,
  partial: Schema.Boolean,
});
