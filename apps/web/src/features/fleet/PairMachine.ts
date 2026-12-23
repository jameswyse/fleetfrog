import { Clock, DateTime, Effect, Layer, Redacted, Schema, Stream } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Head, Subscription, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { canCopy, copyText } from "#/ui/copyText.ts";
import { Now, RelativeTime } from "#/ui/RelativeTime.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { encodePairingString } from "@fleetfrog/protocol/pairing/pairingString";

import { agentInstallCommand } from "./agentInstaller.ts";
import { unpairedMachine } from "./unpairedMachine.ts";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

const openMachine = Html.ref("open-machine", "a");
const Secret = Schema.Redacted(Schema.String);

const Offer = Schema.Struct({
  command: Secret,
  expiresAt: Schema.DateTimeUtc,
  tailnet: Schema.Boolean,
  loopback: Schema.Boolean,
});

const Pairing = UiSchema.TaggedEnum({
  Idle: {},
  Active: { offer: Offer },
  Expired: {},
  Failed: { message: Schema.String },
});

const Target = Schema.Literals(["install", "pair"]);
const Copy = Schema.Struct({ target: Target, success: Schema.Boolean, key: Schema.String });

export const PairMessage = UiSchema.TaggedEnum({
  ReceivedFleet: {},
  RequestedCode: {},
  CreatedCode: { offer: Offer },
  FailedCreation: { message: Schema.String },
  CheckedTime: {},
  ExpiredCode: { expiresAt: Schema.Finite },
  RequestedCopy: { target: Target },
  FinishedCopy: Copy.fields,
});

export class CreateOffer extends Command.Service<CreateOffer>()("web/CreateOffer", {
  args: { machineId: Schema.NullOr(MachineId) },
  success: PairMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machineId }) =>
          hub
            .write((client) =>
              machineId === null
                ? client.CreatePairingOffer()
                : client.CreatePairingOfferFor({ machineId }),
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

                  const invite = encodePairingString({ agentUrl, code, certificateFingerprint });

                  return PairMessage.CreatedCode({
                    offer: {
                      command: Redacted.make("fleetfrog pair " + invite),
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

class CopyCommand extends Command.Service<CopyCommand>()("web/CopyCommand", {
  args: { command: Secret, target: Target, key: Schema.String },
  success: PairMessage,
}) {
  static readonly layer = this.toLayer(({ command, target, key }) =>
    Effect.map(copyText(Redacted.value(command)), (success) =>
      PairMessage.FinishedCopy({ target, key, success }),
    ),
  );
}

const Model = Schema.Struct({
  before: Schema.NullOr(
    Schema.Array(Schema.Struct({ id: MachineId, pairedAt: Schema.DateTimeUtc })),
  ),
  paired: Schema.NullOr(MachineId),
  pairing: Pairing,
  copy: Schema.NullOr(Copy),
});

type Pairings = ReadonlyArray<Pick<Machine, "id" | "pairedAt">>;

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

function copyKey(target: typeof Target.Type, pairing: typeof Pairing.Type, version: string) {
  if (target === "install") {
    return version;
  }

  return pairing._tag === "Active" ? String(DateTime.toEpochMillis(pairing.offer.expiresAt)) : null;
}

function commandBox(h: Html.H<typeof PairMessage.Type>, command: string) {
  return h.div
    .class("rounded-md border border-line bg-canvas p-3")
    .children(h.code.class("block font-mono text-xs break-all select-all").children(command));
}

function instructions(
  h: Html.H<typeof PairMessage.Type>,
  model: typeof Model.Type,
  install: string | null,
  known: Machine | undefined,
) {
  const clipboard = canCopy();
  const { pairing, copy } = model;
  const offer = pairing._tag === "Active" ? pairing.offer : null;
  const expired = pairing._tag === "Expired";
  const creating = h.isRunning(CreateOffer);
  const name = known === undefined ? "the new machine" : machineLabel(known);

  const copyButton = (target: typeof Target.Type) =>
    clipboard &&
    Button(h, {
      tone: target === "pair" ? "primary" : "secondary",
      onPress: PairMessage.RequestedCopy({ target }),
    }).children(
      copy?.target === target && copy.success
        ? "Copied"
        : target === "install"
          ? "Copy install command"
          : "Copy pairing command",
    );

  const failed = (target: typeof Target.Type) =>
    copy?.target === target &&
    !copy.success &&
    h.p
      .attr("role", "alert")
      .class("text-danger")
      .children("Couldn't copy. Select the text and copy it yourself.");

  return [
    h.p("If you built the hub from source, build the agent from the same revision."),
    install !== null &&
      h.p(
        known === undefined
          ? "For a released hub, install the agent on the new machine."
          : `If ${name} doesn't have the agent, install it first.`,
      ),
    install !== null && commandBox(h, install),
    install !== null && copyButton("install"),
    failed("install"),
    h.p(
      `Create a code, then run the pairing command on ${name}. The code works once and expires in 10 minutes.`,
    ),
    !clipboard && h.p.class("text-ink-muted").children("Select the text to copy it."),
    offer === null &&
      !expired &&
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
    offer !== null && !expired && commandBox(h, Redacted.value(offer.command)),
    (offer !== null || expired) &&
      h.div.class("flex flex-wrap items-center gap-3").children(
        !expired && copyButton("pair"),
        h.form.on("submit", PairMessage.RequestedCode()).children(
          Button(h, {
            type: "submit",
            tone: expired ? "primary" : "secondary",
            disabled: creating,
          }).children("New code"),
        ),
        h.span
          .class("text-ink-muted")
          .children(
            expired ? "Expired" : "Expires ",
            offer !== null && RelativeTime(h, { key: "expiry", props: { at: offer.expiresAt } }),
          ),
      ),
    failed("pair"),
    offer?.tailnet &&
      h.p
        .class("text-ink-muted")
        .children("Sign the machine in to the hub's tailnet before running the command."),
    offer?.loopback &&
      h.p
        .class("rounded-md border border-changes/30 bg-changes-soft p-3 text-changes")
        .children(
          "This code uses localhost and only works on the hub's machine. For another machine, open the dashboard at the hub's network address and create a new code.",
        ),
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
    init: () => ({ before: null, paired: null, pairing: Pairing.Idle(), copy: null }),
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

        const { before, paired, copy } = $.model;

        if (before === null) {
          return $.evolve({
            before: fleet.machines.map(({ id, pairedAt }) => ({ id, pairedAt })),
          });
        }

        const id = awaitedMachine(before, fleet.machines, $.props.route.search.machine)?.id ?? null;

        if (id === paired) {
          return copy?.target === "install" && copy.key !== fleet.hubVersion
            ? $.evolve({ copy: null })
            : $.model;
        }

        return id === null
          ? $.evolve({ paired: null })
          : $.evolve({ paired: id, pairing: Pairing.Idle(), copy: null }).run(
              HtmlCommand.focus(openMachine, () => Component.noop),
            );
      },
      RequestedCode: ($) =>
        $.evolve({
          pairing: $.model.pairing._tag === "Failed" ? Pairing.Idle() : $.model.pairing,
          copy: null,
        }).run(CreateOffer.make({ machineId: $.props.route.search.machine ?? null })),
      CreatedCode: ($, { offer }) =>
        $.model.paired === null
          ? $.evolve({ pairing: Pairing.Active({ offer }), copy: null })
          : $.model,
      FailedCreation: ($, { message }) =>
        $.evolve({ pairing: Pairing.Failed({ message }), copy: null }),
      CheckedTime: ($) => {
        const { pairing } = $.model;
        const { now } = $.queries;

        return pairing._tag === "Active" &&
          AsyncResult.isSuccess(now) &&
          now.value >= DateTime.toEpochMillis(pairing.offer.expiresAt)
          ? $.evolve({ pairing: Pairing.Expired(), copy: null })
          : $.model;
      },
      ExpiredCode: ($, { expiresAt }) =>
        $.model.pairing._tag === "Active" &&
        DateTime.toEpochMillis($.model.pairing.offer.expiresAt) === expiresAt
          ? $.evolve({ pairing: Pairing.Expired(), copy: null })
          : $.model,
      RequestedCopy: ($, { target }) => {
        const fleet = currentFleet($.queries.fleet);

        if (!fleet) {
          return $.model;
        }

        const { pairing } = $.model;
        const key = copyKey(target, pairing, fleet.hubVersion);
        const install = agentInstallCommand(fleet.hubVersion);

        const command =
          target === "pair" && pairing._tag === "Active"
            ? pairing.offer.command
            : install && Redacted.make(install);

        return command && key !== null
          ? $.run(CopyCommand.make({ target, command, key }))
          : $.model;
      },
      FinishedCopy: ($, { target, success, key }) => {
        const fleet = currentFleet($.queries.fleet);

        return fleet && key === copyKey(target, $.model.pairing, fleet.hubVersion)
          ? $.evolve({ copy: { target, success, key } })
          : $.model;
      },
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

      if (again !== undefined && fleet === null) {
        return waitingForHub(h, h.queries.fleet, "page");
      }

      if (again !== undefined && known === undefined) {
        return unpairedMachine(h);
      }

      const machine = fleet?.machines.find((item) => item.id === model.paired);
      const waiting = model.pairing._tag === "Active" ? "Waiting for the machine to pair…" : "";

      return h.div.class("mx-auto w-full max-w-2xl space-y-5").children(
        h.h2
          .attrs({ tabindex: "-1", autofocus: "" })
          .class("text-2xl font-semibold tracking-tight")
          .children(known === undefined ? "Add a machine" : `Pair ${machineLabel(known)} again`),
        known === undefined &&
          machine === undefined &&
          fleet !== null &&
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
        h.div.class("space-y-4 rounded-xl border border-line bg-surface p-5").children(
          machine === undefined
            ? instructions(h, model, fleet && agentInstallCommand(fleet.hubVersion), known)
            : null,
          h.p
            .attr("role", "status")
            .class(machine === undefined ? "text-ink-muted" : "")
            .children(
              machine !== undefined &&
                h.span.class("font-semibold").children(machineLabel(machine)),
              machine !== undefined
                ? known === undefined
                  ? " is paired. Its repositories appear on the Repos page after its first scan."
                  : [
                      " is paired again. To connect it, run ",
                      h.code.class("font-mono text-[13px]").children("fleetfrog service install"),
                      " on it.",
                    ]
                : model.pairing._tag === "Expired"
                  ? "This code has expired. Create a new code to pair."
                  : waiting,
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
  .pipe(Component.provide(Layer.mergeAll(CreateOffer.layer, CopyCommand.layer, Now.layer)));
