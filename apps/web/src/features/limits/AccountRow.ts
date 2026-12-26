import { Array, DateTime } from "effect";
import { Clock, Ticket, Wallet } from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { speakAge } from "#/ui/formatRelativeTime.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { plural } from "#/ui/plural.ts";
import { creditsAndResetsAt } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";

import {
  describeAvailableResets,
  describeBalance,
  describeSpending,
  type AccountState,
  type readingStatus,
} from "./limitsView.ts";
import { WindowReading } from "./LimitWindow.ts";

import type { Html } from "effect/ui/html";

import type { AccountLimits } from "@fleetfrog/protocol/domain/limits";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

const exactTime = (at: DateTime.Utc) => dateAndTime.format(DateTime.toDate(at));

function keyedWindows({ key, windows }: AccountLimits, state: AccountState) {
  return Array.zipWith(windows, state.windows, (window, { slot }) => ({
    window,
    key: `${key}:${slot}`,
  }));
}

function AccountDetails<M>(
  h: Html.H<M>,
  { homes, readAt }: AccountLimits,
  windows: ReturnType<typeof keyedWindows>,
  { detailed, undetailed }: ReturnType<typeof describeAvailableResets>,
) {
  return h.div.class("grid gap-3 p-3 text-sm wrap-anywhere").children(
    h.p.children(`Checked ${exactTime(readAt)}`),
    windows.map(
      ({ window, key }) =>
        window.resetsAt &&
        h.p.key(key).children(limitWindowName(window), " · ", exactTime(window.resetsAt)),
    ),
    detailed.length > 0 &&
      h.ul.class("space-y-1").children(
        detailed.map(({ name, expiry, count }, index) =>
          h.li
            .key(String(index))
            .children(
              count > 1 && `${count.toLocaleString()} × `,
              name,
              expiry && `, expires ${exactTime(expiry.at)}`,
            ),
        ),
        undetailed > 0 &&
          h.li.key("undetailed").children(`${undetailed.toLocaleString()} more without details`),
      ),
    h.ul
      .class("space-y-1 font-mono text-ink-muted")
      .children(
        [...new Set(homes.map(({ home }) => home))].map((home) =>
          h.li.key(home).children(h.bdi.children(home)),
        ),
      ),
  );
}

export function AccountRow<M>(
  h: Html.H<M>,
  account: AccountLimits,
  {
    now,
    status: { muted, note, failed },
    machineName,
    place,
    state,
    onOpenChange,
  }: {
    readonly now: number;
    readonly status: ReturnType<typeof readingStatus>;
    readonly machineName: (id: MachineId) => string;
    readonly place: string | null;
    readonly state: AccountState;
    readonly onOpenChange: (open: boolean) => M;
  },
) {
  const { tool, plan, readAt, payAsYouGo } = account;
  const windows = keyedWindows(account, state);
  const { credits, resets = [] } = creditsAndResetsAt(account, now);
  const resetInfo = describeAvailableResets(resets, now);
  const firstExpiry = resetInfo.detailed[0]?.expiry;
  const spending = payAsYouGo && describeSpending(payAsYouGo);
  const age = speakAge(readAt, now);

  const agent = agentNames[tool];
  const singleMachine = account.homes.every(({ machine }) => machine === account.homes[0].machine);

  const columns =
    windows.length === 3
      ? "@min-[63rem]:grid-cols-3"
      : "@min-[44rem]:grid-cols-2 [&>li:last-child:nth-child(odd)]:col-span-full";

  const extra = tool === "claude-code";

  return h.li.class("@container rounded-xl border border-line bg-surface wrap-anywhere").children(
    h.div.class("flex flex-wrap items-center justify-between gap-x-3 px-4 py-3 sm:px-5").children(
      h.h2
        .class("flex flex-wrap items-center gap-x-2 text-lg font-semibold")
        .children(
          AgentIcon(h, tool, "size-6"),
          agent,
          place && h.bdi.class("font-mono text-sm font-normal text-ink-muted").children(place),
          plan && h.span.class("text-sm font-normal text-ink-muted").children(plan),
        ),
      h.div.class("flex flex-wrap items-center gap-x-3 text-sm").children(
        note &&
          h.span
            .class(muted ? "font-medium text-danger" : "text-ink-muted")
            .children(
              h.span.children(note),
              failed && singleMachine && ` on ${machineName(account.homes[0].machine)}`,
            ),
        Menu(h, {
          key: account.key,
          open: state.open,
          onOpenChange,
          label: [`Checked ${age}`, agent, plan, place].filter(Boolean).join(" · "),
          triggerClass:
            "flex min-h-8 items-center gap-1.5 rounded text-ink-muted underline decoration-dotted underline-offset-4 hover:text-accent-text",
          trigger: [
            Icon(h, Clock, "size-4"),
            h.span.children(h.span.class("@max-[32rem]:hidden").children("Checked "), age),
          ],
          content: [AccountDetails(h, account, windows, resetInfo)],
        }),
      ),
    ),
    h.ul.class(`mx-4 grid gap-x-8 sm:mx-5 ${columns}`).children(
      windows.map(({ window, key }) =>
        WindowReading(h, window, account, now, { muted, key })
          .class(
            `@container/window min-w-0 border-t border-line py-4 ${muted ? "text-ink-muted" : ""}`,
          )
          .key(key),
      ),
    ),
    (credits || spending || resetInfo.available > 0) &&
      h.div
        .class(
          "flex flex-wrap items-center gap-x-6 gap-y-2 rounded-b-xl border-t border-line bg-surface-raised px-4 py-3 text-sm text-ink-muted tabular-nums sm:px-5",
        )
        .children(
          credits &&
            h.p
              .class("flex flex-wrap items-center gap-x-2")
              .children(
                Icon(h, Wallet, "size-4"),
                "Credits",
                h.strong
                  .class("text-base font-semibold text-ink")
                  .children(describeBalance(credits)),
                credits.paying &&
                  !muted &&
                  h.span.class("font-medium text-changes").children("Using credits"),
              ),
          resetInfo.available > 0 &&
            h.p
              .class("flex flex-wrap items-center gap-x-2")
              .children(
                Icon(h, Ticket, "size-4"),
                h.span
                  .class("font-medium text-ink")
                  .children(plural(resetInfo.available, "reset"), !muted && " available"),
                firstExpiry &&
                  h.span
                    .class(!muted && firstExpiry.soon ? "font-medium text-changes" : "")
                    .children(
                      `${resetInfo.available > 1 ? "Next expires" : "Expires"} ${firstExpiry.text}`,
                    ),
              ),
          spending &&
            h.p
              .class("flex flex-wrap items-center gap-x-2")
              .children(
                Icon(h, Wallet, "size-4"),
                extra ? "Extra usage" : "Pay as you go",
                h.span.children(
                  h.strong.class("text-base font-semibold text-ink").children(spending.spent),
                  " spent",
                ),
                spending.cap &&
                  h.span.children(`· ${spending.cap} ${extra ? "monthly cap" : "limit"}`),
              ),
          extra &&
            spending?.left &&
            h.p.children(
              h.strong.class("text-base font-semibold text-ink").children(spending.left),
              " left under cap",
            ),
        ),
    windows.length === 0 &&
      !credits &&
      !spending &&
      !resetInfo.available &&
      h.p.class("px-4 pb-4 text-ink-muted").children("No limits reported"),
  );
}
