import { Option, Schema } from "effect";

const key = "fleetfrog.visits";
const mostKept = 20;

const Visits = Schema.fromJsonString(
  Schema.Struct({ viewer: Schema.String, places: Schema.Array(Schema.String) }),
);

const decode = Schema.decodeUnknownOption(Visits);
const encode = Schema.encodeSync(Visits);

export function loadVisits(viewer: string): ReadonlyArray<string> {
  try {
    return decode(localStorage.getItem(key)).pipe(
      Option.filter((saved) => saved.viewer === viewer),
      Option.match({ onNone: () => [], onSome: ({ places }) => places.slice(0, mostKept) }),
    );
    // oxlint-disable-next-line wyse/no-swallowed-errors -- Browsers that block site data throw on any use of storage.
  } catch {
    return [];
  }
}

export function saveVisit(viewer: string, place: string) {
  const places = [place, ...loadVisits(viewer).filter((other) => other !== place)];

  try {
    localStorage.setItem(key, encode({ viewer, places: places.slice(0, mostKept) }));
    // oxlint-disable-next-line eslint/no-empty -- The list of recent places is a convenience, and the palette fills it with the main pages instead.
  } catch {}
}
