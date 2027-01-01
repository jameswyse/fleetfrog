import { Clock, DateTime, Effect, Layer, Redacted, Schema } from "effect";
import { AsyncResult } from "effect/reactivity";
import { Command, Component, Router, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { AppRoute } from "#/app/routes.ts";
import { currentFleet, fleetQuery } from "#/rpc/fleetQuery.ts";
import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { guideLink } from "#/ui/guideLink.ts";
import { holdsPage } from "#/ui/isEditing.ts";
import { FrogMark } from "#/ui/Logo.ts";
import { Now } from "#/ui/RelativeTime.ts";
import { Select } from "#/ui/Select.ts";
import { waitingForHub } from "#/ui/waitingForHub.ts";
import { ApprovalTarget } from "@fleetfrog/protocol/dashboard/rpcs";
import { supports } from "@fleetfrog/protocol/domain/agentFeature";
import { machineLabel } from "@fleetfrog/protocol/domain/fleet";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import { MachineFeature, MachinePurpose } from "@fleetfrog/protocol/domain/machineFeature";
import {
  hasExpired,
  MachineApproval,
  pairingCallback,
  PairingRequest,
} from "@fleetfrog/protocol/pairing/browserPairing";

import { MachineChoices, NewMachineFields } from "../fleet/NewMachineFields.ts";
import { pairedStatus, windowsReports } from "../fleet/PairMachine.ts";
import { nameAmong } from "./nameAmong.ts";

import type { View } from "effect/ui";

import type { Fleet } from "@fleetfrog/protocol/domain/fleet";

export const ConnectMessage = UiSchema.TaggedEnum({
  ReceivedFleet: {},
  ChoseExisting: { existing: Schema.Boolean },
  ChoseMachine: { machine: Schema.NullOr(MachineId) },
  ChosePurpose: { purpose: Schema.NullOr(MachinePurpose) },
  SwitchedFeature: { feature: MachineFeature, enabled: Schema.Boolean },
  Submitted: {},
  Declined: {},
  Approved: { approval: Schema.toType(MachineApproval) },
  Expired: {},
  Failed: { message: Schema.String },
});

export class ApproveMachine extends Command.Service<ApproveMachine>()("ConnectMachine/approve", {
  args: { request: PairingRequest, target: ApprovalTarget },
  success: ConnectMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.map(Hub, (hub) =>
      Effect.fnUntraced(function* ({ request, target }) {
        if (hasExpired(request, yield* Clock.currentTimeMillis)) {
          return ConnectMessage.Expired();
        }

        return yield* hub
          .write((client) => client.ApproveMachine({ challenge: request.challenge, target }), {
            whenLate: "ignore",
          })
          .pipe(
            Effect.match({
              onFailure: ({ message }) => ConnectMessage.Failed({ message }),
              onSuccess: (approval) => ConnectMessage.Approved({ approval }),
            }),
          );
      }),
    ),
  );
}

export const answeredRequest = (
  request: PairingRequest,
  approval: Pick<MachineApproval, "machineId" | "approvedAt"> | null,
) =>
  AppRoute.ConnectMachine({
    search: {
      ...request,
      ...(approval === null
        ? { answer: "declined" }
        : {
            answer: "approved",
            machine: approval.machineId,
            approvedAt: DateTime.toEpochMillis(approval.approvedAt),
          }),
    },
  });

export class AnswerMachine extends Command.Service<AnswerMachine>()("ConnectMachine/answer", {
  args: { request: PairingRequest, approval: Schema.NullOr(Schema.toType(MachineApproval)) },
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Router.Router,
      (router) =>
        ({ request, approval }) =>
          Effect.gen(function* () {
            yield* router.replace(answeredRequest(request, approval));
            window.location.assign(
              pairingCallback(
                request,
                window.location.origin,
                approval === null
                  ? { error: "access_denied" }
                  : { code: Redacted.value(approval.code) },
              ),
            );
          }),
    ),
  );
}

const heading = Html.ref("Add a machine", "h1");
const openMachine = Html.ref("open-machine", "a");
export const focusHeading = HtmlCommand.focus(heading, () => Component.noop);

const Model = Schema.Struct({
  expired: Schema.Boolean,
  paired: Schema.NullOr(MachineId),
  existing: Schema.Boolean,
  machine: Schema.NullOr(MachineId),
  settings: MachineChoices,
  failure: Schema.NullOr(Schema.String),
});

const isMacApp = ({ platform }: PairingRequest) => platform === "mac-app";

function chosenTarget(
  { existing, machine, settings }: typeof Model.Type,
  request: PairingRequest,
): typeof ApprovalTarget.Type | null {
  if (existing && machine === null) {
    return null;
  }

  if (isMacApp(request)) {
    return { platform: "mac-app", machineId: existing ? machine : null };
  }

  if (existing) {
    return machine;
  }

  if (request.platform === "windows") {
    return { purpose: null, features: { repositories: false, sessions: false } };
  }

  const { purpose, repositories, sessions } = settings;

  return sessions === null ? null : { purpose, features: { repositories, sessions } };
}

type H = Html.H<typeof ConnectMessage.Type>;

const declineButton = (h: H) =>
  Button(h, {
    disabled: h.isRunning(ApproveMachine),
    focusableWhenDisabled: true,
    onPress: ConnectMessage.Declined(),
  }).children("Decline");

function approvalForm(
  h: H,
  model: typeof Model.Type,
  {
    name,
    request,
    fleet,
    now,
  }: { name: string; request: PairingRequest; fleet: Fleet; now: number },
) {
  const { existing, machine, settings, failure } = model;
  const busy = h.isRunning(ApproveMachine);
  const windows = request.platform === "windows";
  const mac = isMacApp(request);
  const chosen = fleet.machines.find(({ id }) => id === machine);
  const turnsOff = windows && (chosen?.features.repositories || chosen?.features.sessions);

  const kind = (value: boolean, label: string) =>
    h.label.class("flex min-h-9 items-center gap-2 font-medium").children(
      h.input
        .attrs({ type: "radio", name: "kind" })
        .class("size-4 accent-accent")
        .disabled(busy)
        .checked(existing === value)
        .on("change", ConnectMessage.ChoseExisting({ existing: value })),
      label,
    );

  return h.form
    .attr(holdsPage, "")
    .on("submit", ConnectMessage.Submitted())
    .class("space-y-5")
    .children(
      h.p
        .class("text-pretty")
        .children(
          mac
            ? `${name} will send hardware and usage details to ${new URL(request.hub).host}. ${existing ? "Your choices on this Mac and its existing settings in FleetFrog control what else it shares." : "Your choices on this Mac control what else it shares."}`
            : windows
              ? windowsReports
              : "It will report its hardware and usage to this hub. The permissions chosen on that machine decide what the hub can do there.",
        ),
      h.p
        .class("rounded-lg bg-changes-soft p-3 text-changes")
        .children(
          "Only add it if you just started this on this computer. If someone sent you this link, close the page.",
        ),
      fleet.machines.length > 0 &&
        h.fieldset.children(
          h.legend.class("sr-only").children("New or existing machine"),
          kind(false, "Add it as a new machine"),
          kind(true, "Reconnect a machine that's already in Fleet"),
        ),
      existing
        ? h.div.class("space-y-1.5").children(
            h.label.attr("for", "existing-machine").class("block font-medium").children("Machine"),
            Select(h, {
              element: h.select
                .attrs({
                  id: "existing-machine",
                  required: "",
                  "aria-describedby": "existing-machine-effect",
                })
                .value(machine ?? "")
                .disabled(busy)
                .on("change", ({ value }) =>
                  ConnectMessage.ChoseMachine({
                    machine: fleet.machines.find(({ id }) => id === value)?.id ?? null,
                  }),
                ),
              children: [
                h.option.key("none").attr("value", "").children("Choose a machine"),
                ...fleet.machines.map((option) =>
                  h.option
                    .key(option.id)
                    .attr("value", option.id)
                    .children(nameAmong(option, fleet.machines, now)),
                ),
              ],
            }),
            h.p
              .attr("id", "existing-machine-effect")
              .class("text-ink-muted")
              .children(
                `${name} takes over that machine's name, settings and history.${turnsOff ? " Repos and coding sessions turn off." : ""} If another agent is connected as that machine, it's disconnected.`,
              ),
            !windows &&
              chosen !== undefined &&
              (chosen.features.sessions || !supports(chosen, "sessions")) &&
              h.p.children(
                mac
                  ? `If you share sessions, the account that already gets sessions from ${nameAmong(chosen, fleet.machines, now)} will get this Mac's past and future coding sessions. That account may not be yours. `
                  : `${name} sends this hub its past and future coding sessions, unless you turn that off there first. They go to the account that already gets sessions from ${nameAmong(chosen, fleet.machines, now)}, which may not be yours. `,
                guideLink(
                  h,
                  "Keep sessions on the machine",
                  "sessions.md#keep-sessions-on-a-machine",
                ),
              ),
          )
        : !windows &&
            !mac &&
            NewMachineFields(h, {
              settings,
              disabled: busy,
              onChoosePurpose: (purpose) => ConnectMessage.ChosePurpose({ purpose }),
              onSwitch: (feature, enabled) => ConnectMessage.SwitchedFeature({ feature, enabled }),
            }),
      failure !== null && h.p.attr("role", "alert").class("text-danger").children(failure),
      h.div
        .class("flex flex-wrap gap-3")
        .children(
          Button(h, { type: "submit", tone: "primary", disabled: busy }).children(
            existing
              ? `Reconnect ${chosen === undefined ? "machine" : nameAmong(chosen, fleet.machines, now)}`
              : mac
                ? "Add this Mac"
                : `Add ${name}`,
          ),
          declineButton(h),
        ),
    );
}

export const ConnectMachinePage = Html.component({
  name: "ConnectMachinePage",
  props: Schema.Struct({
    route: AppRoute.subset(["ConnectMachine"]),
    mayAdd: Schema.Boolean,
    origin: Schema.String,
  }),
  model: Model,
  message: ConnectMessage,
  queries: {
    now: { query: Now, args: () => ({}) },
    fleet: { ...fleetQuery, onChange: () => ConnectMessage.ReceivedFleet() },
  },
})
  .make({
    init: ($) =>
      $.set({
        expired: false,
        paired: null,
        existing: false,
        machine: null,
        settings: { purpose: null, repositories: true, sessions: null },
        failure: null,
      }).run(focusHeading),
    update: {
      ReceivedFleet: ($) => {
        const fleet = currentFleet($.queries.fleet);

        if (!fleet) {
          return $.model;
        }

        const { answer, machine, approvedAt } = $.props.route.search;

        if (
          isMacApp($.props.route.search) ||
          $.model.paired !== null ||
          answer !== "approved" ||
          approvedAt === undefined
        ) {
          return $.model;
        }

        const found = fleet.machines.find(
          ({ id, pairedAt }) => id === machine && DateTime.toEpochMillis(pairedAt) >= approvedAt,
        );

        return found === undefined
          ? $.model
          : $.evolve({ paired: found.id }).run(
              HtmlCommand.focus(openMachine, () => Component.noop),
            );
      },
      ChoseExisting: ($, { existing }) => $.evolve({ existing, failure: null }),
      ChoseMachine: ($, { machine }) => $.evolve({ machine, failure: null }),
      ChosePurpose: ($, { purpose }) =>
        $.evolve({
          settings: {
            ...$.model.settings,
            purpose,
            repositories: purpose === null || purpose === "development",
          },
        }),
      SwitchedFeature: ($, { feature, enabled }) =>
        $.evolve({ settings: { ...$.model.settings, [feature]: enabled } }),
      Submitted: ($) => {
        const request = $.props.route.search;
        const target = chosenTarget($.model, request);

        return target === null || request.answer !== undefined
          ? $.model
          : $.evolve({ failure: null }).run(ApproveMachine.make({ request, target }));
      },
      Declined: ($) =>
        $.run(
          AnswerMachine.make({ request: $.props.route.search, approval: null }).pipe(
            Command.asNoop,
          ),
          focusHeading,
        ),
      Approved: ($, { approval }) =>
        $.run(
          AnswerMachine.make({ request: $.props.route.search, approval }).pipe(Command.asNoop),
          focusHeading,
        ),
      Expired: ($) => $.evolve({ expired: true }).run(focusHeading),
      Failed: ($, { message }) => $.evolve({ failure: message }),
    },
    view: (h, model) => {
      const { route, mayAdd, origin } = h.props;
      const { answer, hub } = route.search;
      const mac = isMacApp(route.search);
      const name = route.search.name.trim() || "This machine";
      const fleet = currentFleet(h.queries.fleet);
      const now = AsyncResult.getOrElse(h.queries.now, () => Date.now());

      const page = (title: string, ...content: View.Children<typeof ConnectMessage.Type, never>) =>
        h.main.class("flex min-h-dvh flex-col items-center px-4 py-10").children(
          h.div
            .class("w-full space-y-5 text-sm wrap-anywhere")
            .class(mac ? "mt-8 max-w-[31rem]" : "max-w-xl")
            .children(
              FrogMark(h, mac ? "mx-auto h-auto w-16" : "mx-auto h-auto w-20"),
              h.h1
                .ref(heading)
                .attr("tabindex", "-1")
                .class(
                  "text-center text-2xl font-semibold tracking-tight text-balance outline-none",
                )
                .children(title),
              ...content,
            ),
        );

      const text = (...content: ReadonlyArray<string>) =>
        h.p.class("text-center text-ink-muted text-pretty").children(...content);

      const paired = fleet?.machines.find(({ id }) => id === model.paired);

      if (paired !== undefined) {
        const label = machineLabel(paired);

        return page(
          `${label} is in your fleet`,
          h.p.attr("role", "status").class("text-center").children(pairedStatus(h, paired)),
          h.p.class("text-center").children(
            h.a
              .ref(openMachine)
              .attr("href", AppRoute.Machine.href({ params: { machineId: paired.id } }))
              .class(
                "inline-flex min-h-9 items-center rounded-md bg-accent px-3 text-sm font-medium text-accent-ink hover:bg-accent-hover",
              )
              .children(`Open ${label}`),
          ),
        );
      }

      if (answer === "declined") {
        return page("Request declined", text(`${name} wasn't added. You can close this page.`));
      }

      if (answer === "approved") {
        if (mac) {
          return page("Mac approved", text(`Continue in FleetFrog on ${name}.`));
        }

        return page(
          `${name} is approved`,
          h.p.attr("role", "status").class("text-center").children("Waiting for it to connect…"),
          text(`If this doesn't change, check FleetFrog on ${name}. You can start again there.`),
        );
      }

      if (model.expired || hasExpired(route.search, now)) {
        return page(
          "This request has expired",
          text(`${name} wasn't added. To try again, go back to FleetFrog on ${name}.`),
        );
      }

      if (hub !== origin) {
        return page(
          "Use this hub's other address",
          text(
            `${name} was given a different address for this hub, so it can't be added from here. Go back to FleetFrog on ${name} and use ${origin}.`,
          ),
        );
      }

      if (!mayAdd) {
        return page(
          `Only admins can add ${name}`,
          text("Sign in to this hub as an admin, then start again on that machine."),
          h.div.class("flex justify-center").children(declineButton(h)),
        );
      }

      if (fleet === null) {
        return waitingForHub(h, h.queries.fleet, "page", "Hub");
      }

      return page(
        mac ? "Add this Mac to your fleet?" : `Add ${name} to your fleet?`,
        approvalForm(h, model, { name, request: route.search, fleet, now }),
      );
    },
  })
  .pipe(Component.provide(Layer.mergeAll(ApproveMachine.layer, AnswerMachine.layer, Now.layer)));
