/**
 * A PDF shown in its preview (OrangeAgent's own file): every page drawn as a picture with PDF.js,
 * one under another, at the preview's width. The browser's own viewer is not used: a phone's
 * frame shows only the first page, and opening the file in the browser takes an app installed on
 * the home screen away from the conversation, which iOS may reload before it comes back.
 *
 * PDF.js is loaded only when a PDF is opened. Its CMaps (a Japanese PDF whose fonts are not
 * embedded), standard fonts and image decoders are served at `/pdfjs/` (`pdfData` in vite.ts).
 * A page is drawn when it comes near the screen, so a long PDF does not draw every page at once.
 */
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { type ReactElement, useEffect, useRef, useState } from 'react';

/** Where vite.ts serves PDF.js's data. */
export const PDF_DATA = '/pdfjs/';

/** The widest a page is drawn, in CSS pixels, however wide the preview. */
const PAGE_MAX_WIDTH = 960;
/** How far below the screen a page starts to be drawn. */
const AHEAD = '800px';

type Reading = { readonly state: 'reading' } | { readonly state: 'read'; readonly document: PDFDocumentProxy } | { readonly state: 'failed'; readonly message: string };

const openPdf = async (url: string): Promise<PDFDocumentProxy> => {
  // Both imported here, so the Service Worker does not precache them with the chat (precache.ts).
  const [pdfjs, worker] = await Promise.all([import('pdfjs-dist/legacy/build/pdf.mjs'), import('pdfjs-dist/legacy/build/pdf.worker.min.mjs?url')]);
  pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
  const response = await fetch(url, { credentials: 'include' });
  if (!response.ok) throw new Error('PDF を読み込めませんでした。');
  const data = new Uint8Array(await response.arrayBuffer());
  return pdfjs.getDocument({
    data,
    cMapUrl: `${PDF_DATA}cmaps/`,
    cMapPacked: true,
    standardFontDataUrl: `${PDF_DATA}standard_fonts/`,
    wasmUrl: `${PDF_DATA}wasm/`,
  }).promise;
};

/** One page: a box of the page's shape until it nears the screen, then the page drawn in it. */
function PdfPage({ document, number, width }: { readonly document: PDFDocumentProxy; readonly number: number; readonly width: number }): ReactElement {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [ratio, setRatio] = useState(1.414);
  const [near, setNear] = useState(false);
  const [failed, setFailed] = useState(false);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- watches whether the page is near the screen and stops watching on cleanup
  useEffect(() => {
    const element = box.current;
    if (element === null) return;
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) setNear(true);
    }, { rootMargin: `${AHEAD} 0px` });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- draws the page on its canvas and cancels the drawing on cleanup
  useEffect(() => {
    if (!near || width <= 0) return;
    let cancelled = false;
    let task: { cancel: () => void } | null = null;
    void (async () => {
      const page = await document.getPage(number);
      if (cancelled) return;
      const natural = page.getViewport({ scale: 1 });
      setRatio(natural.height / natural.width);
      const scale = (Math.min(width, PAGE_MAX_WIDTH) / natural.width) * Math.min(window.devicePixelRatio || 1, 3);
      const viewport = page.getViewport({ scale });
      const target = canvas.current;
      if (target === null) return;
      target.width = Math.floor(viewport.width);
      target.height = Math.floor(viewport.height);
      const render = page.render({ canvas: target, viewport });
      task = render;
      await render.promise;
    })().catch((error: unknown) => {
      if (cancelled || (error instanceof Error && error.name === 'RenderingCancelledException')) return;
      setFailed(true);
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [document, number, width, near]);

  const shown = Math.min(width, PAGE_MAX_WIDTH);
  return (
    <div
      ref={box}
      data-pdf-page={number}
      className="relative mx-auto bg-white shadow-sm ring-1 ring-border/60"
      style={{ width: shown, height: shown * ratio }}
    >
      <canvas ref={canvas} aria-label={`${number} ページ`} className="block size-full" />
      {failed ? <p role="alert" className="absolute inset-0 flex items-center justify-center text-sm text-muted-foreground">このページを表示できませんでした。</p> : null}
    </div>
  );
}

export function PdfViewer({ url, name }: { readonly url: string; readonly name: string }): ReactElement {
  const [reading, setReading] = useState<Reading>({ state: 'reading' });
  const scroller = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the PDF once and closes it on cleanup
  useEffect(() => {
    let cancelled = false;
    let opened: PDFDocumentProxy | null = null;
    setReading({ state: 'reading' });
    openPdf(url).then(
      (document) => {
        opened = document;
        if (cancelled) {
          void document.loadingTask.destroy();
          return;
        }
        setReading({ state: 'read', document });
      },
      (error: unknown) => {
        if (!cancelled) setReading({ state: 'failed', message: error instanceof Error && error.message.startsWith('PDF') ? error.message : 'PDF を表示できませんでした。ダウンロードして開いてください。' });
      },
    );
    return () => {
      cancelled = true;
      void opened?.loadingTask.destroy();
    };
  }, [url]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the preview's width so pages fit it, and stops on cleanup
  useEffect(() => {
    const element = scroller.current;
    if (element === null) return;
    const measure = (): void => setWidth(Math.max(0, element.clientWidth - 32));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return (
    <div ref={scroller} aria-label={name} data-pdf-viewer className="min-h-0 flex-1 overflow-auto overscroll-contain bg-muted/40 p-4">
      {reading.state === 'read' ? (
        <div className="flex flex-col gap-4">
          {Array.from({ length: reading.document.numPages }, (_, index) => (
            <PdfPage key={index + 1} document={reading.document} number={index + 1} width={width} />
          ))}
        </div>
      ) : (
        <p role={reading.state === 'failed' ? 'alert' : undefined} className="py-10 text-center text-sm text-muted-foreground">
          {reading.state === 'failed' ? reading.message : '読み込んでいます…'}
        </p>
      )}
    </div>
  );
}
