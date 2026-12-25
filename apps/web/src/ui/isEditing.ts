const openDialog =
  '[role="dialog"]:not([inert], [data-toast-root]), [role="alertdialog"]:not([inert])';

const textField =
  "textarea, input:not(nav input[type=search], [type=checkbox], [type=radio], [type=range], [type=hidden])";

export function isEditing(page: ParentNode) {
  return (
    page.querySelector(openDialog) !== null ||
    [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(textField)].some(
      (field) => field.value !== "",
    )
  );
}
