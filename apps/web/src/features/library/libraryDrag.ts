import { Option, Schema } from "effect";

import { ProjectId } from "@fleetfrog/protocol/domain/history";
import { LibraryFolderPath, LibraryListing } from "@fleetfrog/protocol/library/libraryItem";

import { dropGroup, type GroupDrag } from "../groups/groupDrag.ts";

const { item, title, project } = LibraryListing.fields;
const folder = Schema.NullOr(LibraryFolderPath);

export const DraggedItem = Schema.Struct({
  item,
  title,
  project,
  folder: folder,
});
export type DraggedItem = typeof DraggedItem.Type;

const ItemPlace = Schema.Struct({
  shownIn: Schema.Literals(["list", "panel"]),
  project: Schema.optionalKey(Schema.NullOr(ProjectId)),
  folder: Schema.optionalKey(folder),
});
export type ItemPlace = typeof ItemPlace.Type;

const itemId = Schema.fromJsonString(DraggedItem);
const placeId = Schema.fromJsonString(ItemPlace);

const printItem = Schema.encodeSync(itemId);
const printPlace = Schema.encodeSync(placeId);
const readItem = Schema.decodeOption(itemId);
const readPlace = Schema.decodeOption(placeId);

export const dragsAs = ({ item: id, title: name, project: from, folder: within }: DraggedItem) =>
  printItem({ item: id, title: name, project: from, folder: within });

export function droppedAt(dragged: string, list: string) {
  const moved = Option.getOrNull(readItem(dragged));
  const place = Option.getOrNull(readPlace(list));

  if (moved === null || place === null) {
    return null;
  }

  const to = place.project === undefined ? moved.project : place.project;
  const within = place.folder ?? null;

  const stays =
    to === moved.project && (place.folder === undefined || place.folder === moved.folder);

  return stays || (to === null && within !== null)
    ? null
    : { item: moved, project: to, folder: within };
}

export function dropPlace(place: ItemPlace, drag: GroupDrag | null) {
  const list = printPlace(place);
  const landing = drag?.over === list && droppedAt(drag.id, list) !== null;

  return dropGroup(list, landing ? drag : null);
}

const draggedItemOf = (drag: GroupDrag | null) =>
  drag === null ? null : Option.getOrNull(readItem(drag.id));

export const isDraggedFrom = (from: string | null, drag: GroupDrag | null) =>
  draggedItemOf(drag)?.project === from;

export function canLeaveFolder(shown: string | null | undefined, drag: GroupDrag | null) {
  const moving = draggedItemOf(drag);

  return (
    moving !== null && moving.folder !== null && (shown === undefined || shown === moving.project)
  );
}
