import { Schema } from "effect";
import { Html } from "effect/ui/html";

import { Avatar as AvatarSource } from "@fleetfrog/protocol/domain/user";

const whitespace = /\s+/u;
const graphemes = new Intl.Segmenter();

function initials(name: string) {
  const words = name.trim().split(whitespace);
  const letters = words.length === 1 ? [words[0]] : [words[0], words.at(-1)];

  return letters
    .map((word) => graphemes.segment(word ?? "").containing(0)?.segment ?? "")
    .join("")
    .toUpperCase();
}

function pictureUrl(avatar: AvatarSource, size: number) {
  return AvatarSource.match(avatar, {
    Uploaded: ({ id }) => `/avatars/${id}`,
    Provider: ({ url }) => url,
    Gravatar: ({ hash }) => `https://gravatar.com/avatar/${hash}?s=${size * 2}&d=404`,
    None: () => null,
  });
}

const sizes = {
  28: "size-7 text-[11.2px]",
  36: "size-9 text-[14.4px]",
  40: "size-10 text-base",
  48: "size-12 text-[19.2px]",
};

export const Avatar = Html.component({
  name: "Avatar",
  props: Schema.Struct({
    displayName: Schema.String,
    avatar: AvatarSource,
    size: Schema.Literals([28, 36, 40, 48]),
    className: Schema.optionalKey(Schema.String),
  }),
  model: Schema.NullOr(Schema.String),
  message: Schema.String,
}).make({
  init: () => null,
  update: (_, url) => url,
  view: (h, failed) => {
    const { size, displayName, avatar, className = "" } = h.props;
    const url = pictureUrl(avatar, size);

    return h.span
      .attr("aria-hidden", "true")
      .class(sizes[size])
      .class(
        "relative inline-grid shrink-0 place-items-center overflow-hidden rounded-full bg-accent-soft font-medium text-accent-text select-none " +
          className,
      )
      .children(
        initials(displayName),
        url !== null &&
          failed !== url &&
          h.img
            .attrs({ src: url, alt: "", referrerpolicy: "no-referrer" })
            .on("error", url)
            .class(
              "absolute inset-0 size-full rounded-full object-cover outline -outline-offset-1 outline-[oklch(0_0_0/0.1)] dark:outline-[oklch(1_0_0/0.1)]",
            ),
      );
  },
});
