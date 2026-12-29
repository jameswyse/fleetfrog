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
  ContainerAction,
  ContainerControl,
  ContainerMember,
  ContainerOutcome,
} from "@fleetfrog/protocol/domain/containerControl";
import { MachineId } from "@fleetfrog/protocol/domain/machine";

const triggerRef = Html.ref("Project actions", "button");
const focusTrigger = HtmlCommand.focus(triggerRef, () => Component.noop);
const labels = { start: "Start", restart: "Restart", stop: "Stop" };

const projectAction = (action: ContainerAction, count: number) =>
  labels[action] + " " + String(count) + (count === 1 ? " container" : " containers");

const icons = { start: Play, restart: RotateCw, stop: Square };
const past = { start: "Started", restart: "Restarted", stop: "Stopped" };

const Request = Schema.Struct({
  ...ContainerControl.fields,
  expected: Schema.Array(ContainerMember),
});

const Message = UiSchema.TaggedEnum({
  Toggled: { open: Schema.Boolean },
  Selected: { request: Request },
  Confirmed: {},
  Closed: {},
  Finished: { action: ContainerAction, result: ContainerOutcome },
});

class Control extends Command.Service<Control>()("web/ControlContainers", {
  args: { request: Request },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.map(
      Hub,
      (hub) =>
        ({ request }) =>
          hub
            .write((client) => client.ControlContainers(request), {
              task: request.action + " containers",
            })
            .pipe(
              Effect.match({
                onSuccess: (result) => Message.Finished({ action: request.action, result }),
                onFailure: ({ message }) =>
                  Message.Finished({
                    action: request.action,
                    result: { changed: [], problem: message },
                  }),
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
  }),
  model: Schema.Struct({
    open: Schema.Boolean,
    review: Schema.NullOr(Request),
    status: Schema.String,
    problem: Schema.NullOr(Schema.String),
  }),
  message: Message,
})
  .make({
    init: () => ({ open: false, review: null, status: "", problem: null }),
    update: {
      Toggled: ($, { open }) => $.evolve({ open }),
      Selected: ($, { request }) =>
        request.composeProject
          ? $.evolve({ open: false, review: request, status: "", problem: null })
          : $.evolve({ status: "Working…", problem: null }).run(Control.make({ request })),
      Closed: ($) => $.evolve({ review: null }).run(focusTrigger),
      Confirmed: ($) =>
        $.model.review
          ? $.evolve({ review: null, status: "Working…", problem: null })
              .run(focusTrigger)
              .run(Control.make({ request: $.model.review }))
          : $.model,
      Finished: ($, { action, result }) =>
        $.evolve({
          status: result.changed.length ? past[action] + " " + result.changed.join(", ") + "." : "",
          problem: result.problem,
        }),
    },
    view: (h, { open, review, status, problem }) => {
      const { machine, machineName, project, members } = h.props;
      const busy = h.isRunning(Control);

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
        h.div
          .attr("role", "status")
          .class("wrap-anywhere", (status || problem) && (project ? "px-3 py-2" : "mt-2"))
          .children(status, problem && h.p.class("text-danger").children(problem)),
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
  })
  .pipe(Component.provide(Control.layer));
