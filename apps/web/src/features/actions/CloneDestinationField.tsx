import { ChevronDownIcon } from "lucide-react";

import type { Machine } from "@fleetfrog/protocol/domain/fleet";

import type { DestinationDraft } from "./cloneDestinationDraft.ts";

const pathText = "font-mono text-[13px]";

export function CloneDestinationField({
  id,
  label,
  machine,
  value,
  invalid,
  describedBy,
  onChange,
}: {
  readonly id: string;
  readonly label: string;
  readonly machine: Machine;
  readonly value: DestinationDraft;
  readonly invalid: boolean;
  readonly describedBy: string;
  readonly onChange: (next: DestinationDraft) => void;
}) {
  const roots = machine.discoveryRoots;

  return (
    <fieldset className="min-w-0">
      <legend className="text-ink-muted">{label}</legend>
      <div
        className={`mt-1 flex min-h-9 items-center rounded-md border bg-canvas ps-1 has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-2 has-[input:focus-visible]:outline-accent ${invalid ? "border-danger" : "border-line"}`}
      >
        {roots.length > 1 ? (
          <span className="relative flex max-w-[60%] min-w-0 shrink-0">
            <select
              aria-label="Repository folder"
              aria-describedby={describedBy}
              value={value.root}
              onChange={(event) => onChange({ ...value, root: event.currentTarget.value })}
              className={`max-w-full appearance-none truncate rounded bg-chip py-0.5 ps-1.5 pe-5 text-ink ${pathText} outline-hidden field-sizing-content hover:bg-chip-hover focus-visible:ring-2 focus-visible:ring-accent`}
            >
              {roots.map((root) => (
                <option key={root.path} value={root.path}>
                  {root.path}
                  {root.status === "Missing" || root.status === "NotFolder"
                    ? " (doesn't exist)"
                    : ""}
                </option>
              ))}
            </select>
            <ChevronDownIcon
              aria-hidden="true"
              className="pointer-events-none absolute end-1 top-1/2 size-3.5 -translate-y-1/2 text-ink"
            />
          </span>
        ) : (
          <span
            title={value.root}
            className={`max-w-[60%] shrink-0 truncate rounded bg-chip px-1.5 py-0.5 text-ink ${pathText}`}
          >
            {value.root}
          </span>
        )}
        <span aria-hidden="true" className={`px-0.5 text-ink-muted ${pathText}`}>
          /
        </span>
        <input
          id={id}
          aria-label={`New folder inside ${value.root}`}
          aria-invalid={invalid ? true : undefined}
          aria-describedby={describedBy}
          value={value.name}
          onChange={(event) => onChange({ ...value, name: event.currentTarget.value })}
          autoComplete="off"
          spellCheck={false}
          className={`min-w-0 flex-1 bg-transparent py-1.5 pe-2.5 ${pathText} outline-hidden`}
        />
      </div>
    </fieldset>
  );
}
