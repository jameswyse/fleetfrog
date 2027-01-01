import { Clock, DateTime, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { CopyButton } from "#/ui/CopyButton.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { holdsPage } from "#/ui/isEditing.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { NewMachineSettings } from "@fleetfrog/protocol/dashboard/rpcs";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineFeature, MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";
import { encodePairingString } from "@fleetfrog/protocol/pairing/pairingString";

import { addMachineCommand, isRelease, macAppDownload } from "./addMachineCommand.ts";
import { MachineChoices, NewMachineFields } from "./NewMachineFields.ts";
import { unpairedMachine } from "./unpairedMachine.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";
import type { MachineFeatures } from "@fleetfrog/protocol/domain/machineFeature";

const openMachine = Html.ref("open-machine", "a");

const Offer = Schema.Struct({
  pairingString: Schema.Redacted(Schema.String),
  expiresAt: Schema.DateTimeUtc,
  tailnet: Schema.Boolean,
  loopback: Schema.Boolean,
});

const Pairing = UiSchema.TaggedEnum({
  Idle: {},
  Active: { offer: Offer },
  Outdated: {},
  Expired: {},
  Failed: { message: Schema.String },
});

export const PairMessage = UiSchema.TaggedEnum({
  ReceivedFleet: {},
  RequestedCode: {},
  ChosePurpose: { purpose: Schema.NullOr(MachinePurpose) },
  SwitchedFeature: { feature: MachineFeature, enabled: Schema.Boolean },
  CreatedCode: { offer: Offer },
  FailedCreation: { message: Schema.String },
  CheckedTime: {},
  ExpiredCode: { expiresAt: Schema.Finite },
});

export class CreateOffer extends Command.Service<CreateOffer>()("web/CreateOffer", {
  args: { target: Schema.Union([MachineId, NewMachineSettings]) },
  success: PairMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ target }) =>
          hub
            .write(
              (client) =>
                Schema.is(MachineId)(target)
                  ? client.CreatePairingOfferFor({ machineId: target })
                  : client.CreatePairingOffer(target),
              { whenLate: "ignore" },
            )
            .pipe(
              Effect.match({
                onFailure: ({ message }) => PairMessage.FailedCreation({ message }),
                onSuccess: ({ endpoint, expiresAt, ...invite }) => {
                  const host = endpoint._tag === "DashboardHost" ? window.location.hostname : "";

                  const agentUrl =
                    endpoint._tag === "DashboardHost"
                      ? endpoint.scheme + "://" + host + ":" + String(endpoint.port)
                      : endpoint.url;

                  return PairMessage.CreatedCode({
                    offer: {
                      pairingString: Redacted.make(encodePairingString({ agentUrl, ...invite })),
                      expiresAt,
                      tailnet: endpoint._tag === "Tailnet",
                      loopback: ["localhost", "127.0.0.1", "[::1]"].includes(host),
                    },
                  });
                },
              }),
            ),
    ),
  );
}

const Model = Schema.Struct({
  before: Schema.NullOr(
    Schema.Array(Schema.Struct({ id: MachineId, pairedAt: Schema.DateTimeUtc })),
  ),
  paired: Schema.NullOr(MachineId),
  pairing: Pairing,
  settings: MachineChoices,
});

type Pairings = ReadonlyArray<Pick<Machine, "id" | "pairedAt">>;

const withChangedSettings = (pairing: typeof Pairing.Type) =>
  pairing._tag === "Active" ? Pairing.Outdated() : pairing;

function pairingStatus({ _tag }: typeof Pairing.Type) {
  switch (_tag) {
    case "Active":
      return "Waiting for the machine to pair…";
    case "Outdated":
      return "Settings changed. Create a new code to use them. Until it expires, the last command still adds the machine with the old ones.";
    case "Expired":
      return "This code has expired.";
    case "Idle":
    case "Failed":
      return "";

    default: {
      const _exhaustive: never = _tag;

      return _exhaustive;
    }
  }
}

function awaitedMachine(before: Pairings, now: Pairings, again: MachineId | undefined) {
  if (again === undefined) {
    return now.find(({ id }) => !before.some((machine) => machine.id === id));
  }

  const previous = before.find(({ id }) => id === again);

  return now.find(
    ({ id, pairedAt }) =>
      id === again && !(previous && DateTime.Equivalence(pairedAt, previous.pairedAt)),
  );
}

function commandToRun(
  h: Html.H<typeof PairMessage.Type>,
  command: string,
  { expiresAt, pairingString }: typeof Offer.Type,
  {
    label,
    tone,
    selectCode,
  }: {
    readonly label: string;
    readonly tone: "primary" | "secondary";
    readonly selectCode?: boolean;
  },
) {
  const code = Redacted.value(pairingString);
  const start = command.indexOf(code);

  return {
    shown: h.div
      .class("rounded-md border border-line bg-canvas p-3")
      .children(
        h.code
          .class("block font-mono text-xs break-all", !selectCode && "select-all")
          .children(
            selectCode && start >= 0
              ? [
                  command.slice(0, start),
                  h.span.class("select-all").children(code),
                  command.slice(start + code.length),
                ]
              : command,
          ),
      ),
    copy: CopyButton(h, {
      key: `${label} ${DateTime.toEpochMillis(expiresAt)}`,
      props: {
        text: Redacted.make(command),
        label,
        tone,
        whenCopied: "Copied the command",
        whenRefused: "Couldn’t copy. Select the command and copy it yourself.",
      },
    }),
  };
}

export const windowsReports =
  "The PC reports its details and usage, but not its repos or coding sessions.";

function instructions(
  h: Html.H<typeof PairMessage.Type>,
  pairing: typeof Pairing.Type,
  hubVersion: string,
  known: Machine | undefined,
  features: MachineFeatures | typeof MachineChoices.Type,
) {
  const unanswered = features.sessions === null;
  const creating = h.isRunning(CreateOffer);
  const name = known === undefined ? "the new machine" : machineLabel(known);
  const released = isRelease(hubVersion);

  const directions = () => {
    if (known?.info.platform === "windows" && released) {
      return `Create a pairing code, then run the command in PowerShell on ${name}. Approve it when Windows asks. It installs the agent, pairs it with this hub and starts it.`;
    }

    if (known?.info.platform === "windows") {
      return `Create a pairing code. On ${name}, download the latest FleetFrog for Windows, run the command in its folder, then approve it when Windows asks.`;
    }

    return released
      ? `Create a pairing code, then run the command on ${name}${features.repositories ? " as the user who owns its repositories" : ""}. It installs the agent, pairs it with this hub and starts it.`
      : `On ${name}, build the agent from the same revision as this hub. Create a code and run the command to pair and start the agent. If fleetfrog isn't on your PATH, use apps/agent/dist/fleetfrog instead.`;
  };

  const newCode = (tone: "primary" | "secondary") =>
    h.form
      .on("submit", PairMessage.RequestedCode())
      .children(Button(h, { type: "submit", tone, disabled: creating }).children("New code"));

  const steps = [
    h.p.children(directions()),
    known !== undefined &&
      features.sessions &&
      (released
        ? h.p.children(
            "The agent sends this hub the machine's Claude, Codex and other coding sessions, unless you turn that off first. ",
            guideLink(h, "Keep sessions on the machine", "sessions.md#keep-sessions-on-a-machine"),
          )
        : h.p.children(
            "The agent sends this hub the machine's Claude, Codex and other coding sessions, unless you run fleetfrog agent deny sessions first.",
          )),
    h.p.class("text-ink-muted").children("Codes work once and expire in 10 minutes."),
  ];

  switch (pairing._tag) {
    case "Idle":
    case "Failed":
      return [
        ...steps,
        h.form
          .on("submit", PairMessage.RequestedCode())
          .class("space-y-3")
          .children(
            pairing._tag === "Failed" &&
              h.p.attr("role", "alert").class("text-danger").children(pairing.message),
            unanswered &&
              h.span
                .attr("id", "sessions-required")
                .class("sr-only")
                .children("Choose whether to send coding sessions first."),
            Button(h, {
              type: "submit",
              tone: "primary",
              disabled: creating || unanswered,
              focusableWhenDisabled: unanswered,
            })
              .attrs({ "aria-describedby": unanswered ? "sessions-required" : undefined })
              .children(creating ? "Creating code…" : "Create pairing code"),
          ),
      ];
    case "Outdated":
    case "Expired":
      return [...steps, newCode("primary")];

    case "Active": {
      const { pairingString, expiresAt, tailnet, loopback } = pairing.offer;
      const code = Redacted.value(pairingString);

      const selectCode =
        (known === undefined || known.info.platform === "darwin") &&
        macAppDownload(hubVersion) !== null;

      const main = commandToRun(
        h,
        addMachineCommand(hubVersion, code, known?.info.platform ?? null),
        pairing.offer,
        { label: "Copy command", tone: "primary", selectCode },
      );

      const windows =
        known === undefined && released
          ? commandToRun(h, addMachineCommand(hubVersion, code, "windows"), pairing.offer, {
              label: "Copy Windows command",
              tone: "secondary",
            })
          : null;

      return [
        ...steps,
        main.shown,
        h.div.class("flex flex-wrap items-center gap-3").children(
          main.copy,
          selectCode &&
            CopyButton(h, {
              key: `pairing-code-${DateTime.toEpochMillis(expiresAt)}`,
              props: {
                text: pairingString,
                label: "Copy pairing code",
                tone: "secondary",
                whenCopied: "Copied the pairing code",
                whenRefused:
                  "Couldn’t copy. Select the code starting with ffp1_ in the command and copy it yourself.",
              },
            }),
          newCode("secondary"),
          h.span
            .class("text-ink-muted")
            .children("Expires ", RelativeTime(h, { key: "expiry", props: { at: expiresAt } })),
        ),
        windows !== null &&
          h.p.children(`On a Windows PC, run this in PowerShell instead. ${windowsReports}`),
        windows?.shown,
        windows?.copy,
        tailnet &&
          h.p
            .class("text-ink-muted")
            .children("Sign the machine in to the hub's tailnet before running the command."),
        loopback &&
          h.p
            .class("rounded-md border border-changes/30 bg-changes-soft p-3 text-changes")
            .children(
              "This code uses localhost and only works on the hub's machine. For another machine, open the dashboard at the hub's network address and create a new code.",
            ),
      ];
    }

    default: {
      const _exhaustive: never = pairing;

      return _exhaustive;
    }
  }
}

function macSetup<M>(h: Html.H<M>, download: string) {
  const origin = typeof location === "undefined" ? null : location.origin;

  return h.section
    .class("space-y-3 rounded-xl border border-line bg-surface px-5 py-4 max-xs:px-3")
    .children(
      h.div
        .class("grid grid-cols-[auto_1fr_auto] items-center gap-x-3")
        .children(
          h.h3.class("text-lg font-semibold").children("Mac app"),
          h.p
            .class("text-sm text-ink-muted max-sm:col-span-3 max-sm:row-start-2")
            .children("Apple silicon, macOS 14 or later"),
          h.a
            .attrs({ href: download, rel: "noreferrer" })
            .class(
              "col-start-3 row-start-1 inline-flex min-h-9 items-center whitespace-nowrap rounded-md bg-accent px-3 text-sm font-medium text-accent-ink transition-colors hover:bg-accent-hover",
            )
            .children("Download", h.span.class("sr-only").children(" the Mac app")),
        ),
      h.p.children("Drag FleetFrog to Applications, open it and enter your hub address."),
      origin &&
        h.div.class("flex flex-wrap items-center gap-3").children(
          h.code.class("select-all").attr("data-personal", "").children(origin),
          CopyButton(h, {
            key: "hub-address",
            props: {
              text: Redacted.make(origin),
              label: "Copy",
              context: "hub address",
              tone: "secondary",
              whenCopied: "Copied the hub address",
              whenRefused: "Couldn’t copy. Select the hub address and copy it yourself.",
            },
          }),
        ),
    );
}

function startingHelp({ info }: Machine) {
  return info.platform === "windows"
    ? "Approve the setup when Windows asks. If you declined, run .\\fleetfrog.exe agent install with nothing after it. If it stays offline, run .\\fleetfrog.exe agent status on it to see where the agent's log is."
    : "If it stays offline, run ~/.local/bin/fleetfrog status on it to see where the agent's log is.";
}

export function pairedStatus<M>(h: Html.H<M>, machine: Machine) {
  return [
    h.span.class("font-semibold").children(machineLabel(machine)),
    machine.connection._tag === "Online"
      ? " is connected."
      : ` is paired and connects when its agent starts. ${startingHelp(machine)}`,
  ];
}

export const PairMachine = Html.component({
  name: "PairMachine",
  props: Schema.Struct({ route: AppRoute.subset(["Pair"]) }),
  model: Model,
  message: PairMessage,
  queries: {
    now: { query: Now, args: () => ({}), onChange: () => PairMessage.CheckedTime() },
    fleet: { ...fleetQuery, onChange: () => PairMessage.ReceivedFleet() },
  },
})
  .make({
    init: () => ({
      before: null,
      paired: null,
      pairing: Pairing.Idle(),
      settings: { purpose: null, repositories: true, sessions: null },
    }),
    subscriptions: ({ model }) => [
      model.pairing._tag === "Active" &&
        Subscription.make(
          "expiry",
          DateTime.toEpochMillis(model.pairing.offer.expiresAt),
          (expiresAt) =>
            Stream.fromEffect(
              Clock.currentTimeMillis.pipe(
                Effect.flatMap((now) => Effect.sleep(Math.max(0, expiresAt - now))),
                Effect.as(PairMessage.ExpiredCode({ expiresAt })),
              ),
            ),
        ),
    ],
    update: {
      ReceivedFleet: ($) => {
        const fleet = currentFleet($.queries.fleet);

        if (!fleet) {
          return $.model;
        }

        const { before, paired } = $.model;

        if (before === null) {
          return $.evolve({
            before: fleet.machines.map(({ id, pairedAt }) => ({ id, pairedAt })),
          });
        }

        const id = awaitedMachine(before, fleet.machines, $.props.route.search.machine)?.id ?? null;

        if (id === paired) {
          return $.model;
        }

        return id === null
          ? $.evolve({ paired: null })
          : $.evolve({ paired: id, pairing: Pairing.Idle() }).run(
              HtmlCommand.focus(openMachine, () => Component.noop),
            );
      },
      RequestedCode: ($) => {
        const { purpose, repositories, sessions } = $.model.settings;

        const target =
          $.props.route.search.machine ??
          (sessions === null ? null : { purpose, features: { repositories, sessions } });

        if (target === null) {
          return $.model;
        }

        return $.evolve({
          pairing: $.model.pairing._tag === "Failed" ? Pairing.Idle() : $.model.pairing,
        }).run(CreateOffer.make({ target }));
      },
      ChosePurpose: ($, { purpose }) =>
        $.evolve({
          settings: {
            ...$.model.settings,
            purpose,
            repositories: purpose === null || purpose === "development",
          },
          pairing: withChangedSettings($.model.pairing),
        }),
      SwitchedFeature: ($, { feature, enabled }) =>
        $.evolve({
          settings: { ...$.model.settings, [feature]: enabled },
          pairing: withChangedSettings($.model.pairing),
        }),
      CreatedCode: ($, { offer }) =>
        $.model.paired === null ? $.evolve({ pairing: Pairing.Active({ offer }) }) : $.model,
      FailedCreation: ($, { message }) => $.evolve({ pairing: Pairing.Failed({ message }) }),
      CheckedTime: ($) => {
        const { pairing } = $.model;
        const { now } = $.queries;

        return pairing._tag === "Active" &&
          AsyncResult.isSuccess(now) &&
          now.value >= DateTime.toEpochMillis(pairing.offer.expiresAt)
          ? $.evolve({ pairing: Pairing.Expired() })
          : $.model;
      },
      ExpiredCode: ($, { expiresAt }) =>
        $.model.pairing._tag === "Active" &&
        DateTime.toEpochMillis($.model.pairing.offer.expiresAt) === expiresAt
          ? $.evolve({ pairing: Pairing.Expired() })
          : $.model,
    },
    head: ({ props, queries }) => {
      const known = currentFleet(queries.fleet)?.machines.find(
        ({ id }) => id === props.route.search.machine,
      );

      return known === undefined
        ? []
        : [Head.title(`Pair ${machineLabel(known)} again · FleetFrog`)];
    },
    view: (h, model) => {
      const fleet = currentFleet(h.queries.fleet);
      const again = h.props.route.search.machine;
      const known = fleet?.machines.find(({ id }) => id === again);

      if (fleet === null) {
        return waitingForHub(h, h.queries.fleet, "page", "Hub");
      }

      if (again !== undefined && known === undefined) {
        return unpairedMachine(h);
      }

      const machine = fleet.machines.find((item) => item.id === model.paired);
      const adding = known === undefined && machine === undefined;
      const macApp = adding ? macAppDownload(fleet.hubVersion) : null;

      return h.div
        .class("@container mx-auto w-full max-w-repositories space-y-5 wrap-anywhere")
        .children(
          h.h2
            .attrs({ tabindex: "-1", autofocus: "" })
            .class("text-2xl font-semibold tracking-tight")
            .children(known === undefined ? "Add a machine" : `Pair ${machineLabel(known)} again`),
          adding &&
            fleet.machines.length > 0 &&
            h.p
              .class("text-ink-muted")
              .children("Already in Fleet? Use Pair again to keep your settings and history."),
          macApp !== null && macSetup(h, macApp),
          macApp !== null &&
            h.div
              .class("flex flex-wrap items-baseline gap-x-3 gap-y-1")
              .children(
                h.h3.class("text-lg font-semibold").children("Command line"),
                h.p.class("text-sm text-ink-muted").children("Linux, Windows or macOS"),
              ),
          known !== undefined &&
            machine === undefined &&
            h.p
              .class("text-ink-muted")
              .children(`${machineLabel(known)} keeps its name, settings and history.`),
          h.div
            .class(
              "grid grid-cols-1 items-start gap-5 @min-[56rem]:gap-8",
              adding && "@min-[56rem]:grid-cols-2",
            )
            .children(
              adding &&
                NewMachineFields(h, {
                  settings: model.settings,
                  disabled: h.isRunning(CreateOffer),
                  onChoosePurpose: (purpose) => PairMessage.ChosePurpose({ purpose }),
                  onSwitch: (feature, enabled) => PairMessage.SwitchedFeature({ feature, enabled }),
                }),
              h.div
                .attrs({ [holdsPage]: machine === undefined ? "" : undefined })
                .class(
                  "min-w-0 space-y-4 rounded-xl border border-line bg-surface p-5 max-xs:p-3 [&>p]:max-w-[72ch]",
                )
                .children(
                  machine === undefined
                    ? instructions(
                        h,
                        model.pairing,
                        fleet.hubVersion,
                        known,
                        known?.features ?? model.settings,
                      )
                    : null,
                  h.p
                    .attr("role", "status")
                    .class(machine === undefined ? "text-ink-muted" : "")
                    .children(
                      machine === undefined
                        ? pairingStatus(model.pairing)
                        : pairedStatus(h, machine),
                    ),
                  machine !== undefined &&
                    h.a
                      .ref(openMachine)
                      .attr("href", AppRoute.Machine.href({ params: { machineId: machine.id } }))
                      .class(
                        "inline-flex min-h-9 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-ink hover:bg-accent-hover",
                      )
                      .children("Open " + machineLabel(machine)),
                ),
            ),
        );
    },
  })
  .pipe(Component.provide(Layer.merge(CreateOffer.layer, Now.layer)));
