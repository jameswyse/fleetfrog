import { Effect } from "effect";

const plainText = "text/plain";

function copyThroughSelection(text: string) {
  const selected = document.createElement("span");

  const replaceCopiedText = (event: ClipboardEvent) => {
    event.clipboardData?.setData(plainText, text);
    event.preventDefault();
  };

  selected.textContent = text;
  selected.className = "sr-only select-text";
  document.body.append(selected);
  document.getSelection()?.selectAllChildren(selected);
  document.addEventListener("copy", replaceCopiedText);

  // oxlint-disable-next-line typescript/no-deprecated -- Browsers offer no other way to copy on a page served over plain HTTP.
  const copied = document.execCommand("copy");

  document.removeEventListener("copy", replaceCopiedText);
  selected.remove();

  if (!copied) {
    throw new Error("The browser refused to copy.");
  }
}

async function write(text: string | (() => Promise<string>)) {
  if (!("clipboard" in navigator)) {
    copyThroughSelection(typeof text === "string" ? text : await text());
  } else if (typeof text === "string") {
    await navigator.clipboard.writeText(text);
  } else {
    const loading = text().then((loaded) => new Blob([loaded], { type: plainText }));

    await navigator.clipboard.write([new ClipboardItem({ [plainText]: loading })]);
  }
}

export const copyText = (text: string | (() => Promise<string>)) =>
  Effect.tryPromise({ try: () => write(text), catch: () => undefined }).pipe(Effect.isSuccess);
