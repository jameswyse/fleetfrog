import { AppRoute } from "#/app/routes.ts";
import { Button } from "#/ui/Button.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { deviceLabel } from "@fleetfrog/protocol/domain/tailscale";

import type { Html } from "effect/ui/html";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type {
  IgnoredTailscaleDeviceChange,
  TailscaleDevice,
  TailscaleStatus,
} from "@fleetfrog/protocol/domain/tailscale";

function describeDevice<M>(h: Html.H<M>, { os, addresses, connection }: TailscaleDevice) {
  const about = [os === "linux" ? "Linux" : os, addresses[0]].filter(Boolean).join(", ");

  if (connection._tag === "Online") {
    return `${about}, connected`;
  }

  return connection.lastSeenAt === null
    ? `${about}, not connected`
    : h.span.children(
        `${about}, last seen `,
        RelativeTime(h, { key: "seen", props: { at: connection.lastSeenAt } }),
      );
}

function sameNameWithoutDevice(device: TailscaleDevice, machines: ReadonlyArray<Machine>) {
  const name = deviceLabel(device).toLowerCase();

  return machines.find(
    ({ tailscale, info }) =>
      tailscale === null && info.hostname.split(".")[0]?.toLowerCase() === name,
  );
}

export function UnpairedDevices<M>(
  h: Html.H<M>,
  {
    status: { unpaired, ignored },
    machines,
    saving,
    onChangeIgnored,
  }: {
    readonly status: TailscaleStatus;
    readonly machines: ReadonlyArray<Machine>;
    readonly saving: boolean;
    readonly onChangeIgnored: (change: IgnoredTailscaleDeviceChange) => M;
  },
) {
  const changeButton = (device: TailscaleDevice, change: "Ignore" | "Stop ignoring") =>
    Button(h, {
      onPress: onChangeIgnored({ nodeId: device.nodeId, ignored: change === "Ignore" }),
      disabled: saving,
      focusableWhenDisabled: true,
    }).children(change, h.span.class("sr-only").children(` ${deviceLabel(device)}`));

  const deviceTitle = (device: TailscaleDevice) =>
    h.span.class("wrap-anywhere").children(deviceLabel(device));

  const unpairedRow = (device: TailscaleDevice) => {
    const lookalike = sameNameWithoutDevice(device, machines);

    return h.li.key(device.nodeId).children(
      SettingsRow(h, {
        title: deviceTitle(device),
        description: describeDevice(h, device),
        control: h.div.class("flex flex-wrap gap-2").children(
          h.a
            .attr("href", AppRoute.Pair.href())
            .class(
              "inline-flex min-h-9 items-center rounded-md border border-line bg-surface px-3 text-sm font-medium hover:bg-surface-raised",
            )
            .children("Add", h.span.class("sr-only").children(` ${deviceLabel(device)}`)),
          changeButton(device, "Ignore"),
        ),
        ...(lookalike !== undefined && {
          children: [
            h.p
              .class("text-sm text-ink-muted")
              .children(
                `This may already be in Fleet as ${machineLabel(lookalike)}. FleetFrog can tell once that machine has the latest agent and is connected to Tailscale.`,
              ),
          ],
        }),
      }),
    );
  };

  return SettingsSection(h, {
    title: "Not in FleetFrog",
    children: [
      h.p
        .class("px-5 py-4 max-xs:px-3 text-sm text-ink-muted")
        .children(
          unpaired.length === 0
            ? "No devices to add."
            : "Linux and macOS devices on your network that aren't in Fleet.",
        ),
      unpaired.length > 0 && h.ul.children(unpaired.map(unpairedRow)),
      ignored.length > 0 &&
        h.details
          .key("ignored")
          .class("border-t border-line")
          .children(
            h.summary
              .class("cursor-pointer px-5 py-4 max-xs:px-3 text-sm font-medium")
              .children(`Ignored (${ignored.length})`),
            h.ul.children(
              ignored.map((device) =>
                h.li.key(device.nodeId).children(
                  SettingsRow(h, {
                    title: deviceTitle(device),
                    description: describeDevice(h, device),
                    control: changeButton(device, "Stop ignoring"),
                  }),
                ),
              ),
            ),
          ),
    ],
  });
}
