import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class LinkMissing extends Domain.Rejection("LinkMissing", { linkId: Schema.String }) {}
