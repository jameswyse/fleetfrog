import { DateTime } from "effect";
import { Clock, Ticket, Timer, TriangleAlert, Wallet } from "lucide";

import { agentNames } from "#/ui/agentNames.ts";
import { AgentIcon } from "#/ui/BrandIcon.ts";
import { agentBrands } from "#/ui/brands.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { chevron, disclosureRow } from "#/ui/disclosureRow.ts";
import { formatAge, speakAge } from "#/ui/formatRelativeTime.ts";
import { Gauge } from "#/ui/Gauge.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { brandPaint } from "#/ui/seriesColors.ts";
import { creditsAndResetsAt, paceWhenRead } from "@fleetfrog/protocol/domain/limits";
import { limitWindowName } from "@fleetfrog/protocol/domain/limitWindowName";

import {
  describeAvailableResets,
  describeBalance,
  type readingStatus,
  describeReset,
  describeRunOut,
  describeSpending,
} from "./limitsView.ts";

import type { Html } from "effect/ui/html";

import type { AccountLimits, LimitWindow } from "@fleetfrog/protocol/domain/limits";
import type { MachineId } from "@fleetfrog/protocol/domain/machine";

export const accountColumns =
  "@min-[62rem]:grid @min-[62rem]:grid-cols-[15rem_minmax(0,1fr)] @min-[62rem]:gap-x-6";

export const limitColumns =
  "@min-[42rem]:grid @min-[42rem]:grid-cols-[minmax(6rem,0.5fr)_minmax(0,1.3fr)_4rem_8.5rem_11rem] @min-[42rem]:gap-x-3 @min-[68rem]:grid-cols-[minmax(7rem,0.5fr)_minmax(0,1.3fr)_4.25rem_9rem_13rem] @min-[68rem]:gap-x-5";

const nearlyUsed = 90;

const wholePercent = new Intl.NumberFormat(undefined, {
  style: "percent",
  maximumFractionDigits: 0,
});

function TimePassedMark<M>(h: Html.H<M>, passed: number) {
  const x = `${passed * 100}%`;

  return h.svg
    .attr("aria-hidden", "true")
    .class("absolute inset-x-0 -top-0.75 h-3 w-full overflow-visible")
    .children(
      h.rect
        .attrs({ x, width: "6", height: "12", transform: "translate(-3)" })
        .class("fill-surface"),
      h.rect.attrs({ x, width: "2", height: "12", transform: "translate(-1)" }).class("fill-ink"),
    );
}

function WindowRow<M>(
  h: Html.H<M>,
  window: LimitWindow,
  { tool, readAt }: AccountLimits,
  now: number,
  muted: boolean,
) {
  const { over, text } = describeReset(window, now);
  const pace = muted ? null : paceWhenRead(window, readAt, now);
  const problem = !muted && !over && window.usedPercent >= nearlyUsed;
  const full = problem && window.usedPercent >= 100;

  return h.li
    .class(
      `${limitColumns} grid min-h-8 items-center gap-y-1.5 @min-[18rem]:@max-[42rem]:grid-cols-[minmax(0,1fr)_auto] @max-[18rem]:grid-cols-1`,
    )
    .children(
      h.span.class("font-medium wrap-anywhere").children(limitWindowName(window)),
      h.div
        .class(
          "relative h-1.5 rtl:-scale-x-100 @max-[42rem]:col-span-full @max-[18rem]:row-start-3",
        )
        .children(
          !over &&
            Gauge(h, {
              share: Math.min(1, window.usedPercent / 100),
              problem: false,
              fill: muted ? "fill-ink-muted" : brandPaint(agentBrands[tool]).fill,
              ticks: false,
            }),
          pace && TimePassedMark(h, pace.passed),
          pace &&
            h.span
              .class("sr-only")
              .children(`${wholePercent.format(pace.passed)} of the time passed`),
        ),
      h.span
        .class(
          `flex min-h-[1lh] items-center gap-1 font-semibold tabular-nums @min-[18rem]:@max-[42rem]:min-w-28 @min-[18rem]:justify-end @min-[18rem]:@max-[42rem]:col-start-2 @min-[18rem]:@max-[42rem]:row-start-1 ${problem ? "text-danger" : ""}`,
        )
        .children(
          problem && Icon(h, TriangleAlert, "size-3.5"),
          problem && !full && h.span.class("sr-only").children("Near limit, "),
          !over &&
            h.span.children(
              wholePercent.format(Math.floor(window.usedPercent) / 100),
              h.span.class("@min-[42rem]:sr-only").children(" used"),
            ),
        ),
      h.div
        .class(
          `contents text-[0.8125rem] @max-[42rem]:col-span-full @max-[42rem]:flex @max-[42rem]:min-h-[1lh] @max-[42rem]:flex-wrap @max-[42rem]:content-start @max-[42rem]:justify-between @max-[42rem]:gap-x-3 ${window.resetsAt ? "@max-[22rem]:min-h-[2lh] @max-[13rem]:min-h-[4lh]" : ""}`,
        )
        .children(
          h.span
            .class("tabular-nums @max-[42rem]:text-ink-muted")
            .children(
              !over && text && h.span.class("@min-[42rem]:sr-only").children("Resets "),
              text,
            ),
          h.span
            .class(`flex items-center gap-1.5 font-medium ${problem ? "text-danger" : ""}`)
            .children(
              full && "Limit reached",
              pace?.runsOutAt && Icon(h, Timer, "size-3.5"),
              pace?.runsOutAt &&
                h.span
                  .class("@max-[68rem]:sr-only")
                  .children(describeRunOut(pace.runsOutAt, now, "about ")),
              pace?.runsOutAt &&
                h.span
                  .attr("aria-hidden", "true")
                  .class("@min-[68rem]:hidden")
                  .children(describeRunOut(pace.runsOutAt, now, "~")),
            ),
        ),
    );
}

const exactTime = (at: DateTime.Utc) => dateAndTime.format(DateTime.toDate(at));

function AccountDetails<M>(
  h: Html.H<M>,
  { homes, readAt, windows }: AccountLimits,
  now: number,
  machineName: (id: MachineId) => string,
  { detailed, undetailed }: ReturnType<typeof describeAvailableResets>,
) {
  return h.div
    .class(
      "col-span-full mt-3 grid gap-3 rounded-md bg-surface-raised p-3 text-[0.8125rem] wrap-anywhere @min-[42rem]:grid-cols-2 @min-[62rem]:grid-cols-3",
    )
    .children(
      h.ul
        .class("space-y-1")
        .children(
          homes.map(({ machine, home }) =>
            h.li
              .key(JSON.stringify([machine, home]))
              .children(
                h.span.class("font-medium").children(machineName(machine), " "),
                h.bdi.class("font-mono text-ink-muted").children(home),
              ),
          ),
        ),
      h.ul.class("space-y-1").children(
        h.li.key("checked").children(`Checked ${exactTime(readAt)}`),
        windows.map(
          (window, index) =>
            window.resetsAt &&
            h.li
              .key(String(index))
              .children(
                `${limitWindowName(window)} · ${DateTime.toEpochMillis(window.resetsAt) > now ? "Resets" : "Reset"} ${exactTime(window.resetsAt)}`,
              ),
        ),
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
    );
}

export function AccountRow<M>(
  h: Html.H<M>,
  account: AccountLimits,
  {
    now,
    status: { muted, note },
    machineName,
    place,
    open,
    onToggle,
  }: {
    readonly now: number;
    readonly status: ReturnType<typeof readingStatus>;
    readonly machineName: (id: MachineId) => string;
    readonly place: string;
    readonly open: boolean;
    readonly onToggle: M;
  },
) {
  const { tool, plan, readAt, windows, payAsYouGo } = account;
  const { credits, resets = [] } = creditsAndResetsAt(account, now);
  const resetInfo = describeAvailableResets(resets, now);
  const firstExpiry = resetInfo.detailed[0]?.expiry;
  const spending = payAsYouGo && describeSpending(payAsYouGo);
  const age = formatAge(readAt, now);

  const currentOnly = (text: string) =>
    h.span
      .attr("aria-hidden", muted ? "true" : "false")
      .class("aria-hidden:invisible")
      .children(text);

  return h.li.class(`${accountColumns} py-3 wrap-anywhere`).children(
    h.div.class("min-w-0 @max-[62rem]:mb-2").children(
      h.h2.class("-ms-2").children(
        h.button
          .attrs({ type: "button", "aria-expanded": open ? "true" : "false" })
          .class(`${disclosureRow} font-semibold`)
          .on("click", onToggle)
          .children(
            AgentIcon(h, tool, "size-4"),
            h.span.children(agentNames[tool]),
            chevron(h, { open }),
            plan && h.span.class("text-[0.8125rem] font-normal text-ink-muted").children(plan),
            h.span.class("sr-only").children(` on ${place}`),
          ),
      ),
      h.div
        .class(
          "flex flex-wrap items-center gap-x-4 ps-6 text-[0.8125rem] leading-5 @min-[62rem]:block @max-[26rem]:block @max-[15rem]:ps-0",
        )
        .children(
          h.p.attr("aria-hidden", "true").children(place),
          h.p
            .class(
              "flex flex-wrap content-start items-center gap-x-1.5 text-ink-muted tabular-nums @max-[16rem]:min-h-[2lh]",
            )
            .children(
              note
                ? h.span.class("font-medium text-ink").children(note)
                : Icon(h, Clock, "size-3.5 @max-[15rem]:hidden"),
              note
                ? h.span
                    .attr("aria-hidden", "true")
                    .children(age === "now" ? "· just now" : `· ${age} ago`)
                : null,
              h.span.class(note ? "sr-only" : "").children("Checked ", speakAge(readAt, now)),
            ),
        ),
    ),
    h.div
      .class(`min-w-0 ${muted ? "text-ink-muted" : ""}`)
      .children(
        h.ul
          .class("space-y-3 @min-[42rem]:space-y-0")
          .children(
            windows.map((window, index) =>
              WindowRow(h, window, account, now, muted).key(String(index)),
            ),
          ),
        (credits || spending || resetInfo.available > 0) &&
          h.div
            .class("mt-2 flex flex-wrap gap-x-5 gap-y-1 text-[0.8125rem] tabular-nums")
            .children(
              credits &&
                h.p
                  .class("flex flex-wrap items-center gap-x-1.5")
                  .children(
                    Icon(h, Wallet, "size-3.5 text-ink-muted"),
                    "Credits",
                    h.span.class("font-medium").children(describeBalance(credits)),
                    credits.paying && currentOnly("· Using credits"),
                  ),
              resetInfo.available > 0 &&
                h.p
                  .class("flex flex-wrap items-center gap-x-1.5")
                  .children(
                    Icon(h, Ticket, "size-3.5 text-ink-muted"),
                    h.span.children(
                      plural(resetInfo.available, "reset"),
                      currentOnly(" available"),
                    ),
                    firstExpiry &&
                      h.span.attr("aria-hidden", "true").class("@max-[22rem]:hidden").children("·"),
                    firstExpiry &&
                      h.span
                        .class(!muted && firstExpiry.soon ? "font-medium" : "text-ink-muted")
                        .children(
                          `${resetInfo.available > 1 ? "Next expires" : "Expires"} ${firstExpiry.text}`,
                        ),
                  ),
              spending &&
                h.p
                  .class("flex flex-wrap items-center gap-x-1.5")
                  .children(
                    Icon(h, Wallet, "size-3.5 text-ink-muted"),
                    h.span.children("Spent ", h.span.class("font-medium").children(spending.spent)),
                    h.span.class("text-ink-muted").children(spending.note),
                  ),
            ),
        windows.length === 0 &&
          !credits &&
          !spending &&
          !resetInfo.available &&
          h.p.class("text-ink-muted").children("No limits reported"),
      ),
    open && AccountDetails(h, account, now, machineName, resetInfo),
  );
}
