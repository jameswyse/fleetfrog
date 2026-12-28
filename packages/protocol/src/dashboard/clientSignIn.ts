import { Schema } from "effect";

import { ClientGrant } from "./clientGrants.ts";

export const authorizePath = "/oauth/authorize";

const parameter = Schema.optionalKey(Schema.String);

export const ClientSignIn = Schema.Struct({
  response_type: parameter,
  client_id: parameter,
  redirect_uri: parameter,
  code_challenge: parameter,
  code_challenge_method: parameter,
  state: parameter,
  resource: parameter,
});
export type ClientSignIn = typeof ClientSignIn.Type;

export const SignInDestination = Schema.TaggedUnion({
  Site: { host: Schema.String },
  ThisDevice: { host: Schema.String },
});
export type SignInDestination = typeof SignInDestination.Type;

export const ClientSignInReview = Schema.TaggedUnion({
  Ready: {
    name: Schema.String,
    destination: SignInDestination,
    refusal: Schema.String,
  },
  Invalid: {},
  OtherAddress: { address: Schema.String },
});
export type ClientSignInReview = typeof ClientSignInReview.Type;

export const ClientSignInApproval = Schema.Struct({
  request: ClientSignIn,
  reviewedName: Schema.optionalKey(Schema.String),
  access: ClientGrant.fields.access,
  historyRead: ClientGrant.fields.historyRead,
  settingsWrite: ClientGrant.fields.settingsWrite,
  fleetActions: ClientGrant.fields.fleetActions,
});
export type ClientSignInApproval = typeof ClientSignInApproval.Type;

export const ApprovedSignIn = Schema.Struct({
  redirect: Schema.RedactedFromValue(Schema.String),
});
