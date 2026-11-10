import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument } from 'pdf-lib';
import { Rect } from './redactionEngine';

// Applies heavy mosaic pixelation to make characters completely indistinct
function applyHeavyMosaicBlur(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const pixelSize = Math.max(12, Math.floor(Math.min(w, h) / 2.5));
  const ix = Math.max(0, Math.floor(x));
  const iy = Math.max(0, Math.floor(y));
  const iw = Math.min(ctx.canvas.width - ix, Math.ceil(w));
  const ih = Math.min(ctx.canvas.height - iy, Math.ceil(h));
  if (iw <= 0 || ih <= 0) return;

  const imgData = ctx.getImageData(ix, iy, iw, ih);
  const d = imgData.data;

  for (let py = 0; py < ih; py += pixelSize) {
    for (let px = 0; px < iw; px += pixelSize) {
      let r = 0, g = 0, b = 0, count = 0;
      for (let dy = 0; dy < pixelSize && py + dy < ih; dy++) {
        for (let dx = 0; dx < pixelSize && px + dx < iw; dx++) {
          const idx = ((py + dy) * iw + (px + dx)) * 4;
          r += d[idx];
          g += d[idx + 1];
          b += d[idx + 2];
          count++;
        }
      }
      r = Math.floor(r / count);
      g = Math.floor(g / count);
      b = Math.floor(b / count);

      for (let dy = 0; dy < pixelSize && py + dy < ih; dy++) {
        for (let dx = 0; dx < pixelSize && px + dx < iw; dx++) {
          const idx = ((py + dy) * iw + (px + dx)) * 4;
          d[idx] = r;
          d[idx + 1] = g;
          d[idx + 2] = b;
        }
      }
    }
  }
  ctx.putImageData(imgData, ix, iy);
}

export async function rasterizePdf(
  originalPdfBytes: ArrayBuffer | Uint8Array,
  scale: number = 2.0,
  redactions?: { pageIndex: number; rects: Rect[] }[],
  onProgress?: (current: number, total: number) => void
): Promise<Uint8Array> {
  // Ensure worker is registered if running in browser
  if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
  }

  // Load PDF with PDF.js
  const bufferCopy =
    originalPdfBytes instanceof Uint8Array
      ? originalPdfBytes.slice()
      : new Uint8Array(originalPdfBytes.slice(0));

  const loadingTask = pdfjsLib.getDocument({ data: bufferCopy });
  const pdfJsDoc = await loadingTask.promise;
  const numPages = pdfJsDoc.numPages;

  // Create a new blank PDF with pdf-lib
  const newPdfDoc = await PDFDocument.create();

  // Reusable canvas to prevent memory thrashing
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error('Impossible de créer le contexte de rendu 2D pour la rastérisation');

  for (let i = 1; i <= numPages; i++) {
    if (onProgress) {
      onProgress(i, numPages);
    }

    const page = await pdfJsDoc.getPage(i);
    const viewport = page.getViewport({ scale });

    canvas.width = Math.floor(viewport.width);
    canvas.height = Math.floor(viewport.height);

    // Solid white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const renderContext = {
      canvasContext: ctx,
      viewport: viewport,
    };
    // @ts-expect-error canvasContext accepts CanvasRenderingContext2D
    await page.render(renderContext).promise;

    // Apply custom redactions (especially Blur or Black) directly on the rendered canvas
    if (redactions) {
      const pageEntry = redactions.find((r) => r.pageIndex === i - 1);
      if (pageEntry) {
        for (const rect of pageEntry.rects) {
          const [p1x, p1y] = viewport.convertToViewportPoint(rect.x, rect.y);
          const [p2x, p2y] = viewport.convertToViewportPoint(
            rect.x + rect.width,
            rect.y + rect.height
          );
          const rx = Math.min(p1x, p2x);
          const ry = Math.min(p1y, p2y);
          const rw = Math.abs(p2x - p1x);
          const rh = Math.abs(p2y - p1y);

          if (rect.style === 'blur') {
            applyHeavyMosaicBlur(ctx, rx, ry, rw, rh);
          } else {
            // Solid opaque black
            ctx.fillStyle = '#000000';
            ctx.fillRect(rx, ry, rw, rh);
          }
        }
      }
    }

    // Use PNG for lossless, razor-sharp edges without JPEG ringing artifacts
    const blob: Blob | null = await new Promise((resolve) => {
      canvas.toBlob((b) => resolve(b), 'image/png');
    });

    if (!blob) throw new Error(`Échec de la rastérisation de la page ${i}`);

    const imageBytes = await blob.arrayBuffer();
    const embedImage = await newPdfDoc.embedPng(imageBytes);

    const originalViewport = page.getViewport({ scale: 1.0 });
    const newPage = newPdfDoc.addPage([originalViewport.width, originalViewport.height]);

    newPage.drawImage(embedImage, {
      x: 0,
      y: 0,
      width: originalViewport.width,
      height: originalViewport.height,
    });
  }

  // Clean up canvas
  canvas.width = 0;
  canvas.height = 0;

  return newPdfDoc.save();
}
