import { Schema, SchemaTransformation, Struct } from "effect";

import { Count } from "./count.ts";

import type { Tier } from "./action.ts";

export const UserId = Schema.String.pipe(Schema.check(Schema.isUUID()), Schema.brand("UserId"));
export type UserId = typeof UserId.Type;

export const Role = Schema.Literals(["admin", "user"]);
export type Role = typeof Role.Type;

export function mayRun(role: Role, tier: Tier): boolean {
  return role === "admin" || tier === "git";
}

export const Email = Schema.Trim.pipe(
  Schema.decodeTo(
    Schema.String.check(
      Schema.isLowercased(),
      Schema.isMaxLength(254),
      Schema.makeFilter(
        (email) => /^[^\s@\p{C}]+@[^\s@\p{C}]+$/u.test(email) || "must be an email address",
      ),
    ),
    SchemaTransformation.toLowerCase(),
  ),
  Schema.brand("Email"),
);
export type Email = typeof Email.Type;

export const DisplayName = Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(80));

export const minimumPasswordLength = 8;

export const maximumPasswordLength = 256;

export const Password = Schema.String.check(
  Schema.isMinLength(minimumPasswordLength),
  Schema.isMaxLength(maximumPasswordLength),
);

export const PasswordAttempt = Schema.String.check(Schema.isMaxLength(maximumPasswordLength));

export const Avatar = Schema.TaggedUnion({
  Uploaded: { id: Schema.String },
  Provider: { url: Schema.String },
  Gravatar: { hash: Schema.String },
  None: {},
});
export type Avatar = typeof Avatar.Type;

export const StorageAllowance = Schema.NullOr(Count);

export const User = Schema.Struct({
  id: UserId,
  email: Schema.String,
  displayName: Schema.String,
  role: Role,
  storageAllowanceBytes: Schema.optionalKey(StorageAllowance),
  avatar: Avatar,
  displayNameFromProvider: Schema.Boolean,
  hasPassword: Schema.Boolean,
  linkedToProvider: Schema.Boolean,
  linkedToTailscale: Schema.Boolean,
  createdAt: Schema.DateTimeUtc,
  lastSignedInAt: Schema.NullOr(Schema.DateTimeUtc),
});
export type User = typeof User.Type;

export function isHttpUrl(url: string): boolean {
  return URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol);
}

const HttpUrl = Schema.Trim.check(
  Schema.makeFilter((url) => isHttpUrl(url) || "must be an http:// or https:// URL"),
);

const Group = Schema.NullOr(Schema.Trim.check(Schema.isMinLength(1)));

export const OidcSettings = Schema.Struct({
  providerName: DisplayName,
  issuerUrl: HttpUrl,
  clientId: Schema.Trim.check(Schema.isMinLength(1)),
  clientSecret: Schema.String.check(Schema.isMinLength(1)),
  adminGroup: Group,
  requiredGroup: Group,
});
export type OidcSettings = typeof OidcSettings.Type;

export const OidcSummary = OidcSettings.mapFields(Struct.omit(["clientSecret"]));
export type OidcSummary = typeof OidcSummary.Type;

const OidcCredentials = Schema.Struct({
  issuerUrl: OidcSettings.fields.issuerUrl,
  clientId: OidcSettings.fields.clientId,
  clientSecret: Schema.RedactedFromValue(OidcSettings.fields.clientSecret),
});

export const OidcInput = Schema.Struct({
  ...Struct.map(OidcSummary.fields, Schema.optionalKey),
  credentials: Schema.optionalKey(OidcCredentials),
});
export type OidcInput = typeof OidcInput.Type;

export const AuthSettings = Schema.Struct({
  passwords: Schema.Boolean,
  provider: Schema.Boolean,
  tailscale: Schema.Boolean,
  gravatar: Schema.Boolean,
  oidc: Schema.NullOr(OidcSettings),
  providerIssuer: Schema.optionalKey(Schema.String),
  signedInSinceProviderChange: Schema.optionalKey(Schema.Array(UserId)),
  setUpCode: Schema.optionalKey(
    Schema.Struct({ hash: Schema.String, expiresAt: Schema.DateTimeUtc }),
  ),
});
export type AuthSettings = typeof AuthSettings.Type;

export type SignInSwitches = Pick<AuthSettings, "passwords" | "provider" | "tailscale">;

export function isSignInOn(methods: SignInSwitches): boolean {
  return methods.passwords || methods.provider || methods.tailscale;
}

export const defaultAuthSettings: AuthSettings = {
  passwords: false,
  provider: false,
  tailscale: false,
  gravatar: true,
  oidc: null,
};

export const ProviderIconSource = Schema.Literals(["provider", "uploaded"]);
export type ProviderIconSource = typeof ProviderIconSource.Type;

export const ProviderIcon = Schema.Struct({ id: Schema.String, source: ProviderIconSource });
export type ProviderIcon = typeof ProviderIcon.Type;

export const AuthSettingsView = Schema.Struct({
  passwords: Schema.Boolean,
  provider: Schema.Boolean,
  tailscale: Schema.Boolean,
  tailscaleAvailable: Schema.Boolean,
  gravatar: Schema.Boolean,
  oidc: Schema.NullOr(OidcSummary),
  icon: Schema.NullOr(ProviderIcon),
});
export type AuthSettingsView = typeof AuthSettingsView.Type;
