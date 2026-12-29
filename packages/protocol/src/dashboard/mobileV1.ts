import { Schema } from "effect";

const text = Schema.NullOr(Schema.String);
const number = Schema.NullOr(Schema.Finite);

export const MobileFleetV1 = Schema.Struct({
  machines: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      hostname: Schema.String,
      online: Schema.Boolean,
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
      title: text,
      machine: text,
      reason: text,
      client: text,
      requestedAt: Schema.String,
    }),
  ),
});

export const MobileUsageV1 = Schema.Struct({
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
  agents: Schema.Array(Schema.Struct({ tool: text, sessions: Schema.Int, tokens: Schema.Finite })),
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

export const MobileConversationV1 = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      ordinal: Schema.Int,
      speaker: Schema.String,
      text: Schema.String,
      truncated: Schema.Boolean,
    }),
  ),
  next: Schema.NullOr(Schema.Int),
});

export const MobileProjectsV1 = Schema.Struct({
  projects: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      name: Schema.String,
      problems: Schema.Int,
      repositories: Schema.Int,
    }),
  ),
});

export const MobileProblemsV1 = Schema.Struct({
  problems: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      description: text,
      workaround: text,
      reports: Schema.Int,
    }),
  ),
  more: Schema.Int,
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
      draft: Schema.Boolean,
      stale: Schema.Boolean,
      section: Schema.String,
      url: text,
    }),
  ),
  total: Schema.Int,
  partial: Schema.Boolean,
});
