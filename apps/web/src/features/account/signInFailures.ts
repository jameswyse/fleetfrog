import { Schema } from "effect";

import { storageUnavailable } from "#/rpc/dashboardClient.ts";
import { SignInFailure } from "@fleetfrog/protocol/dashboard/auth";

import type { SessionError } from "#/rpc/SessionService.ts";

const copy = {
  ProviderOff: "Signing in through a provider is off. Sign in another way.",
  NotSetUp: "No sign-in provider is set up. Sign in another way.",
  OtherBrowser: "That sign-in started in another browser. Try again here.",
  Expired: "That sign-in expired, was already used or no longer matches your settings. Try again.",
  ProviderUnreachable:
    "FleetFrog couldn't reach the sign-in provider. Try again later. The hub's log has the details.",
  ProviderRefused: "The provider didn't sign you in. Try again. The hub's log has the details.",
  Incomplete:
    "The provider didn't finish signing you in. Try again. The hub's log has the details.",
  NoIdentity: "The provider didn't say who signed in. Check the provider's FleetFrog application.",
  NoEmail: "The provider didn't share an email address. Grant FleetFrog the email scope.",
  NotInRequiredGroup: "Your provider account isn't in the group that can sign in to FleetFrog.",
  WrongAdminAccount:
    "Sign in with the provider account linked to your admin account, or use the same email address when linking it for the first time.",
  NotInAdminGroup:
    "You aren't in the provider's admin group. Join it, or clear the admin group, then try again.",
  EmailTaken:
    "Another FleetFrog user already has your email. If that's you, sign in another way and link the provider in your profile, or ask the provider's admin to mark your email verified.",
  EmailInUse:
    "Another FleetFrog user has the same email address as that provider account. Ask an admin to change or delete that user.",
  ProviderAccountTaken:
    "That provider account already signs in to another FleetFrog user. If nobody needs that user, ask an admin to delete it.",
  ReusedProviderSignIn:
    "Your provider didn't ask you to sign in again. Sign out there, then try again.",
  UndatedProviderSignIn:
    "Your provider can't confirm that you just signed in. Ask an admin to turn on password sign-in and set you a password, then link Tailscale with that.",
  WrongPassword: "That isn't your FleetFrog password. Try again.",
  TooManyAttempts: "Too many wrong passwords. Wait a few minutes, then try again.",
  OwnerUnconfirmed:
    "FleetFrog couldn't check that it's you. Open the dashboard at its Tailscale address, or ask an admin to set you a password.",
  TailscaleUnavailable:
    "FleetFrog can't see your Tailscale login. Open the dashboard at its Tailscale address, then try again.",
  TailscaleLoginTaken:
    "That Tailscale login already signs in to another FleetFrog user. Ask an admin to unlink it from them.",
  LinkedToAnotherTailscaleLogin:
    "You're already linked to a different Tailscale login. Ask an admin to unlink it first.",
  OtherProviderAccount:
    "You signed in to a different provider account. Use the one linked to your FleetFrog account.",
} satisfies Record<SignInFailure, string>;

const isSignInFailure = Schema.is(SignInFailure);

export function signInFailureMessage(failure: string | undefined): string | null {
  return failure !== undefined && isSignInFailure(failure) ? copy[failure] : null;
}

export function sessionFailure(error: SessionError, action: "login" | "changeMethods") {
  switch (error._tag) {
    case "InvalidCredentials":
      return "That email and password don't match an account.";

    case "TooManyAttempts": {
      const seconds = error.retryAfterSeconds;

      return seconds < 90
        ? `Too many attempts. Try again in ${seconds} seconds.`
        : `Too many attempts. Try again in ${Math.ceil(seconds / 60)} minutes.`;
    }

    case "SessionConflict":
      return error.message;
    case "SessionFailure":
      return {
        Unreachable: "Can't reach the hub. Check that it's running, then try again.",
        Rejected:
          action === "login"
            ? "The hub didn't sign you in. Try again."
            : "The hub didn't accept that change. Try again.",
        Forbidden:
          action === "login"
            ? "The hub received a different address from the one in your browser, so it didn't sign you in. If you use a proxy, set it to keep the browser's Host header."
            : "The hub didn't accept that change. Try again.",
        StorageUnavailable: storageUnavailable,
        MissingCredentials: "Enter your email address and password.",
        PasswordsOff: "Password sign-in is off. Reload the page.",
        NoAccount: "No account has this email address. Check it, or enter a name to create one.",
        Unconfirmed:
          "The hub didn't confirm the change. Reload and check the sign-in methods before you try again.",
        StorageUnconfirmed:
          "The hub couldn't access its data. Reload and check the sign-in methods before you try again.",
      }[error.reason];

    default: {
      const _exhaustive: never = error;

      return _exhaustive;
    }
  }
}
