export interface PointerKeys {
  readonly ctrl: boolean;
  readonly meta: boolean;
  readonly shift: boolean;
  readonly alt: boolean;
}

export const isPlainClick = ({ ctrl, meta, shift, alt }: PointerKeys) =>
  !ctrl && !meta && !shift && !alt;
