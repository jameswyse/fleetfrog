import { DateTime, Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Hub } from "#/rpc/Hub.ts";
import { dateAndTime } from "#/ui/dateFormats.ts";
import { ImageCheck } from "@fleetfrog/protocol/domain/containers";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

const labels = {
  available: "Update available",
  current: "Up to date",
  local: "Built on this machine",
  unverified: "FleetFrog can't check this image for updates.",
  pinned: "Can't check this image. It's pinned by digest.",
  signIn: "FleetFrog can't check images that require registry sign-in.",
  rateLimited: "The registry has limited checks. Try again later.",
  unavailable: "Docker couldn't check this image.",
};

class CheckImages extends Command.Service<CheckImages>()("web/CheckImages", {
  args: { machine: MachineId },
  group: ["machine"],
  success: Schema.NullOr(Schema.String),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ machine }) =>
          hub
            .write((client) => client.CheckContainerUpdates({ machine }), {
              task: "check for image updates",
            })
            .pipe(Effect.catch((error) => Effect.succeed(error.message))),
    ),
  );
}

const Message = UiSchema.TaggedEnum({
  Check: {},
  Requested: { problem: Schema.NullOr(Schema.String) },
});

export const ImageUpdates = Html.component({
  name: "ImageUpdates",
  props: Schema.Struct({
    machine: MachineId,
    name: Schema.String,
    update: Schema.NullOr(ImageCheck),
    checking: Schema.Boolean,
  }),
  model: Schema.Struct({ problem: Schema.NullOr(Schema.String) }),
  message: Message,
})
  .make({
    init: () => ({ problem: null }),
    update: {
      Check: ($) =>
        $.evolve({ problem: null }).run(
          Command.map(CheckImages.make({ machine: $.props.machine }), (problem) =>
            Message.Requested({ problem }),
          ),
        ),
      Requested: ($, { problem }) => $.evolve({ problem }),
    },
    view: (h, { problem }) => {
      const { update, machine, name, checking } = h.props;
      const pending = checking || h.isRunning(CheckImages, { machine });

      return h.div.class("space-y-1").children(
        h.div
          .attr("role", "status")
          .children(
            h.span
              .class("sr-only")
              .children(checking ? "Checking images on " + name : "Image check result on " + name),
            update && h.p.class("font-medium").children(labels[update.status]),
          ),
        update?.managedBy && h.p.children("Updates managed by ", update.managedBy, "."),
        update &&
          h.p
            .class("text-[0.8125rem] text-ink-muted")
            .children("Checked ", dateAndTime.format(DateTime.toDate(update.checkedAt))),
        h.button
          .class(
            "inline-flex min-h-9 items-center text-accent-text hover:underline aria-disabled:text-ink-muted scroll-mt-20 max-md:min-h-11",
          )
          .attr("type", "button")
          .attr("aria-disabled", pending ? "true" : "false")
          .on("click", () => (pending ? undefined : Message.Check()))
          .children(pending ? "Checking images…" : "Check images on " + name),
        problem && h.p.attr("role", "status").children(problem),
      );
    },
  })
  .pipe(Component.provide([CheckImages.layer]));
