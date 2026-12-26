import { Schema } from "effect";

export const maximumLinkNameLength = 100;
export const machineLinkRequirements = `Give each link a unique name of 1 to ${maximumLinkNameLength} characters and an HTTP or HTTPS URL.`;

const webAddressStart = /^https?:\/\//iu;

export const MachineLink = Schema.Struct({
  name: Schema.Trim.check(Schema.isMinLength(1), Schema.isMaxLength(maximumLinkNameLength)),
  address: Schema.Trim.check(
    Schema.makeFilter(
      (address) =>
        (webAddressStart.test(address) && URL.canParse(address)) ||
        "must be an http:// or https:// address",
    ),
  ),
});
export type MachineLink = typeof MachineLink.Type;

export const MachineLinks = Schema.Array(MachineLink)
  .annotate({ description: machineLinkRequirements })
  .check(
    Schema.makeFilter(
      (links) =>
        new Set(links.map(({ name }) => name)).size === links.length ||
        "must give each link a different name",
    ),
  );
export type MachineLinks = typeof MachineLinks.Type;
