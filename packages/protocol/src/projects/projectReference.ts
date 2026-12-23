import { Schema } from "effect";

import { Id, Name, Revision, link } from "./projectFields.ts";

export const referencePatterns = {
  numericId: /^[1-9][0-9]{0,29}$/u,
  slug: /^[a-z0-9][a-z0-9_\x2d]{0,99}$/u,
  // oxlint-disable-next-line eslint/no-control-regex -- MCP clients can read the pattern without Unicode mode, so exclude both control ranges explicitly.
  path: /^(?:\/(?!\.{1,2}(?:\/|$))[^\x00-\x1f\x2f\x7f-\x9f]+)+$/u,
  site: /^(?:[a-z0-9](?:[a-z0-9\x2d]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u,
  accountId: /^[0-9]{12}$/u,
};

const numericId = Schema.String.check(
  Schema.isPattern(referencePatterns.numericId, { expected: "a numeric ID" }),
);

const slug = Schema.String.check(
  Schema.isPattern(referencePatterns.slug, {
    expected: "a slug of lowercase letters, numbers, hyphens and underscores",
  }),
);

export const ProjectLocation = Schema.Struct({
  machineId: Id,
  path: Schema.String.check(
    Schema.isMaxLength(4096),
    Schema.isPattern(referencePatterns.path, {
      expected: "an absolute folder path without a trailing slash or any . or .. segments",
    }),
  ),
});
export type ProjectLocation = typeof ProjectLocation.Type;

const jiraSite = Schema.String.check(
  Schema.isMaxLength(253),
  Schema.isPattern(referencePatterns.site, {
    expected: "a lowercase hostname, such as example.atlassian.net",
  }),
);

export const ReferenceTarget = Schema.TaggedUnion({
  Folder: ProjectLocation.fields,
  JiraProject: {
    site: jiraSite,
    key: Schema.String.check(
      Schema.isPattern(/^[A-Z][A-Z0-9_]{0,99}$/u, {
        expected: "an uppercase Jira project key, such as SHOP",
      }),
    ),
  },
  JiraBoard: {
    site: jiraSite,
    boardId: numericId,
  },
  SentryProject: { organization: slug, projectId: numericId },
  AwsAccount: {
    accountId: Schema.String.check(
      Schema.isPattern(referencePatterns.accountId, { expected: "a 12-digit AWS account ID" }),
    ),
    region: Schema.optionalKey(slug),
  },
});
export type ReferenceTarget = typeof ReferenceTarget.Type;

export const reference = {
  linkId: Id,
  target: ReferenceTarget,
  label: Name,
  purpose: link.purpose,
  resource: Schema.optionalKey(Name),
  environment: Schema.optionalKey(Name),
};

export const ProjectReference = Schema.Struct({ ...reference, revision: Revision });
export type ProjectReference = typeof ProjectReference.Type;
