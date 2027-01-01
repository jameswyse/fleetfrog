import { Record } from "effect";
import { Html } from "effect/ui/html";
import { ArrowLeft, Plus, Undo2 } from "lucide";

import { Button } from "#/ui/Button.ts";
import { Checklist } from "#/ui/Checklist.ts";
import { GroupColorPicker } from "#/ui/GroupColorPicker.ts";
import { Icon } from "#/ui/Icon.ts";
import {
  iconPickerBack,
  iconTrigger,
  LazyIconPicker,
  openingIconPicker,
} from "#/ui/LazyIconPicker.ts";
import { SortableRows } from "#/ui/SortableRows.ts";
import { TextField } from "#/ui/TextField.ts";
import { maximumGroupNameLength } from "@fleetfrog/protocol/domain/group";

import { groupIcon } from "./groupIcon.ts";
import { memberArt, memberWords } from "./groupMembers.ts";

import type { Group } from "./groupCommands.ts";
import type { GroupDraft } from "./groupDraft.ts";
import type { GroupMember, MemberKind } from "./groupMembers.ts";

export const groupName = Html.ref("Group name", "input");
export const newGroup = Html.ref("New group", "button");
export const groupRow = Html.ref("Group", "button");

export function GroupPanel<M>(
  h: Html.H<M>,
  options: {
    draft: GroupDraft;
    single?: boolean;
    nameError?: string | undefined;
    members: readonly GroupMember[];
    busy: boolean;
    onChange: (draft: GroupDraft) => M;
    onAdd: M;
    onBack: M;
    onSelect: (id: string) => M;
  } & (
    | { kind: "repository" }
    | {
        kind: Exclude<MemberKind, "repository">;
        picking: boolean;
        onToggleIcons: M;
        onRead: M;
        onError: (message: string) => M;
      }
  ),
) {
  const { draft, kind, members, busy, onChange, single } = options;
  const { groups, selected, deleted, editing, builtIn, search } = draft;
  const group = groups.find((row) => row.id === selected);
  const picking = kind !== "repository" && options.picking;
  const fields = picking ? "hidden" : "flex min-h-0 flex-1 flex-col gap-3";
  const words = memberWords[kind];
  const patch = (changes: Partial<GroupDraft>) => onChange({ ...draft, ...changes });

  const update = (changes: Partial<Group>) =>
    patch({ groups: groups.map((row) => (row.id === selected ? { ...row, ...changes } : row)) });

  const found = members.filter((member) =>
    [member.name, member.art._tag === "Repository" ? member.art.path : ""].some((text) =>
      text.toLowerCase().includes(search.trim().toLowerCase()),
    ),
  );

  const counts = new Map<string, number>();

  for (const id of Object.values(draft.members)) {
    counts.set(id, (counts.get(id) ?? 0) + 1);
  }

  const memberList = () =>
    group &&
    h.fieldset
      .class(
        "min-w-0",
        single
          ? "[&_ul]:max-h-[11.25rem]"
          : "flex min-h-0 flex-1 flex-col short:sm:col-start-2 short:sm:row-span-full",
      )
      .children(
        h.legend
          .class("mb-2 font-medium")
          .children(
            words.title,
            kind === "repository" && ` · ${counts.get(group.id) ?? 0} selected`,
          ),
        members.length === 0
          ? h.p.class("text-ink-muted").children(words.empty)
          : Checklist(h, {
              fill: !single,
              searchLabel: words.search,
              search,
              onSearch: (value) => patch({ search: value }),
              total: members.length,
              emptyText: words.noMatch,
              items: found.map((member) => {
                const current = draft.members[member.id];

                const other = groups.find(
                  (row) => row.id === current && row.id !== selected && !deleted.includes(row.id),
                );

                return {
                  key: member.id,
                  checked: current === selected,
                  disabled: busy,
                  onCheck: (checked) => {
                    const movedFrom = draft.movedFrom ?? {};
                    const target = checked ? group.id : movedFrom[member.id];

                    return patch({
                      ...(kind === "repository" && {
                        movedFrom:
                          checked && current !== undefined
                            ? { ...movedFrom, [member.id]: current }
                            : Record.remove(movedFrom, member.id),
                      }),
                      members:
                        target === undefined
                          ? Record.remove(draft.members, member.id)
                          : { ...draft.members, [member.id]: target },
                    });
                  },
                  content: [
                    memberArt(h, member),
                    h.span
                      .class("min-w-0 flex-1 font-medium wrap-anywhere")
                      .children(
                        member.name,
                        member.art._tag === "Repository" &&
                          h.span
                            .class("block text-xs font-normal text-ink-muted")
                            .children(member.art.path, member.art.pinned && " · Pinned"),
                      ),
                    other &&
                      h.span
                        .class("max-w-[40%] truncate text-xs text-ink-muted")
                        .children(`In ${other.name}`),
                  ],
                };
              }),
            }),
      );

  return h.fieldset
    .disabled(busy)
    .class(
      "min-w-0",
      !single &&
        "grid h-full grid-rows-[minmax(0,1fr)] gap-5 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] short:md:grid-cols-1",
    )
    .children(
      !single &&
        h.div
          .class(
            "min-w-0 space-y-3 overflow-y-auto overscroll-contain",
            editing && "max-md:hidden short:hidden",
          )
          .children(
            Button(h, {
              tone: "quiet",
              onPress: options.onAdd,
              className: "w-full border border-line",
            })
              .ref(newGroup)
              .children(Icon(h, Plus), "New group"),
            groups.length === 0
              ? h.p.class("text-ink-muted").children("No groups yet.")
              : SortableRows(h, {
                  className: "space-y-2",
                  listClass: "space-y-1",
                  rowClass: "min-h-12 gap-1 pe-1 md:has-[[aria-current=true]]:bg-accent-soft",
                  heading: (moving) => [
                    moving !== null &&
                      h.p
                        .class("text-xs text-ink-muted")
                        .children(
                          `Select the handle where ${moving} should go, or use the arrow keys and Enter.`,
                        ),
                  ],
                  onOrder: (order) =>
                    patch({ groups: order.flatMap((id) => groups.filter((row) => row.id === id)) }),
                  rows: groups.map((row) => {
                    const name = row.name.trim() || "New group";
                    const removed = deleted.includes(row.id);

                    return {
                      id: row.id,
                      name,
                      content: removed
                        ? [
                            h.span
                              .class("min-w-0 flex-1 truncate text-ink-muted line-through")
                              .children(name),
                            Button(h, {
                              tone: "quiet",
                              onPress: patch({ deleted: deleted.filter((id) => id !== row.id) }),
                            }).children(Icon(h, Undo2), "Undo"),
                          ]
                        : [
                            h.button
                              .ref(groupRow.at(row.id))
                              .attrs({
                                type: "button",
                                "aria-label": row.id === builtIn?.group.id ? name : "Edit " + name,
                                "aria-current": row.id === selected ? "true" : "false",
                              })
                              .class(
                                "flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-start font-medium hover:bg-fill md:aria-[current=true]:text-accent-text",
                              )
                              .on("click", options.onSelect(row.id))
                              .children(
                                groupIcon(h, row, "size-4").attr("data-color", row.color ?? "none"),
                                h.span.class("min-w-0 flex-1 truncate").children(name),
                                h.span
                                  .class("text-xs font-normal text-ink-muted tabular-nums")
                                  .children(
                                    row.id === builtIn?.group.id
                                      ? builtIn.count
                                      : String(counts.get(row.id) ?? 0),
                                  ),
                              ),
                          ],
                    };
                  }),
                }),
          ),
      h.div
        .class(
          "min-w-0",
          !single &&
            "flex min-h-0 flex-col md:border-s md:border-line md:ps-5 short:md:border-s-0 short:md:ps-0",
          !editing && "max-md:hidden short:hidden",
        )
        .children(
          !single &&
            editing &&
            !picking &&
            Button(h, {
              tone: "quiet",
              onPress: options.onBack,
              className: "-ms-3 mb-3 md:hidden short:md:inline-flex short:mb-1 short:self-start",
            }).children(Icon(h, ArrowLeft), "Back to groups"),
          !group
            ? h.p
                .class("py-6 text-center text-ink-muted")
                .children(
                  groups.length ? "Choose a group to edit." : "Create a group to get started.",
                )
            : group.id === builtIn?.group.id
              ? h.div
                  .class("space-y-2")
                  .children(
                    h.h3.class("font-medium").children(group.name),
                    h.p.class("text-ink-muted").children(builtIn.source),
                  )
              : [
                  picking &&
                    h.div.class("relative flex min-h-0 flex-1 flex-col gap-2 short:gap-0").children(
                      iconPickerBack(h, {
                        label: "Back to group",
                        onPress: options.onToggleIcons,
                        disabled: busy,
                      }),
                      LazyIconPicker(h, {
                        key: group.id,
                        props: {
                          icon: group.icon,
                          fallback: "group",
                          disabled: busy,
                        },
                        onEmit: (event) =>
                          event._tag === "StartedReading"
                            ? options.onRead
                            : event._tag === "RefusedImage"
                              ? options.onError(event.message)
                              : update({ icon: event.icon }),
                        fallback: (result) => openingIconPicker(h, result),
                      }),
                    ),
                  h.div
                    .key(group.id)
                    .class(
                      "min-w-0",
                      fields,
                      !single &&
                        !picking &&
                        "short:sm:grid short:sm:grid-cols-2 short:sm:grid-rows-[auto_auto_minmax(0,1fr)] short:sm:gap-x-5 short:sm:gap-y-1",
                    )
                    .children(
                      h.div.class("flex items-end gap-2 [&>div]:min-w-0 [&>div]:flex-1").children(
                        kind !== "repository" &&
                          Button(h, {
                            className: "size-9 shrink-0 !px-0 max-md:size-11",
                            onPress: options.onToggleIcons,
                          })
                            .ref(iconTrigger)
                            .attrs({ "aria-label": "Group icon", title: "Choose icon" })
                            .children(
                              groupIcon(h, group, "size-5").attr(
                                "data-color",
                                group.color ?? "none",
                              ),
                            ),
                        TextField(h, {
                          label: "Name",
                          name: "name",
                          value: group.name,
                          error: options.nameError,
                          disabled: busy,
                          element: h.input
                            .class("max-md:min-h-11")
                            .ref(groupName)
                            .attrs({
                              autocomplete: "off",
                              ...(single && { autofocus: "" }),
                              placeholder: words.exampleGroup,
                              maxlength: String(maximumGroupNameLength),
                            }),
                          onUpdate: (name) => update({ name }),
                        }),
                      ),
                      kind !== "repository" &&
                        GroupColorPicker(h, {
                          legend: "Colour",
                          value: group.color,
                          disabled: busy,
                          onChoose: (color) => update({ color }),
                        }),
                      memberList(),
                      kind === "repository" &&
                        h.p
                          .class("text-xs text-ink-muted")
                          .children(
                            "Selecting a repository moves it out of its current group. Pinned repositories stay in Pinned until you unpin them.",
                          ),
                      !single &&
                        h.div.class("border-t border-line pt-3 short:pt-1").children(
                          Button(h, {
                            tone: "quietDanger",
                            className: "-ms-3",
                            onPress: patch({
                              deleted: [...deleted, group.id],
                              selected: null,
                              editing: false,
                              search: "",
                            }),
                          }).children("Delete group"),
                        ),
                    ),
                ],
        ),
    );
}
