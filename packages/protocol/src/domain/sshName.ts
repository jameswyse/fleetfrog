import { Schema } from "effect";

const namePart = /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/u;

function hostName(host: string) {
  return (
    namePart.test(host) ||
    (/^[0-9A-Fa-f:.]+$/u.test(host) && host.includes(":") && URL.canParse(`http://[${host}]/`))
  );
}

export function isSshName(value: string) {
  if (value.length > 255 || /[\s\p{Cc}]/u.test(value)) {
    return false;
  }

  const [first = "", host, ...extra] = value.split("@");

  return host === undefined
    ? hostName(first)
    : extra.length === 0 && namePart.test(first) && hostName(host);
}

export const sshNameDescription =
  "Use a hostname, SSH alias, IP address or user@host without spaces, ports or options.";

export const SshName = Schema.String.check(
  Schema.makeFilter(isSshName, { expected: "a hostname, SSH alias, IP address or user@host" }),
).annotate({ description: sshNameDescription });
