import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type PDFPageProxy,
  type RenderTask,
  version,
} from "pdfjs-dist/legacy/build/pdf.mjs";

import { pictureHeight, pictureWidth, takePicture } from "../takePicture.ts";

const { origin } = new URL(import.meta.url);
const files = `${origin}/assets/pdfjs-${version}/`;

GlobalWorkerOptions.workerSrc = `${files}legacy/build/pdf.worker.min.mjs`;

const largestCanvas = 16_000_000;
const largestImage = 150_000_000;
const nearby = "150% 0px";
const paper = { width: 320, top: 19 };

const pageClass =
  "relative mx-auto w-full max-w-4xl overflow-hidden rounded-sm bg-[white] shadow-sm outline-1 outline-line";

function drawPage(pdf: PDFDocumentProxy, number: number, box: HTMLElement) {
  const page = box.ownerDocument;
  let opened: PDFPageProxy | undefined;
  let text: ReturnType<PDFPageProxy["getTextContent"]> | undefined;
  let task: RenderTask | undefined;
  let wanted = 0;

  const open = async () => {
    opened = await pdf.getPage(number);
    const size = opened.getViewport({ scale: 1 });
    box.style.aspectRatio = `${size.width} / ${size.height}`;

    return { loaded: opened, size };
  };

  const clear = () => {
    wanted += 1;
    task?.cancel();
    task = undefined;
    text = undefined;
    opened?.cleanup();
    box.replaceChildren();
  };

  const draw = async () => {
    wanted += 1;
    const current = wanted;
    task?.cancel();
    const { loaded, size } = await open();

    if (current !== wanted) {
      return;
    }

    text ??= loaded.getTextContent();
    const { items } = await text;

    if (current !== wanted) {
      return;
    }

    const words = page.createElement("p");
    words.className = "sr-only";
    words.textContent = items.map((item) => ("str" in item ? item.str : "")).join(" ");

    if (box.childElementCount === 0) {
      box.append(words);
    }

    const wide = (box.clientWidth / size.width) * globalThis.devicePixelRatio;
    const most = Math.sqrt(largestCanvas / (size.width * size.height));
    const viewport = loaded.getViewport({ scale: Math.min(wide, most) });
    const canvas = page.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    canvas.className = "absolute inset-0 size-full";
    canvas.setAttribute("aria-hidden", "true");
    task = loaded.render({ canvas, viewport });
    await task.promise;

    if (current === wanted) {
      box.replaceChildren(canvas, words);
    }
  };

  const explain = () => {
    const note = page.createElement("p");
    note.className = "absolute inset-0 grid place-content-center p-6 text-center text-[black]";
    note.textContent = `Page ${number} couldn’t be shown.`;
    box.replaceChildren(note);
  };

  return {
    open,
    draw: () => {
      const drawing = draw();
      const current = wanted;

      drawing.catch(() => {
        if (current === wanted) {
          explain();
        }
      });
    },
    clear,
  };
}

async function pictureFirstPage(pdf: PDFDocumentProxy, page: Document) {
  const first = await pdf.getPage(1);
  const { width: pageWidth } = first.getViewport({ scale: 1 });
  const viewport = first.getViewport({ scale: paper.width / pageWidth });
  const sheet = page.createElement("canvas");
  sheet.width = paper.width;
  sheet.height = Math.max(1, Math.min(pictureHeight - paper.top, Math.floor(viewport.height)));
  await first.render({ canvas: sheet, viewport }).promise;
  const picture = page.createElement("canvas");
  picture.width = pictureWidth;
  picture.height = pictureHeight;
  picture.getContext("2d")?.drawImage(sheet, (pictureWidth - paper.width) / 2, paper.top);

  return takePicture(picture);
}

export async function drawPdf(address: string, container: HTMLElement, signal: AbortSignal) {
  const loading = getDocument({
    url: address,
    cMapUrl: `${files}cmaps/`,
    standardFontDataUrl: `${files}standard_fonts/`,
    wasmUrl: `${files}wasm/`,
    useWasm: false,
    enableXfa: false,
    disableAutoFetch: true,
    disableStream: true,
    maxImageSize: largestImage,
  });

  signal.addEventListener("abort", () => void loading.destroy(), { once: true });

  const pdf = await loading.promise;
  const first = (await pdf.getPage(1)).getViewport({ scale: 1 });
  signal.throwIfAborted();
  const page = container.ownerDocument;
  const scroller = container.closest("[role=region]");

  const pages = Array.from({ length: pdf.numPages }, (_, index) => {
    const box = page.createElement("section");
    box.className = pageClass;
    box.setAttribute("aria-label", `Page ${index + 1} of ${pdf.numPages}`);
    box.style.aspectRatio = `${first.width} / ${first.height}`;

    return { box, ...drawPage(pdf, index + 1, box) };
  });

  const pageOf = new Map(pages.map((shown) => [shown.box, shown]));
  const visible = new Set<HTMLElement>();

  const near = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) {
        if (target instanceof HTMLElement) {
          if (isIntersecting) {
            visible.add(target);
            pageOf.get(target)?.draw();
          } else if (visible.delete(target)) {
            pageOf.get(target)?.clear();
          }
        }
      }
    },
    { root: scroller, rootMargin: nearby },
  );

  let width = container.clientWidth;

  const resized = new ResizeObserver(() => {
    if (container.clientWidth !== width) {
      width = container.clientWidth;

      for (const box of visible) {
        pageOf.get(box)?.draw();
      }
    }
  });

  signal.addEventListener(
    "abort",
    () => {
      near.disconnect();
      resized.disconnect();
      pages.forEach(({ clear }) => clear());
      container.replaceChildren();
    },
    { once: true },
  );

  container.replaceChildren(...pages.map(({ box }) => box));

  const sizePages = async (onReady: () => void) => {
    for (const { box, open } of pages) {
      if (box.offsetTop > 2 * (scroller?.clientHeight ?? 0)) {
        onReady();
      }

      await Promise.allSettled([open()]);

      if (signal.aborted) {
        break;
      }
    }

    onReady();
  };

  await new Promise<void>((resolve) => void sizePages(resolve));
  signal.throwIfAborted();

  pages.forEach(({ box }) => near.observe(box));
  resized.observe(container);

  return { picture: () => pictureFirstPage(pdf, page) };
}
