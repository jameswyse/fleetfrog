export function openAround(found: Element) {
  let closed = found.closest("details:not([open])");

  while (closed !== null) {
    closed.setAttribute("open", "");
    closed = closed.closest("details:not([open])");
  }
}
