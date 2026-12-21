import { Schema } from "effect";

const optional = Schema.optionalKey(Schema.String);
const link = { linkId: Schema.String, purpose: Schema.String };
export const Repository = Schema.Struct({ ...link, key: Schema.String, title: optional });

export const Reference = Schema.Struct({
  ...link,
  label: Schema.String,
  resource: optional,
  environment: optional,
  target: Schema.TaggedUnion({
    Folder: { machineId: Schema.String, path: Schema.String },
    JiraProject: { site: Schema.String, key: Schema.String },
    JiraBoard: { site: Schema.String, boardId: Schema.String },
    SentryProject: { organization: Schema.String, projectId: Schema.String },
    AwsAccount: { accountId: Schema.String, region: optional },
  }),
});

const revision = Schema.Int;

export const SavedProject = Schema.Struct({
  projectId: Schema.String,
  name: Schema.String,
  revision,
  links: Schema.Array(Schema.Struct({ ...Repository.fields, revision })),
  references: Schema.Array(Schema.Struct({ ...Reference.fields, revision })),
  retired: Schema.Array(Schema.String),
  awaitingFirstPath: Schema.Boolean,
});
export type SavedProject = typeof SavedProject.Type;
