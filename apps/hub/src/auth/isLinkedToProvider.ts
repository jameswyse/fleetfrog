import type { AuthSettings } from "@fleetfrog/protocol/domain/user";

export function isLinkedToProvider(
  linkedIssuer: string | null,
  { providerIssuer }: Pick<AuthSettings, "providerIssuer">,
) {
  return linkedIssuer !== null && (providerIssuer === undefined || linkedIssuer === providerIssuer);
}
