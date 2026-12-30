import type { TransferCommand, TransferReply } from "@fleetfrog/protocol/domain/fileTransfer";

const source = "/Users/kit/Builds";
const destination = "/Users/kit/FleetFrog Inbox";

const builds = [
  { name: "Previous builds", size: null },
  { name: "Lilypad.zip", size: 82000000 },
  { name: "Release notes.pdf", size: 240000 },
  { name: "SHA256SUMS", size: 192 },
];

function list(folder: string, receive: boolean) {
  if (receive) {
    return folder === destination
      ? [
          { name: "Archives", size: null },
          { name: "Releases", size: null },
        ]
      : [];
  }

  return folder === source ? builds : [{ name: "Lilypad 1.0.zip", size: 79000000 }];
}

export function demoTransfers() {
  let active = "";
  let ticks = 0;

  return (request: TransferCommand): TransferReply => {
    switch (request._tag) {
      case "List": {
        const root = request.receive ? destination : source;
        const folder = request.folder === "." ? root : request.folder;

        return {
          _tag: "Listed",
          roots: [root],
          folder,
          entries: request.rootsOnly ? [] : list(folder, request.receive),
        };
      }

      case "Offer": {
        const folder = request.folder === "." ? source : request.folder;

        const files = request.names.map((name) => {
          const size = list(folder, false).find((e) => e.name === name)?.size;

          return {
            path: size === null ? name + "/Lilypad 1.0.zip" : name,
            size: size ?? 79000000,
            modified: "1700000000000000000",
            executable: false,
          };
        });

        return {
          _tag: "Offered",
          ...(request.names.includes("Previous builds") && {
            omitted: {
              count: 2,
              items: [
                { path: "Previous builds/node_modules", reason: "build folder" },
                { path: "Previous builds/Latest", reason: "symbolic link" },
              ],
            },
          }),
          manifest: { id: request.id, source: folder, destination: request.destination, files },
        };
      }

      case "Check": {
        const folder =
          request.manifest.destination === "." ? destination : request.manifest.destination;

        return {
          _tag: "Checked",
          folder,
          previous: request.manifest.files.map((f) =>
            folder === destination && f.path === "Lilypad.zip" ? 79000000 : null,
          ),
        };
      }

      case "Start":
        active = request.id;
        ticks = 0;

        return { _tag: "Running", bytes: 0 };
      case "Cancel":
        if (request.id === active) {
          active = "";
        }

        return { _tag: "Cancelled" };
      case "Poll":
        if (request.id !== active) {
          return { _tag: "Cancelled" };
        }

        return ++ticks < 3 ? { _tag: "Running", bytes: ticks * 64 } : { _tag: "Complete" };
      default:
        return request satisfies never;
    }
  };
}
