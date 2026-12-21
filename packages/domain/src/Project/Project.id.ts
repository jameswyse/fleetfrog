import { Schema } from "effect";

export const Address = { owner: Schema.String, projectId: Schema.String };
export const projectKey = (owner: string, projectId: string) => `${owner}:${projectId}`;
