export function shownFolder(path: string) {
  return path.replaceAll(
    /[\\\p{C}\p{Z}\p{Default_Ignorable_Code_Point}\u2800]/gu,
    (char, index: number) => {
      if (
        char === " " &&
        index > 0 &&
        index < path.length - 1 &&
        path[index - 1] !== " " &&
        path[index + 1] !== " "
      ) {
        return char;
      }

      return char === "\\" ? "\\\\" : "\\u{" + Number(char.codePointAt(0)).toString(16) + "}";
    },
  );
}
