import { checkFacet, dateFacet, searchFacet } from "../overview/facetFields.ts";
import { FilterMenu } from "../overview/overviewMenus.ts";
import { noFacets } from "./libraryView.ts";

import type { Renderer } from "effect/ui";
import type { Html } from "effect/ui/html";

import type { FacetPatch, LibraryCounted, LibrarySearch } from "./libraryView.ts";

export function libraryFilterMenu<M>(
  h: Html.H<M>,
  options: {
    readonly active: number;
    readonly search: LibrarySearch;
    readonly counts: LibraryCounted;
    readonly open: boolean;
    readonly find: string;
    readonly triggerRef: Renderer.Ref<HTMLButtonElement>;
    readonly onOpenChange: (open: boolean) => M;
    readonly onFind: (find: string) => M;
    readonly onChange: (patch: FacetPatch) => M;
  },
) {
  const { active, search, counts, open, find, triggerRef, onOpenChange, onFind, onChange } =
    options;

  return FilterMenu(h, {
    active,
    triggerRef,
    open,
    onOpenChange,
    onClear: onChange(noFacets),
    content: [
      searchFacet(h, {
        noun: "project",
        legend: "Projects",
        options: counts.projects,
        active: search.projects,
        find,
        onFind,
        onChange: (projects) => onChange({ projects }),
      }),
      checkFacet(h, {
        legend: "Machines",
        options: counts.machines,
        active: search.machines,
        onChange: (machines) => onChange({ machines }),
      }),
      dateFacet(h, { id: "library-period", legend: "Saved", dates: search, onChange }),
    ],
  });
}
