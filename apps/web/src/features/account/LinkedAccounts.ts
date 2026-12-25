import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { Button } from "#/ui/Button.ts";
import { Dialog } from "#/ui/Dialog.ts";
import { SettingsRow, SettingsSection } from "#/ui/SettingsSection.ts";
import { TextField } from "#/ui/TextField.ts";
import { User } from "@fleetfrog/protocol/domain/user";

const Account = Schema.Literals(["Provider", "Tailscale"]);

const Message = UiSchema.TaggedEnum({ Opened: { account: Account }, Closed: {} });

const Props = Schema.Struct({
  user: User,
  passwords: Schema.Boolean,
  provider: Schema.NullOr(Schema.Struct({ name: Schema.String, outdated: Schema.Boolean })),
  tailscale: Schema.NullOr(Schema.Struct({ login: Schema.NullOr(Schema.String) })),
});

function linkButton<M>(
  h: Html.H<M>,
  { name, label, onPress }: { name: string; label: string; onPress: M },
) {
  return Button(h, { onPress }).children(label, h.span.class("sr-only").children(` ${name}`));
}

function providerRow(h: Html.H<typeof Message.Type>, { user, provider }: typeof Props.Type) {
  if (provider === null) {
    return null;
  }

  const { name, outdated } = provider;
  const onPress = Message.Opened({ account: "Provider" });

  if (outdated) {
    return SettingsRow(h, {
      title: name,
      description: "Linked before its settings changed",
      control: linkButton(h, { name, label: "Link again…", onPress }),
    });
  }

  return user.linkedToProvider
    ? SettingsRow(h, { title: name, description: "Linked" })
    : SettingsRow(h, {
        title: name,
        description: "Not linked",
        control: linkButton(h, { name, label: "Link…", onPress }),
      });
}

function tailscaleRow(h: Html.H<typeof Message.Type>, { user, tailscale }: typeof Props.Type) {
  if (tailscale === null) {
    return null;
  }

  const title = "Tailscale";

  if (user.linkedToTailscale) {
    return SettingsRow(h, { title, description: "Linked" });
  }

  return tailscale.login === null
    ? SettingsRow(h, {
        title,
        description: "Not linked. To link it, open the dashboard at its Tailscale address.",
      })
    : SettingsRow(h, {
        title,
        description: "Not linked",
        control: linkButton(h, {
          name: title,
          label: "Link…",
          onPress: Message.Opened({ account: "Tailscale" }),
        }),
      });
}

function describeLink(
  account: typeof Account.Type,
  { provider, tailscale }: typeof Props.Type,
  asksPassword: boolean,
) {
  const providerName = provider?.name ?? "your provider";

  if (account === "Provider") {
    return {
      title: `Link ${providerName}`,
      action: "/auth/oidc/link",
      explanation: `Next, sign in to ${providerName}. Your name, email address and picture will then come from there, and it may set your role.`,
      submit: `Continue to ${providerName}`,
    };
  }

  const effect = `You'll be able to sign in with the Tailscale login ${tailscale?.login ?? ""}.`;

  return {
    title: "Link Tailscale",
    action: "/auth/tailscale/link",
    ...(asksPassword
      ? { explanation: effect, submit: "Link Tailscale" }
      : {
          explanation: `${effect} To confirm it's you, sign in to ${providerName} again.`,
          submit: `Continue to ${providerName}`,
        }),
  };
}

export const LinkedAccounts = Html.component({
  name: "LinkedAccounts",
  props: Props,
  model: Schema.Struct({ linking: Schema.NullOr(Account) }),
  message: Message,
}).make({
  init: () => ({ linking: null }),
  update: {
    Opened: (_, { account }) => ({ linking: account }),
    Closed: () => ({ linking: null }),
  },
  view: (h, { linking }) => {
    const { user, passwords } = h.props;
    const asksPassword = passwords && user.hasPassword;
    const link = linking && describeLink(linking, h.props, asksPassword);

    return SettingsSection(h, {
      title: "Linked accounts",
      children: [
        providerRow(h, h.props),
        tailscaleRow(h, h.props),
        link &&
          Dialog(h, {
            key: "link",
            title: link.title,
            open: true,
            onClose: Message.Closed(),
            content: [
              h.form
                .attrs({ method: "post", action: link.action, rel: "external" })
                .class("space-y-4 text-sm")
                .children(
                  h.p(link.explanation),
                  asksPassword && [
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
                      Button(h, { tone: "primary", type: "submit" }).children(link.submit),
                    ),
                ),
            ],
          }),
      ],
    });
  },
});
