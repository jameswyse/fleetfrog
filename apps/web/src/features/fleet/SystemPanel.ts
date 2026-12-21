import { DateTime, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Component } from "effect/ui";
import { Html } from "effect/ui/html";

import { formatDuration } from "#/ui/formatDuration.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";

import {
  describeDisk,
  describeProcessorCount,
  formatMemory,
  formatMemoryInUse,
  shortProcessorName,
} from "../settings/fleet/systemFormat.ts";
import { SideDetail, SidePanel } from "../settings/SettingsSection.ts";
import { LoadPills, UsageBar } from "./SystemMeters.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const OnlineUptime = Html.component({
  name: "OnlineUptime",
  props: Schema.Struct({ bootedAt: Schema.DateTimeUtc }),
  model: Schema.Null,
  message: Schema.Never,
  queries: { now: { query: Now, args: () => ({}) } },
})
  .make({
    init: () => null,
    update: () => null,
    view: (h) =>
      h.span.children(
        AsyncResult.isSuccess(h.queries.now)
          ? formatDuration(h.queries.now.value - DateTime.toEpochMillis(h.props.bootedAt))
          : "",
      ),
  })
  .pipe(Component.provide(Now.layer));

function uptime<M>(h: Html.H<M>, machine: Machine, bootedAt: DateTime.Utc) {
  const { connection } = machine;
  const booted = DateTime.toEpochMillis(bootedAt);

  if (connection._tag === "Online") {
    return OnlineUptime(h, { props: { bootedAt } });
  }

  return connection.lastSeenAt === null
    ? "Unknown while offline"
    : `${formatDuration(DateTime.toEpochMillis(connection.lastSeenAt) - booted)} when last seen`;
}

export function SystemPanel<M>(h: Html.H<M>, { machine }: { readonly machine: Machine }) {
  const { system } = machine.info;
  const { usage } = machine;

  if (system === null) {
    return SidePanel(h, {
      title: "System",
      children: [
        SideDetail(h, {
          term: "Not available",
          children: [
            "This machine's agent is too old to report its system. Update the agent to see its processor, memory, disk and versions.",
          ],
        }),
      ],
    });
  }

  const model =
    system.model !== null
      ? SideDetail(h, {
          term: "Model",
          children: [
            system.model.name,
            system.model.detail !== null &&
              h.span.class("block text-ink-muted").children(system.model.detail),
          ],
        })
      : system.hypervisor !== null
        ? SideDetail(h, {
            term: "Model",
            children: [
              "Virtual machine ",
              h.span.class("text-ink-muted").children(`· ${system.hypervisor}`),
            ],
          })
        : null;

  const memory =
    usage === null || usage.memoryUsedBytes === null || system.memoryBytes === 0
      ? [
          formatMemory(system.memoryBytes),
          " ",
          h.span.class("text-ink-muted").children("· use not reported yet"),
        ]
      : [
          UsageBar(h, {
            used: formatMemoryInUse(usage.memoryUsedBytes),
            total: formatMemory(system.memoryBytes),
            usedShare: usage.memoryUsedBytes / system.memoryBytes,
          }),
        ];

  return SidePanel(h, {
    title: "System",
    children: [
      model,
      SideDetail(h, {
        term: "Operating system",
        children: [
          system.os,
          " ",
          h.span.class("text-ink-muted").children(`· ${system.architecture}`),
        ],
      }),
      SideDetail(h, {
        term: "Processor",
        children: [
          h.span.attr("title", system.cpu.model).children(shortProcessorName(system.cpu.model)),
          " ",
          h.span.class("text-ink-muted").children(`· ${describeProcessorCount(system)}`),
        ],
      }),
      SideDetail(h, { term: "Memory", children: memory }),
      SideDetail(h, {
        term: "Disk",
        children: [
          usage === null || usage.disk === null || usage.disk.totalBytes === 0
            ? "Not reported yet"
            : UsageBar(h, describeDisk(usage.disk)),
        ],
      }),
      SideDetail(h, {
        term: "Load average",
        children: [
          usage === null
            ? "Not reported yet"
            : LoadPills(h, {
                loadAverage: usage.loadAverage,
                cores: system.cpu.cores,
                labels: "Labelled",
              }),
        ],
      }),
      SideDetail(h, { term: "Uptime", children: [uptime(h, machine, system.bootedAt)] }),
      SideDetail(h, {
        term: "Versions",
        children: [
          `Agent ${machine.info.agentVersion}`,
          machine.info.agentRuntime === "rust" && " (Rust)",
          system.versions.node !== null && ` · Node ${system.versions.node}`,
          system.versions.git !== null && ` · Git ${system.versions.git}`,
        ],
      }),
      usage !== null &&
        h.p
          .class("text-xs text-ink-muted")
          .children(
            machine.connection._tag === "Offline"
              ? "Memory, disk and load last measured"
              : "Memory, disk and load measured",
            " ",
            RelativeTime(h, { props: { at: usage.sampledAt } }),
          ),
    ],
  });
}
