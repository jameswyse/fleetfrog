import * as Domain from "@alchemy.run/domain";
import { Schema } from "effect";

export class DuplicateLink extends Domain.Rejection("DuplicateLink", { linkId: Schema.String }) {}
