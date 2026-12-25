import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import { User } from "@fleetfrog/protocol/domain/user";

const Message = UiSchema.TaggedEnum({ Opened: {}, Closed: {} });

export const LinkedAccounts = Html.component({
  name: "LinkedAccounts",
  props: Schema.Struct({
    user: User,
    provider: Schema.String,
    outdated: Schema.Boolean,
    passwords: Schema.Boolean,
  }),
  model: Schema.Struct({ open: Schema.Boolean }),
  message: Message,
}).make({
  init: () => ({ open: false }),
  update: {
    Opened: () => ({ open: true }),
    Closed: () => ({ open: false }),
  },
  view: (h, { open }) => {
    const { user, provider, outdated, passwords } = h.props;
    const linked = user.linkedToProvider && !outdated;

    return SettingsSection(h, {
      title: "Linked accounts",
      children: [
        SettingsRow(h, {
          title: provider,
          description: linked
            ? "Linked"
            : outdated
              ? "Linked before its settings changed"
              : "Not linked",
          ...(!linked && {
            control: Button(h, { onPress: Message.Opened() }).children(
              outdated ? "Link again…" : "Link…",
              h.span.class("sr-only").children(` ${provider}`),
            ),
          }),
        }),
        open &&
          Dialog(h, {
            key: "link",
            title: `Link ${provider}`,
            open: true,
            onClose: Message.Closed(),
            content: [
              h.form
                .attrs({ method: "post", action: "/auth/oidc/link", rel: "external" })
                .class("space-y-4 text-sm")
                .children(
                  h.p(
                    `Next, sign in to ${provider}. Your name, email address and picture will then come from there, and it may set your role.`,
                  ),
                  passwords &&
                    user.hasPassword && [
                      h.input.attrs({
                        hidden: "",
                        readonly: "",
                        name: "username",
                        autocomplete: "username",
                        value: user.email,
                      }),
                      TextField(h, {
                        label: "Your FleetFrog password",
                        name: "password",
                        element: h.input.attrs({
                          type: "password",
                          autocomplete: "current-password",
                          required: "",
                        }),
                      }),
                    ],
                  h.div
                    .class("flex flex-wrap justify-end gap-3")
                    .children(
                      Button(h, { onPress: Message.Closed() }).children("Cancel"),
                      Button(h, { tone: "primary", type: "submit" }).children(
                        `Continue to ${provider}`,
                      ),
                    ),
                ),
            ],
          }),
      ],
    });
  },
});
