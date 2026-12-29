import { Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html, HtmlCommand } from "effect/ui/html";
import { Ellipsis, Play, RotateCw, Square } from "lucide";

import { Hub } from "#/rpc/Hub.ts";
import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { Icon } from "#/ui/Icon.ts";
import { Menu } from "#/ui/Menu.ts";
import { MenuItem } from "#/ui/MenuItem.ts";
import {
  affected,
  ContainerControl,
  ContainerMember,
} from "@fleetfrog/protocol/domain/containerControl";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

import type { ContainerAction } from "@fleetfrog/protocol/domain/containerControl";

const triggerRef = Html.ref("Project actions", "button");
const focusTrigger = HtmlCommand.focus(triggerRef, () => Component.noop);
const labels = { start: "Start", restart: "Restart", stop: "Stop" };

const projectAction = (action: ContainerAction, count: number) =>
  labels[action] + " " + String(count) + (count === 1 ? " container" : " containers");

const icons = { start: Play, restart: RotateCw, stop: Square };
const past = { start: "Started", restart: "Restarted", stop: "Stopped" };

export const Request = Schema.Struct({
  ...ContainerControl.fields,
  expected: Schema.Array(ContainerMember),
});

const Events = UiSchema.TaggedEnum({ Submitted: { request: Request } });
export const controlResult = { status: Schema.String, problem: Schema.NullOr(Schema.String) };

const Message = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  Selected: { request: Request },
  Confirmed: {},
  Closed: {},
});

export class Control extends Command.Service<Control>()("web/ControlContainers", {
  args: Request.fields,
  group: ["machine", "container", "composeProject"],
  success: Schema.Struct(controlResult),
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) => (request) =>
        hub
          .write((client) => client.ControlContainers(request), {
            task: request.action + " containers",
          })
          .pipe(
            Effect.match({
              onSuccess: ({ changed, problem }) => ({
                status: changed.length ? past[request.action] + " " + changed.join(", ") + "." : "",
                problem,
              }),
              onFailure: ({ message }) => ({ status: "", problem: message }),
            }),
          ),
    ),
  );
}

export const ContainerControls = Html.component({
  name: "ContainerControls",
  props: Schema.Struct({
    machine: MachineId,
    machineName: Schema.String,
    project: Schema.NullOr(Schema.String),
    members: Schema.NonEmptyArray(ContainerMember),
    pending: Schema.Boolean,
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    review: Schema.NullOr(Request),
  }),
  message: Message,
  events: Events,
}).make({
  init: () => ({ open: false, review: null }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open }),
    Selected: ($, { request }) =>
      request.composeProject
        ? $.evolve({ open: false, review: request })
        : $.emit(Events.Submitted({ request })),
    Closed: ($) => $.evolve({ review: null }).run(focusTrigger),
    Confirmed: ($) =>
      $.model.review
        ? $.evolve({ review: null })
            .run(focusTrigger)
            .emit(Events.Submitted({ request: $.model.review }))
        : $.model,
  },
  view: (h, { open, review }) => {
    const { machine, machineName, project, members } = h.props;
    const busy = h.props.pending;

    const choices = (["start", "restart", "stop"] as const).map((action) => {
      const count = members.filter((m) => affected(action, m)).length;

      if (!count) {
        return null;
      }

      const request = {
        machine,
        action,
        expected: members,
        ...(project ? { composeProject: project } : { container: members[0].id }),
      };

      const selected = Message.Selected({ request });

      return project
        ? MenuItem(h, icons[action], projectAction(action, count), selected, { busy })
        : Button(h, {
            disabled: busy,
            focusableWhenDisabled: true,
            onPress: selected,
            className: "pointer-coarse:min-h-11",
          })
            .key(action === "restart" ? "restart" : "toggle")
            .children(Icon(h, icons[action]), labels[action]);
    });

    const selected = review?.expected.filter((m) => affected(review.action, m)) ?? [];

    return h.div.class("text-sm font-normal").children(
      project
        ? h.div.class("absolute end-1 top-1").children(
            Menu(h, {
              key: "project",
              triggerRef,
              label: "Actions for " + project + " on " + machineName,
              open,
              onOpenChange: (next) => Message.Toggled({ open: next }),
              triggerClass:
                "grid size-8 place-items-center rounded-md hover:bg-surface aria-expanded:bg-surface",
              trigger: [Icon(h, Ellipsis)],
              content: [
                h.p
                  .class("px-3 py-2 text-xs text-ink-muted wrap-anywhere")
                  .children(project, " · ", machineName),
                ...choices,
              ],
            }),
          )
        : h.div.class("flex flex-wrap gap-2").children(choices),
      busy &&
        h.div
          .attr("role", "status")
          .class(project ? "px-3 py-2" : "mt-2")
          .children("Working…"),
      project &&
        review &&
        Dialog(h, {
          key: "confirm",
          open: true,
          title: labels[review.action] + " " + project + "?",
          subject: machineName,
          placement: "side",
          onClose: Message.Closed(),
          content: [
            h.ul
              .class("divide-y divide-line")
              .children(selected.map((m) => h.li.class("py-3 wrap-anywhere").children(m.name))),
            h.div
              .class("mt-4 flex justify-end gap-2")
              .children(
                Button(h, { onPress: Message.Closed() }).children("Cancel"),
                Button(h, { tone: "primary", onPress: Message.Confirmed() }).children(
                  projectAction(review.action, selected.length),
                ),
              ),
          ],
        }),
    );
  },
});
