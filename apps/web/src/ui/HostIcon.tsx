import { HardDriveIcon } from "lucide-react";

import { logoPaths } from "./gitHost.ts";

import type { GitHost } from "./gitHost.ts";

export function HostIcon({
  host,
  className = "",
}: {
  readonly host: GitHost;
  readonly className?: string;
}) {
  if (host.logo === null) {
    return <HardDriveIcon className={className} />;
  }

  return (
    <svg
      aria-hidden="true"
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="currentColor"
      className={`shrink-0 ${className}`}
      style={host.colour === null ? undefined : { color: host.colour }}
    >
      <path d={logoPaths[host.logo]} />
    </svg>
  );
}

export function GitHubIcon({ className = "" }: { readonly className?: string }) {
  return <HostIcon host={{ name: "GitHub", logo: "github", colour: null }} className={className} />;
}
