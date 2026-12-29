import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { Button, Spinner } from "#/ui/Button.ts";
import { ContainerOutcome } from "@fleetfrog/protocol/domain/containerControl";
import { MachineId } from "@fleetfrog/protocol/domain/machine";
import {
  ServiceReview,
  ServiceSelection,
  ServiceUpdate,
} from "@fleetfrog/protocol/domain/serviceUpdate";

export class ChangeService extends Command.Service<ChangeService>()("web/ChangeService", {
  args: ServiceUpdate.fields,
  group: ["machine"],
  success: ContainerOutcome,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (input) =>
        hub
          .write((client) => client.UpdateService(input), { task: "check or update the service" })
          .pipe(Effect.catch((error) => Effect.succeed({ changed: [], problem: error.message }))),
    ),
  );
}

export const serviceWarning = (action: "update" | "restore") =>
  action === "restore"
    ? "The new version may have changed shared data. Check that the previous version can still use it. Restoring deletes the failed container and cannot undo changes to shared data."
    : "The service will stop briefly. Docker keeps mounted data and deletes files stored only inside the old container.";

export function confirmFiles<M>(
  h: Html.H<M>,
  { checked, toggle }: { checked: boolean; toggle: M },
) {
  return h.label
    .class("flex min-h-11 cursor-pointer items-center gap-3")
    .children(
      h.input
        .attr("type", "checkbox")
        .class("size-4 shrink-0 accent-accent")
        .checked(checked)
        .on("change", toggle),
      "I can update without these files.",
    );
}

const short = (id: string) => id.replace(/^sha256:/, "").slice(0, 12);

export function serviceDetails<M>(
  h: Html.H<M>,
  review: ServiceReview,
  action: "update" | "restore",
) {
  const restore = action === "restore";
  const files = review.files;
  const runtime = files?.runtime;

  const row = (label: string, value: string) =>
    h.div
      .class("flex flex-wrap justify-between gap-x-3 gap-y-1 py-2")
      .children(
        h.dt.class("text-ink-muted").children(label),
        h.dd.class("min-w-0 wrap-anywhere").children(h.bdi.children(value)),
      );

  return h.div
    .class("space-y-2 wrap-anywhere")
    .children(
      h.dl
        .class("divide-y divide-line border-y border-line")
        .children(
          row("Image", review.tag),
          row(
            restore ? "Restore image" : "Image change",
            restore
              ? short(review.previous)
              : short(review.previous) + " → " + short(review.target),
          ),
          !restore &&
            runtime &&
            runtime.count > 0 &&
            row(
              "Also deleted",
              runtime.paths.join(", ") +
                (runtime.count > runtime.paths.length
                  ? " and " + String(runtime.count - runtime.paths.length) + " more"
                  : ""),
            ),
          review.volumes.length > 0 && row("Mounts kept", review.volumes.join(", ")),
          !restore && review.changes.length > 0 && row("New defaults", review.changes.join(", ")),
        ),
      !restore &&
        files &&
        files.count > 0 &&
        h.div
          .class("space-y-1")
          .children(
            h.p
              .class("font-semibold")
              .children(
                files.count === 1
                  ? "This file won't carry over"
                  : String(files.count) + " files won't carry over",
              ),
            h.ul
              .class("text-sm font-mono")
              .children(
                ...files.paths.map((path) =>
                  h.li.children(h.bdi.class("whitespace-pre-wrap").children(path)),
                ),
              ),
            files.count > files.paths.length &&
              h.p.children("And " + String(files.count - files.paths.length) + " more"),
            h.p.children(
              "If Compose added a configuration file or secret, use Compose to update this service instead.",
            ),
          ),
      !restore &&
        review.changes.length > 0 &&
        h.p
          .class("text-ink-muted")
          .children("Settings that match the old defaults will use the new ones."),
      !restore &&
        review.shared.length > 0 &&
        h.p
          .class("text-ink-muted")
          .children(
            "Also using this tag: ",
            h.bdi.children(review.shared.join(", ")),
            ". Only ",
            h.bdi.children(review.name),
            " will restart.",
          ),
    );
}

const title = Html.ref("Service review", "h3");
const trigger = Html.ref("Review image", "button");
const Events = UiSchema.TaggedEnum({ Submitted: { selection: ServiceSelection } });

const Message = UiSchema.TaggedEnum({
  Review: {},
  Check: {},
  Acknowledged: {},
  Cancel: {},
  Confirm: {},
  Received: { result: ContainerOutcome },
});

export const ReviewService = Html.component({
  name: "ReviewService",
  props: Schema.Struct({
    machine: MachineId,
    id: Schema.String,
    restore: Schema.Boolean,
    pending: Schema.Boolean,
  }),
  model: Schema.Struct({
    acknowledged: Schema.Boolean,
    problem: Schema.NullOr(Schema.String),
    review: Schema.NullOr(ServiceReview),
  }),
  events: Events,
  message: Message,
}).make({
  init: ($) =>
    $.set({ problem: null, review: null, acknowledged: false }).run(
      Command.map(
        ChangeService.make({
          machine: $.props.machine,
          request: { action: "inspect", id: $.props.id },
        }),
        (result) => Message.Received({ result }),
      ),
    ),
  update: {
    Check: ($) =>
      $.evolve({ problem: null }).run(
        Command.map(
          ChangeService.make({
            machine: $.props.machine,
            request: { action: "inspect", id: $.props.id },
          }),
          (result) => Message.Received({ result }),
        ),
      ),
    Acknowledged: ($) => $.evolve({ acknowledged: !$.model.acknowledged }),
    Review: ($) =>
      $.evolve({ problem: null }).run(
        Command.map(
          ChangeService.make({
            machine: $.props.machine,
            request: { action: "review", id: $.props.id },
          }),
          (result) => Message.Received({ result }),
        ),
      ),
    Received: ($, { result }) => {
      const next = $.evolve({
        acknowledged: false,
        problem: result.problem,
        review: result.review ?? null,
      });

      return result.review ? next.run(HtmlCommand.focus(title, () => Component.noop)) : next;
    },
    Cancel: ($) => $.evolve({ review: null }).run(HtmlCommand.focus(trigger, () => Component.noop)),
    Confirm: ($) =>
      $.model.review && !$.props.pending && (!$.model.review.files?.count || $.model.acknowledged)
        ? $.evolve({ review: null }).emit(
            Events.Submitted({
              selection: {
                machine: $.props.machine,
                request: { action: $.props.restore ? "restore" : "update", review: $.model.review },
              },
            }),
          )
        : $.model,
  },
  view: (h, { review, problem, acknowledged }) => {
    const { machine, restore, pending } = h.props;
    const busy = h.isRunning(ChangeService, { machine });

    if (busy || pending) {
      return h.p
        .attr("role", "status")
        .class("flex items-center gap-2")
        .children(
          Spinner(h),
          pending
            ? restore
              ? "Restoring the service…"
              : "Updating the service…"
            : "Checking the service…",
        );
    }

    if (problem) {
      return h.div
        .class("space-y-2")
        .children(
          h.p.attr("role", "status").children(problem),
          problem !== "Already up to date" &&
            Button(h, { onPress: Message.Check(), className: "max-md:min-h-11" }).children(
              "Check again",
            ),
        );
    }

    if (!review) {
      return Button(h, { onPress: Message.Review(), className: "max-md:min-h-11 scroll-mt-20" })
        .ref(trigger)
        .children(restore ? "Review recovery" : "Pull image and review");
    }

    return h.section.class("space-y-3").children(
      h.h3
        .ref(title)
        .attr("tabindex", "-1")
        .class("font-semibold scroll-mt-20 outline-none")
        .children(restore ? "Restore the previous version?" : "Update " + review.name + "?"),
      h.p.children(serviceWarning(restore ? "restore" : "update")),
      serviceDetails(h, review, restore ? "restore" : "update"),
      Boolean(review.files?.count) &&
        confirmFiles(h, { checked: acknowledged, toggle: Message.Acknowledged() }),
      h.div.class("flex flex-wrap gap-2").children(
        Button(h, {
          tone: restore ? "danger" : "primary",
          className: "max-md:min-h-11",
          disabled: Boolean(review.files?.count) && !acknowledged,
          onPress: Message.Confirm(),
        }).children(restore ? "Restore previous version" : "Update service"),
        !restore &&
          Button(h, { onPress: Message.Cancel(), className: "max-md:min-h-11" }).children("Cancel"),
      ),
    );
  },
});
