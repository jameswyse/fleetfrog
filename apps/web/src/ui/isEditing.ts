const openDialog = '[role="dialog"]:not([inert]), [role="alertdialog"]:not([inert])';
const textField = "textarea, input:not([type=checkbox], [type=radio], [type=range], [type=hidden])";

export function isEditing(page: ParentNode) {
  return (
    page.querySelector(openDialog) !== null ||
    [...page.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(textField)].some(
      (field) => field.value !== "",
    )
  );
}
