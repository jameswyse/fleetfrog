import temml from "temml";

import "temml/dist/Temml-Local.css";

export function renderMath(
  element: HTMLElement,
  { expression, display }: { readonly expression: string; readonly display: boolean },
) {
  temml.render(expression, element, {
    displayMode: display,
    annotate: true,
    throwOnError: true,
    trust: false,
    maxExpand: 500,
    maxSize: [20, 20],
  });
}
