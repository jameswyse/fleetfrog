import { Redacted, Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { CopyButton } from "#/ui/CopyButton.ts";
import { TextField } from "#/ui/TextField.ts";
import { GithubPath } from "@fleetfrog/protocol/domain/github";

const Message = UiSchema.TaggedEnum({
  ChangedUrl: { url: Schema.Redacted(Schema.String) },
});

function commandFor(path: string, url: string) {
  const address = url.trim();

  const destination = address.replace(
    /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)/u,
    "",
  );

  if (destination === address || !Schema.is(GithubPath)(destination)) {
    return null;
  }

  return destination.split("/")[0]?.toLowerCase() === path.split("/")[0]?.toLowerCase()
    ? null
    : `git remote set-url origin ${address}`;
}

export const TransferredRepository = Html.component({
  name: "TransferredRepository",
  props: Schema.Struct({ path: GithubPath }),
  model: Schema.Struct({ url: Schema.Redacted(Schema.String) }),
  message: Message,
}).make({
  init: () => ({ url: Redacted.make("") }),
  update: {
    ChangedUrl: ($, { url }) => $.evolve({ url }),
  },
  view: (h, { url }) => {
    const { path } = h.props;
    const value = Redacted.value(url);
    const command = commandFor(path, value);

    return h.details.class("text-sm wrap-anywhere").children(
      h.summary
        .class("cursor-pointer py-1")
        .children(
          h.strong.class("font-medium").children(path),
          " changed owners. ",
          h.span.class("underline").children("Update origin to see pull requests"),
        ),
      h.div.class("mt-2 mb-1 max-w-2xl space-y-3 text-ink").children(
        h.p.children(
          "Check the new owner of ",
          h.a
            .attrs({ href: `https://github.com/${path}`, target: "_blank", rel: "noreferrer" })
            .class("underline")
            .children(path, " on GitHub"),
          ", then copy the clone URL from Code.",
        ),
        TextField(h, {
          name: "clone-url",
          label: "New clone URL",
          element: h.input.attrs({
            autocomplete: "off",
            autocapitalize: "none",
            spellcheck: "false",
            "data-personal": "",
          }),
          value,
          error:
            value && !command
              ? "Paste the new owner's HTTPS or SSH clone URL from GitHub."
              : undefined,
          onUpdate: (text) => Message.ChangedUrl({ url: Redacted.make(text) }),
        }),
        command &&
          h.div.class("space-y-2").children(
            h.p.children(`Run this in each clone of ${path}.`),
            h.div.class("flex flex-wrap items-center gap-2").children(
              h.code
                .class("min-w-0 select-all text-xs")
                .attr("data-personal", "")
                .children(command),
              CopyButton(h, {
                key: "copy",
                props: {
                  label: "Copy command",
                  context: `for ${path}`,
                  tone: "secondary",
                  text: Redacted.make(command),
                  whenCopied: "Command copied",
                  whenRefused: "Select the command to copy it.",
                },
              }),
            ),
          ),
        h.p.children(
          "After FleetFrog rescans, use Edit repo in each linked project to select the new GitHub path.",
        ),
      ),
    );
  },
});
