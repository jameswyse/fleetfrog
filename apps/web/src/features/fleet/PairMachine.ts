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
import {
  MachineFeature,
  MachinePurpose,
  suggestedFeatures,
} from "@fleetfrog/protocol/domain/machineFeature";
import { encodePairingString } from "@fleetfrog/protocol/pairing/pairingString";

import { addMachineCommand, isRelease } from "./addMachineCommand.ts";
import { NewMachineFields } from "./NewMachineFields.ts";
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
  args: { machineId: Schema.NullOr(MachineId), settings: NewMachineSettings },
  success: PairMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId, settings }) =>
          hub
            .write(
              (client) =>
                machineId === null
                  ? client.CreatePairingOffer(settings)
                  : client.CreatePairingOfferFor({ machineId }),
              { whenLate: "ignore" },
            )
            .pipe(
              Effect.match({
                onFailure: ({ message }) => PairMessage.FailedCreation({ message }),
                onSuccess: ({ endpoint, code, certificateFingerprint, expiresAt }) => {
                  const host = endpoint._tag === "DashboardHost" ? window.location.hostname : "";

                  const agentUrl =
                    endpoint._tag === "DashboardHost"
                      ? endpoint.scheme + "://" + host + ":" + String(endpoint.port)
                      : endpoint.url;

                  return PairMessage.CreatedCode({
                    offer: {
                      pairingString: Redacted.make(
                        encodePairingString({ agentUrl, code, certificateFingerprint }),
                      ),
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
  settings: NewMachineSettings,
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
      return "This code has expired. Create a new code to pair.";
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

function instructions(
  h: Html.H<typeof PairMessage.Type>,
  pairing: typeof Pairing.Type,
  hubVersion: string,
  known: Machine | undefined,
  features: MachineFeatures,
) {
  const creating = h.isRunning(CreateOffer);
  const name = known === undefined ? "the new machine" : machineLabel(known);
  const released = isRelease(hubVersion);

  const newCode = (tone: "primary" | "secondary") =>
    h.form
      .on("submit", PairMessage.RequestedCode())
      .children(Button(h, { type: "submit", tone, disabled: creating }).children("New code"));

  const steps = [
    h.p(
      released
        ? `Create a code, then run the command it gives you on ${name}${features.repositories ? ", as the user who owns its repositories" : ""}. The command installs the agent, pairs it with this hub and starts it.`
        : `This hub was built from source, so build the agent from the same revision on ${name}. Then create a code and run the command it gives you, which pairs the agent and starts it. If fleetfrog isn't on your PATH, use apps/agent/dist/fleetfrog in its place.`,
    ),
    known !== undefined &&
      features.sessions &&
      (released
        ? h.p.children(
            "The agent sends this hub the machine's Claude Code, Codex and other coding sessions, unless you turn that off first. ",
            guideLink(h, "Keep sessions on the machine", "sessions.md#keep-sessions-on-a-machine"),
          )
        : h.p.children(
            "The agent sends this hub the machine's Claude Code, Codex and other coding sessions, unless you run fleetfrog deny sessions first.",
          )),
    h.p.class("text-ink-muted").children("A code works once and expires in 10 minutes."),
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
            Button(h, { type: "submit", tone: "primary", disabled: creating }).children(
              creating ? "Creating code…" : "Create pairing code",
            ),
          ),
      ];
    case "Outdated":
    case "Expired":
      return [...steps, newCode("primary")];

    case "Active": {
      const { pairingString, expiresAt, tailnet, loopback } = pairing.offer;
      const command = addMachineCommand(hubVersion, Redacted.value(pairingString));

      return [
        ...steps,
        h.div
          .class("rounded-md border border-line bg-canvas p-3")
          .children(h.code.class("block font-mono text-xs break-all select-all").children(command)),
        h.div.class("flex flex-wrap items-center gap-3").children(
          CopyButton(h, {
            key: String(DateTime.toEpochMillis(expiresAt)),
            props: {
              text: Redacted.make(command),
              label: "Copy command",
              tone: "primary",
              whenCopied: "Copied the command",
              whenRefused: "Couldn’t copy. Select the command and copy it yourself.",
            },
          }),
          newCode("secondary"),
          h.span
            .class("text-ink-muted")
            .children("Expires ", RelativeTime(h, { key: "expiry", props: { at: expiresAt } })),
        ),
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

function pairedStatus(h: Html.H<typeof PairMessage.Type>, machine: Machine) {
  return [
    h.span.class("font-semibold").children(machineLabel(machine)),
    machine.connection._tag === "Online"
      ? machine.features.repositories
        ? " is connected. The repositories it finds appear on the Repos page."
        : " is connected."
      : " is paired and connects when its agent starts. If it stays offline, run ~/.local/bin/fleetfrog status on it to see where the agent's log is.",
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
      settings: { purpose: null, features: suggestedFeatures(null) },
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
      RequestedCode: ($) =>
        $.evolve({
          pairing: $.model.pairing._tag === "Failed" ? Pairing.Idle() : $.model.pairing,
        }).run(
          CreateOffer.make({
            machineId: $.props.route.search.machine ?? null,
            settings: $.model.settings,
          }),
        ),
      ChosePurpose: ($, { purpose }) =>
        $.evolve({
          settings: { purpose, features: suggestedFeatures(purpose) },
          pairing: withChangedSettings($.model.pairing),
        }),
      SwitchedFeature: ($, { feature, enabled }) =>
        $.evolve({
          settings: {
            ...$.model.settings,
            features: { ...$.model.settings.features, [feature]: enabled },
          },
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
        return waitingForHub(h, h.queries.fleet, "page");
      }

      if (again !== undefined && known === undefined) {
        return unpairedMachine(h);
      }

      const machine = fleet.machines.find((item) => item.id === model.paired);

      return h.div.class("mx-auto w-full max-w-2xl space-y-5").children(
        h.h2
          .attrs({ tabindex: "-1", autofocus: "" })
          .class("text-2xl font-semibold tracking-tight")
          .children(known === undefined ? "Add a machine" : `Pair ${machineLabel(known)} again`),
        known === undefined &&
          machine === undefined &&
          fleet.machines.length > 0 &&
          h.p
            .class("text-ink-muted")
            .children(
              "If the machine is already in Fleet, open its settings and choose Pair again, so it keeps its name, settings and history.",
            ),
        known !== undefined &&
          machine === undefined &&
          h.p
            .class("text-ink-muted")
            .children(`${machineLabel(known)} keeps its name, settings and history.`),
        known === undefined &&
          machine === undefined &&
          NewMachineFields(h, {
            settings: model.settings,
            disabled: h.isRunning(CreateOffer),
            onChoosePurpose: (purpose) => PairMessage.ChosePurpose({ purpose }),
            onSwitch: (feature, enabled) => PairMessage.SwitchedFeature({ feature, enabled }),
          }),
        h.div
          .attrs({ [holdsPage]: machine === undefined ? "" : undefined })
          .class("space-y-4 rounded-xl border border-line bg-surface p-5")
          .children(
            machine === undefined
              ? instructions(
                  h,
                  model.pairing,
                  fleet.hubVersion,
                  known,
                  known?.features ?? model.settings.features,
                )
              : null,
            h.p
              .attr("role", "status")
              .class(machine === undefined ? "text-ink-muted" : "")
              .children(
                machine === undefined ? pairingStatus(model.pairing) : pairedStatus(h, machine),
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
      );
    },
  })
  .pipe(Component.provide(Layer.merge(CreateOffer.layer, Now.layer)));
