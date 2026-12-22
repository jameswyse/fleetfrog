import type { FilesUnavailable } from "@fleetfrog/protocol/library/libraryItem";

export function describeFailure(error: { readonly _tag: string } | null, action: string) {
  if (error?._tag === "Denied") {
    return "The hub refused this request. Check which account you’re using.";
  }

  return error?._tag === "SearchTimeout"
    ? "That search took too long. Try a more distinctive word."
    : `Couldn’t ${action}. Check your connection and try again.`;
}

export const unavailableReasons = {
  NotFound: "FleetFrog can’t find the Library’s folder. Reconnect its storage",
  AnotherLibrary: "This folder belongs to another Library. Connect the right one",
  NotResponding: "The Library’s storage isn’t responding. Check that it’s online",
  Unreadable: "FleetFrog can’t read the Library’s folder. Check its permissions",
} satisfies Record<FilesUnavailable, string>;
