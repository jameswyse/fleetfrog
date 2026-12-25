import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { ArrowDown, ArrowUp } from "lucide";

import { Icon } from "#/ui/Icon.ts";
import { Count } from "@fleetfrog/protocol/domain/count";

import { toolClass } from "./toolClass.ts";

const Prompt = Schema.Struct({
  ordinal: Count,
  number: Schema.NullOr(Count),
  text: Schema.String,
});

const Message = UiSchema.TaggedEnum({ Stepped: { at: Count } });

const whole = new Intl.NumberFormat();

export const PromptSteps = Html.component({
  name: "PromptSteps",
  props: Schema.Struct({
    prompts: Schema.Array(Prompt),
    current: Schema.NullOr(Count),
  }),
  model: Schema.Struct({ steppedTo: Schema.NullOr(Count) }),
  message: Message,
  events: UiSchema.TaggedEnum({ Opened: { at: Count } }),
}).make({
  init: () => ({ steppedTo: null }),
  update: {
    Stepped: ($, { at }) => $.evolve({ steppedTo: at }).emit({ _tag: "Opened", at }),
  },
  view: (h, { steppedTo }) => {
    const { prompts, current } = h.props;

    const step = (label: string, prompt: typeof Prompt.Type | undefined, icon: typeof ArrowUp) => {
      const button = h.button
        .key(label)
        .attrs({
          type: "button",
          "aria-label": label,
          title: label,
          "aria-disabled": prompt === undefined ? "true" : undefined,
        })
        .class(toolClass)
        .children(Icon(h, icon, "size-4.5"));

      return prompt === undefined
        ? button
        : button.on("click", Message.Stepped({ at: prompt.ordinal }));
    };

    const reached =
      steppedTo === current ? prompts.find(({ ordinal }) => ordinal === steppedTo) : undefined;

    return h.div.class("flex shrink-0").children(
      step(
        "Your previous prompt",
        prompts.findLast(({ ordinal }) => current !== null && ordinal < current),
        ArrowUp,
      ),
      step(
        "Your next prompt",
        prompts.find(({ ordinal }) => current === null || ordinal > current),
        ArrowDown,
      ),
      h.p
        .key("announced")
        .attr("role", "status")
        .class("sr-only")
        .children(
          reached ? `Prompt ${whole.format(reached.number ?? 0)}: ${reached.text.trim()}` : "",
        ),
    );
  },
});
