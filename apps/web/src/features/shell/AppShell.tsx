import { useEffect, useState } from "react";

import { Link, Outlet, useRouter } from "@tanstack/react-router";
import { Schema } from "effect";

import { projectOwner, sessionChannel } from "#/features/privateProjects/projectOwner.ts";
import { knownFleet, useHub, useRuns } from "#/rpc/hubConnection.ts";
import { isSignedOut, useRole, useSession } from "#/rpc/session.ts";
import { Logo } from "#/ui/Logo.tsx";
import { Spinner } from "#/ui/Spinner.tsx";
import { agentsBehindHub } from "@fleetfrog/protocol/domain/agentUpdate";
import { outdatedT3Code } from "@fleetfrog/protocol/domain/t3CodeUpdate";
import { UserId } from "@fleetfrog/protocol/domain/user";

import { t3CodeNeedsAttention } from "../settings/integrations/t3CodeHealth.ts";
import { HubStatus } from "./HubStatus.tsx";
import { OutdatedNotice } from "./OutdatedNotice.tsx";
import { UserMenu } from "./UserMenu.tsx";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

const navigation = [
  { to: "/cleanup", label: "Cleanup", adminOnly: true },
  { to: "/activity", label: "Activity", adminOnly: false },
  { to: "/settings", label: "Settings", adminOnly: true },
] as const;

const inventory = { to: "/", label: "Inventory", adminOnly: false } as const;
const projects = { to: "/projects", label: "Projects", adminOnly: false } as const;
const history = { to: "/history", label: "History", adminOnly: false } as const;

function RunningIndicator() {
  const { active } = useRuns();

  if (active.length === 0) {
    return null;
  }

  return (
    <Link
      to="/activity/running"
      className="flex items-center gap-2 rounded-md px-2 py-1.5 text-sm text-sync hover:bg-surface-raised"
    >
      <Spinner />
      <span>
        <span className="sr-only">Activity: </span>
        {active.length} running
      </span>
    </Link>
  );
}

const settingsNotices = {
  Problem: { dot: "bg-danger", label: "needs attention" },
  Update: { dot: "bg-changes", label: "updates available" },
} as const;

function settingsNoticeOf(fleet: Fleet) {
  if (t3CodeNeedsAttention(fleet)) {
    return settingsNotices.Problem;
  }

  return agentsBehindHub(fleet) > 0 || outdatedT3Code(fleet) > 0 ? settingsNotices.Update : null;
}

export function AppShell() {
  const session = useSession();

  const owner = projectOwner(session);
  const [accountChanged, setAccountChanged] = useState(false);

  useEffect(() => {
    const channel = sessionChannel();

    if (owner === null || channel === undefined) {
      return undefined;
    }

    const noticeAccountChange = (event: MessageEvent<unknown>) => {
      if (Schema.is(Schema.NullOr(UserId))(event.data) && event.data !== owner) {
        setAccountChanged(true);
      }
    };

    channel.addEventListener("message", noticeAccountChange);

    return () => channel.removeEventListener("message", noticeAccountChange);
  }, [owner]);

  const links =
    owner === null
      ? [{ ...inventory, label: "Projects" }, ...navigation]
      : [projects, inventory, history, ...navigation];

  const role = useRole();
  const router = useRouter();
  const signedOut = isSignedOut(session);
  const hub = useHub();
  const fleet = knownFleet(hub);
  const settingsNotice = fleet === null ? null : settingsNoticeOf(fleet);

  useEffect(() => {
    if (signedOut) {
      void router.invalidate();
    }
  }, [router, signedOut]);

  if (signedOut) {
    return null;
  }

  if (accountChanged) {
    return (
      <main className="mx-auto max-w-lg space-y-4 p-8">
        <h1 className="text-lg font-semibold">
          <span role="alert">Your session changed in another tab</span>
        </h1>
        <p>
          Reload to use the current account. If you lost a reply, check whether your change was
          saved in the original account.
        </p>
        <button
          className="min-h-9 rounded-md bg-accent px-3 font-medium text-accent-ink"
          onClick={() => window.location.reload()}
          type="button"
        >
          Reload dashboard
        </button>
      </main>
    );
  }

  return (
    <div className="flex min-h-dvh flex-col has-[[data-fills-viewport]]:h-dvh">
      <a
        href="#content"
        className="sr-only focus:not-sr-only focus:absolute focus:start-4 focus:top-4 focus:z-10 focus:rounded-md focus:bg-surface focus:px-3 focus:py-2"
      >
        Skip to content
      </a>
      <header className="sticky top-0 z-[5] border-b border-line bg-surface/90 backdrop-blur lg:h-(--app-header-height)">
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 sm:px-6 lg:h-full lg:flex-nowrap lg:py-0">
          <Link to="/" className="flex items-center rounded-md">
            <Logo className="h-7 w-auto" />
          </Link>
          <nav aria-label="Main">
            <ul className="flex flex-wrap gap-1">
              {links.flatMap(({ to, label, adminOnly }) =>
                adminOnly && role !== "admin"
                  ? []
                  : [
                      <li key={to}>
                        <Link
                          to={to}
                          activeOptions={{ exact: to === "/", includeSearch: false }}
                          className="flex items-center gap-1.5 rounded-md px-3 py-1.5 text-sm text-ink-muted hover:bg-surface-raised hover:text-ink aria-[current=page]:bg-surface-raised aria-[current=page]:text-ink"
                        >
                          {label}
                          {to === "/settings" && settingsNotice !== null && (
                            <>
                              <span
                                aria-hidden="true"
                                className={`size-1.5 rounded-full ${settingsNotice.dot}`}
                              />
                              <span className="sr-only">, {settingsNotice.label}</span>
                            </>
                          )}
                        </Link>
                      </li>,
                    ],
              )}
            </ul>
          </nav>
          <div className="ms-auto flex flex-wrap items-center gap-x-4 gap-y-2">
            <HubStatus />
            <RunningIndicator />
            <UserMenu />
          </div>
        </div>
      </header>
      <main id="content" className="flex min-h-0 flex-1 flex-col">
        <OutdatedNotice />
        <Outlet />
      </main>
    </div>
  );
}
