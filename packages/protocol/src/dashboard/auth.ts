import { Schema } from "effect";

import { Preferences } from "../domain/preferences.ts";
import { SavedRepositoryLayout } from "../domain/repositoryLayout.ts";
import { DisplayName, Email, Password, PasswordAttempt, User } from "../domain/user.ts";

export const TailscaleIdentity = Schema.Struct({
  login: Schema.String,
  name: Schema.String,
});
export type TailscaleIdentity = typeof TailscaleIdentity.Type;

export const SignInMethods = Schema.Struct({
  passwords: Schema.Boolean,
  provider: Schema.NullOr(
    Schema.Struct({ name: Schema.String, icon: Schema.NullOr(Schema.String) }),
  ),
  tailscale: Schema.NullOr(Schema.Struct({ identity: Schema.NullOr(TailscaleIdentity) })),
});
export type SignInMethods = typeof SignInMethods.Type;

export const Session = Schema.TaggedUnion({
  Open: { preferences: Preferences, repositoryLayout: SavedRepositoryLayout },
  NotSetUp: {},
  SignedOut: { methods: SignInMethods },
  SignedIn: {
    mobileNotifications: Schema.optionalKey(Schema.Boolean),
    methods: SignInMethods,
    tailscaleLogin: Schema.optionalKey(Schema.String),
    ownsTailscaleLogin: Schema.optionalKey(Schema.Boolean),
    user: User,
    preferences: Preferences,
    repositoryLayout: SavedRepositoryLayout,
  },
});
export type Session = typeof Session.Type;

export function localPath(redirect: string | null | undefined): string {
  const base = "http://dashboard.invalid";

  if (redirect === null || redirect === undefined || !URL.canParse(redirect, base)) {
    return "/";
  }

  const url = new URL(redirect, base);

  return url.origin === base && !url.pathname.startsWith("//")
    ? `${url.pathname}${url.search}${url.hash}`
    : "/";
}

export const SignInFailure = Schema.Literals([
  "ProviderOff",
  "NotSetUp",
  "OtherBrowser",
  "Expired",
  "ProviderUnreachable",
  "ProviderRefused",
  "Incomplete",
  "NoIdentity",
  "NoEmail",
  "NotInRequiredGroup",
  "NotInAdminGroup",
  "WrongAdminAccount",
  "EmailTaken",
  "EmailInUse",
  "ProviderAccountTaken",
  "ReusedProviderSignIn",
  "UndatedProviderSignIn",
  "WrongPassword",
  "TooManyAttempts",
  "OwnerUnconfirmed",
  "TailscaleUnavailable",
  "TailscaleLoginTaken",
  "LinkedToAnotherTailscaleLogin",
  "OtherProviderAccount",
]);
export type SignInFailure = typeof SignInFailure.Type;

export const LoginRequest = Schema.Struct({ email: Email, password: PasswordAttempt });
export type LoginRequest = typeof LoginRequest.Type;

export const LoginFailure = Schema.TaggedUnion({
  InvalidCredentials: {},
  TooManyAttempts: { retryAfterSeconds: Schema.Int },
});
export type LoginFailure = typeof LoginFailure.Type;

export const NewAdmin = Schema.Struct({
  email: Email,
  displayName: DisplayName,
  password: Password,
});
export type NewAdmin = typeof NewAdmin.Type;

export const SetUpRequest = Schema.Struct({
  ...NewAdmin.fields,
  displayName: Schema.optionalKey(DisplayName),
  code: Schema.String,
});
export type SetUpRequest = typeof SetUpRequest.Type;

export const MethodChange = Schema.TaggedUnion({
  EnablePasswords: NewAdmin.fields,
  DisablePasswords: {},
  DisableProvider: {},
  EnableTailscale: {},
  DisableTailscale: {},
});
export type MethodChange = typeof MethodChange.Type;
