import { Context } from "effect";

export const updateScreen = "data-update-screen";
export const holdsPage = "data-holds-page";

const openWork = `[${holdsPage}], [role="dialog"]:not([inert], [data-toast-root], [${updateScreen}]), [role="alertdialog"]:not([inert])`;

const textField =
  "textarea, input:not(nav input[type=search], [type=checkbox], [type=radio], [type=range], [type=hidden])";

type TextField = HTMLInputElement | HTMLTextAreaElement;

function isInAddress({ type, value }: TextField, { search }: Location) {
  return type === "search" && [...new URLSearchParams(search).values()].includes(value);
}

export function isEditing(page: Document) {
  return (
    page.querySelector(openWork) !== null ||
    [...page.querySelectorAll<TextField>(textField)].some(
      (field) => field.value !== "" && !isInAddress(field, page.location),
    )
  );
}

export const IsTyping = Context.Reference<() => boolean>("web/IsTyping", {
  defaultValue: () => () =>
    document.activeElement?.matches(`:is(${textField}):not([type=search])`) ?? false,
});
