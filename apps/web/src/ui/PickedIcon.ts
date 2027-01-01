import { Schema } from "effect";
import { UiSchema } from "effect/ui";
import { Html } from "effect/ui/html";
import { Box, File, Folder } from "lucide";

import { isDeviceName } from "@fleetfrog/protocol/domain/iconCatalogue";
import { IconName } from "@fleetfrog/protocol/domain/machineIcon";
import { pictureInIcon } from "@fleetfrog/protocol/library/libraryIcon";
import { libraryIconsPath } from "@fleetfrog/protocol/library/libraryItem";

import { Icon } from "./Icon.ts";
import { LucideSymbol } from "./machineIcons/MachineIcon.ts";

export function pictureAddress(icon: string) {
  const sha256 = pictureInIcon(icon);

  if (sha256 !== null) {
    return `${libraryIconsPath}/${sha256}`;
  }

  return icon.startsWith("data:") ? icon : null;
}

export function namedChoice(icon: string | null) {
  if (icon === null || pictureAddress(icon) !== null) {
    return null;
  }

  if (icon.startsWith("device:")) {
    const name = icon.slice(7);

    return isDeviceName(name) ? ({ _tag: "Device", name } as const) : null;
  }

  if (icon.startsWith("logo:")) {
    const name = icon.slice(5);

    return Schema.is(IconName)(name) ? ({ _tag: "Logo", name } as const) : null;
  }

  return { _tag: "Symbol", name: icon } as const;
}

const fallbacks = { group: Folder, project: Box, file: File };

const Message = UiSchema.TaggedEnum({ Failed: {} });

const LogoImage = Html.component({
  name: "LogoImage",
  props: Schema.Struct({
    name: Schema.String,
    className: Schema.String,
    fallback: Schema.Literals(["group", "project", "file"]),
  }),
  model: Schema.Boolean,
  message: Message,
}).make({
  init: () => false,
  update: () => true,
  view: (h, failed) => {
    const { name, className, fallback } = h.props;

    return failed
      ? Icon(h, fallbacks[fallback], className)
      : h.img
          .attrs({ src: "/icons/logos/" + name + ".svg", alt: "", draggable: "false" })
          .class("shrink-0 rounded-[20%] bg-logo-tile object-contain p-px " + className)
          .on("error", Message.Failed());
  },
});

export function PickedIcon<M>(
  h: Html.H<M>,
  options: {
    key: string;
    icon: string | null;
    fallback: keyof typeof fallbacks;
    className: string;
  },
) {
  const { key, icon, fallback, className } = options;

  const picture = icon && pictureAddress(icon);

  if (picture) {
    return h.img
      .attrs({ src: picture, alt: "", draggable: "false" })
      .class("shrink-0 rounded-sm object-contain " + className);
  }

  const choice = namedChoice(icon);

  if (!choice) {
    return Icon(h, fallbacks[fallback], className);
  }

  if (choice._tag === "Symbol") {
    return LucideSymbol(h, { key, name: choice.name, className });
  }

  if (choice._tag === "Logo") {
    return LogoImage(h, {
      key: key + "-" + choice.name,
      props: { name: choice.name, className, fallback },
    });
  }

  return h.img
    .attrs({
      src: "/icons/devices/" + choice.name + ".svg",
      alt: "",
      draggable: "false",
    })
    .class("shrink-0 object-contain " + className);
}
