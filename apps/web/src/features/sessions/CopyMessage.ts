import { Array, Effect, Schema } from "effect";
import { Command, Component, UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";

import { OwnerClient } from "#/rpc/OwnerClient.ts";
import { copyIconButton, copyFinished, CopyOutcome, forgetCopy } from "#/ui/CopyIconButton.ts";
import { copyText } from "#/ui/copyText.ts";
import { Count } from "@fleetfrog/protocol/domain/count";
import { SessionId, windowSize } from "@fleetfrog/protocol/domain/history";

const message = {
  owner: Schema.String,
  session: SessionId,
  ordinal: Count,
  text: Schema.String,
  length: Count,
};

const Message = UiSchema.TaggedEnum({ Pressed: {}, Finished: { outcome: CopyOutcome } });

const windowsAtOnce = 4;

class CopyWhole extends Command.Service<CopyWhole>()("Sessions/copyWhole", {
  args: message,
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const api = yield* OwnerClient;
      const context = yield* Effect.context();

      return ({ owner, session, ordinal, text, length }) => {
        const whole = Effect.forEach(
          Array.range(1, Math.ceil(length / windowSize) - 1),
          (window) =>
            api.request(owner, (client) =>
              client("Event", { session, ordinal, offset: window * windowSize }),
            ),
          { concurrency: windowsAtOnce },
        ).pipe(Effect.map((windows) => text + windows.map(({ body }) => body).join("")));

        return copyText(
          length <= windowSize ? text : () => Effect.runPromiseWith(context)(whole),
        ).pipe(Effect.map((copied) => Message.Finished({ outcome: copyFinished({ copied }) })));
      };
    }),
  );
}

export const CopyMessage = Html.component({
  name: "CopyMessage",
  props: Schema.Struct({ ...message, label: Schema.String }),
  model: Schema.Struct({ outcome: CopyOutcome }),
  message: Message,
})
  .make({
    init: () => ({ outcome: "idle" }),
    update: {
      Pressed: ($) => {
        const { label: _, ...copied } = $.props;

        return $.run(CopyWhole.make(copied));
      },
      Finished: ($, { outcome }) =>
        outcome === "idle"
          ? $.evolve({ outcome })
          : $.evolve({ outcome }).run(forgetCopy(Message.Finished({ outcome: "idle" }))),
    },
    view: (h, { outcome }) =>
      copyIconButton(h, { label: h.props.label, outcome, onPress: Message.Pressed() }),
  })
  .pipe(Component.provide(CopyWhole.layer));
