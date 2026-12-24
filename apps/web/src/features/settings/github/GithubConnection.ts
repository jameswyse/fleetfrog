import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { TriangleAlert } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Icon } from "#/ui/Icon.ts";
import { plural } from "#/ui/plural.ts";
import { RelativeTime } from "#/ui/RelativeTime.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { GithubStatus } from "@fleetfrog/protocol/domain/github";

import { ShortList } from "../../repositories/panel/ShortList.ts";
import { DisconnectGithubDialog } from "./DisconnectGithubDialog.ts";

const Message = UiSchema.TaggedEnum({ PressedDisconnect: {}, ClosedDisconnect: {} });

export const GithubConnection = Html.component({
  name: "GithubConnection",
  props: Schema.Struct({ status: GithubStatus }),
  model: Schema.Struct({ disconnecting: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ disconnecting: false }),
  update: {
    PressedDisconnect: ($) => $.evolve({ disconnecting: true }),
    ClosedDisconnect: ($) => $.evolve({ disconnecting: false }),
  },
  view: (h, { disconnecting }) => {
    const { login, checkedAt, failure, unreadable, onlyOwn } = h.props.status;

    const lastRead =
      checkedAt === null
        ? failure === null
          ? "Reading pull requests…"
          : "Nothing read yet"
        : h.span.children(
            "Last read ",
            RelativeTime(h, { key: "checked", props: { at: checkedAt } }),
          );

    return h.div.children(
      SettingsSection(h, {
        title: "Connection",
        children: [
          h.div
            .attr("role", "status")
            .class("empty:hidden")
            .children(
              failure !== null &&
                h.p
                  .class("flex gap-3 px-5 py-4 text-sm font-medium text-danger")
                  .children(
                    Icon(h, TriangleAlert, "mt-0.5 shrink-0"),
                    h.span.class("min-w-0 wrap-anywhere").children(failure),
                  ),
            ),
          SettingsRow(h, {
            title: `Connected as ${login}`,
            description: lastRead,
            control: Button(h, { onPress: Message.PressedDisconnect() }).children("Disconnect"),
          }),
          unreadable.length > 0 &&
            SettingsRow(h, {
              title: `This token can't read ${plural(unreadable.length, "repository", "repositories")}`,
              description:
                "Give it access on GitHub to include them. Machines still show the pull requests they find.",
              children: [
                ShortList(h, {
                  key: "unreadable",
                  items: unreadable,
                  total: unreadable.length,
                  noun: "repositories",
                  movesFocus: true,
                  render: (name) =>
                    h.li.key(name).class("font-mono text-[13px] wrap-anywhere").children(name),
                }),
              ],
            }),
          onlyOwn > 0 &&
            h.p
              .class("px-5 py-4 text-sm text-ink-muted")
              .children(
                `From ${plural(onlyOwn, "public repository", "public repositories")} where ${login} isn't a collaborator, the hub adds only pull requests ${login} opened.`,
              ),
        ],
      }),
      disconnecting &&
        DisconnectGithubDialog(h, {
          key: "disconnect",
          props: {},
          onEmit: { Closed: () => Message.ClosedDisconnect() },
        }),
    );
  },
});
