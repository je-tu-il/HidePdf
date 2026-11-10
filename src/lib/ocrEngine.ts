import Tesseract from 'tesseract.js';
import * as pdfjsLib from 'pdfjs-dist';
import { Rect } from './redactionEngine';
import { TextItemData } from './pdfManager';

export async function performOcrOnImage(
  imageSource: string | HTMLCanvasElement | HTMLImageElement,
  language: string = 'fra+eng',
  onProgress?: (progress: number, status: string) => void
): Promise<{ text: string; words: { text: string; bbox: Rect }[] }> {
  const langs = language.split('+');
  const isBrowser = typeof window !== 'undefined';

  // Configure local worker and language files from /public/tesseract
  const origin = isBrowser ? window.location.origin : '';
  const workerOptions: Partial<Tesseract.WorkerOptions> = {
    workerPath: isBrowser ? `${origin}/tesseract/worker.min.js` : undefined,
    corePath: isBrowser ? `${origin}/tesseract` : undefined,
    langPath: isBrowser ? `${origin}/tesseract/lang-data` : undefined,
    cachePath: isBrowser ? `${origin}/tesseract/lang-data` : undefined,
    gzip: true,
    workerBlobURL: false, // Direct same-origin worker, avoids CSP/blob URL issues
    logger: (m: { status?: string; progress?: number }) => {
      if (onProgress && m?.status) {
        onProgress(m.progress || 0, m.status);
      }
    },
  };

  let worker: Tesseract.Worker;
  try {
    worker = await Tesseract.createWorker(langs, 1, workerOptions);
  } catch (initErr) {
    console.warn("Échec du worker local, tentative avec les paramètres par défaut...", initErr);
    // Fallback to default remote worker if local assets have path issues
    worker = await Tesseract.createWorker(langs, 1, {
      gzip: true,
      logger: (m: { status?: string; progress?: number }) => {
        if (onProgress && m?.status) {
          onProgress(m.progress || 0, m.status);
        }
      },
    });
  }

  try {
    const { data } = await worker.recognize(imageSource, {}, { blocks: true });
    const words: { text: string; bbox: Rect }[] = [];

    if (data.blocks) {
      for (const block of data.blocks) {
        if (!block.paragraphs) continue;
        for (const paragraph of block.paragraphs) {
          if (!paragraph.lines) continue;
          for (const line of paragraph.lines) {
            if (!line.words) continue;
            for (const w of line.words) {
              if (!w.text || !w.text.trim()) continue;
              words.push({
                text: w.text.trim(),
                bbox: {
                  x: w.bbox.x0,
                  y: w.bbox.y0,
                  width: Math.max(w.bbox.x1 - w.bbox.x0, 2),
                  height: Math.max(w.bbox.y1 - w.bbox.y0, 2),
                },
              });
            }
          }
        }
      }
    }

    // Direct words fallback if blocks hierarchy was not populated
    if (words.length === 0 && (data as any).words && Array.isArray((data as any).words)) {
      for (const w of (data as any).words) {
        if (!w.text || !w.text.trim()) continue;
        words.push({
          text: w.text.trim(),
          bbox: {
            x: w.bbox.x0,
            y: w.bbox.y0,
            width: Math.max(w.bbox.x1 - w.bbox.x0, 2),
            height: Math.max(w.bbox.y1 - w.bbox.y0, 2),
          },
        });
      }
    }

    // Direct lines fallback
    if (words.length === 0 && (data as any).lines && Array.isArray((data as any).lines)) {
      for (const line of (data as any).lines) {
        if (!line.words) continue;
        for (const w of line.words) {
          if (!w.text || !w.text.trim()) continue;
          words.push({
            text: w.text.trim(),
            bbox: {
              x: w.bbox.x0,
              y: w.bbox.y0,
              width: Math.max(w.bbox.x1 - w.bbox.x0, 2),
              height: Math.max(w.bbox.y1 - w.bbox.y0, 2),
            },
          });
        }
      }
    }

    return { text: data.text, words };
  } finally {
    await worker.terminate();
  }
}

export async function performOcrOnPdfPage(
  page: pdfjsLib.PDFPageProxy,
  onProgress?: (progress: number, status: string) => void
): Promise<TextItemData[]> {
  // Scale 2.0 provides ideal character edge clarity for OCR recognition
  const scale = 2.0;
  const viewport = page.getViewport({ scale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.floor(viewport.width);
  canvas.height = Math.floor(viewport.height);

  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) throw new Error("Impossible de créer le contexte 2D pour l'OCR");

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  // @ts-expect-error canvasContext accepts CanvasRenderingContext2D
  await page.render({ canvasContext: ctx, viewport }).promise;

  // Use reliable dataURL to pass image data to Tesseract worker
  const dataUrl = canvas.toDataURL('image/png');

  // Free canvas immediately
  canvas.width = 0;
  canvas.height = 0;

  const { words } = await performOcrOnImage(dataUrl, 'fra+eng', onProgress);

  // Convert canvas pixel coordinates back to unrotated native PDF user space points
  const items: TextItemData[] = [];
  for (const w of words) {
    const [p1x, p1y] = viewport.convertToPdfPoint(w.bbox.x, w.bbox.y);
    const [p2x, p2y] = viewport.convertToPdfPoint(w.bbox.x + w.bbox.width, w.bbox.y + w.bbox.height);

    items.push({
      str: w.text,
      x: Math.min(p1x, p2x),
      y: Math.min(p1y, p2y),
      width: Math.max(Math.abs(p2x - p1x), 2),
      height: Math.max(Math.abs(p2y - p1y), 2),
      fontName: 'OCR',
    });
  }

  return items;
}
