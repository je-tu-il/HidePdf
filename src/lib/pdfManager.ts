import * as pdfjsLib from 'pdfjs-dist';
import { PDFDocument, rgb } from 'pdf-lib';
import { groupItemsIntoLines } from './redactionEngine';

// Initialize worker using local copy
if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
}

export type TextItemData = {
  str: string;
  x: number;
  y: number;
  width: number;
  height: number;
  fontName: string;
};

export async function loadPdf(file: File): Promise<pdfjsLib.PDFDocumentProxy> {
  const arrayBuffer = await file.arrayBuffer();
  const loadingTask = pdfjsLib.getDocument({ data: new Uint8Array(arrayBuffer) });
  return loadingTask.promise;
}

export async function extractTextFromPage(page: pdfjsLib.PDFPageProxy): Promise<TextItemData[]> {
  const textContent = await page.getTextContent();

  const results: TextItemData[] = [];
  for (const item of textContent.items) {
    if (!('str' in item)) continue;
    const tx = item.transform;
    const fontHeight =
      Math.hypot(tx[2], tx[3]) ||
      Math.hypot(tx[0], tx[1]) ||
      (item.height > 0 ? item.height : 12);

    results.push({
      str: item.str,
      x: tx[4],
      y: tx[5],
      width: item.width,
      height: fontHeight || 12,
      fontName: item.fontName || 'standard',
    });
  }
  return results;
}

export async function extractAllDocumentText(
  pdfDoc: pdfjsLib.PDFDocumentProxy
): Promise<Map<number, TextItemData[]>> {
  const map = new Map<number, TextItemData[]>();
  for (let i = 1; i <= pdfDoc.numPages; i++) {
    const page = await pdfDoc.getPage(i);
    const textItems = await extractTextFromPage(page);
    map.set(i - 1, textItems);
  }
  return map;
}

/**
 * Reconstructs a clean multiline text block from extracted text items.
 */
export function reconstructPageText(textItems: TextItemData[]): string {
  if (textItems.length === 0) return '';
  const lines = groupItemsIntoLines(textItems);

  const formattedLines: string[] = [];
  for (const line of lines) {
    let lineStr = '';
    for (let i = 0; i < line.length; i++) {
      const item = line[i];
      if (i > 0) {
        const prev = line[i - 1];
        const gap = item.x - (prev.x + prev.width);
        if (gap > 2 && !prev.str.endsWith(' ') && !item.str.startsWith(' ')) {
          lineStr += ' ';
        }
      }
      lineStr += item.str;
    }
    if (lineStr.trim()) {
      formattedLines.push(lineStr.trimEnd());
    }
  }

  return formattedLines.join('\n');
}

export async function applyRedactions(
  originalPdfBytes: ArrayBuffer | Uint8Array,
  redactions: { pageIndex: number; rects: { x: number; y: number; width: number; height: number }[] }[]
): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(originalPdfBytes);
  const pages = pdfDoc.getPages();

  for (const redaction of redactions) {
    const page = pages[redaction.pageIndex];
    if (!page) continue;

    for (const rect of redaction.rects) {
      if (rect.width <= 0 || rect.height <= 0) continue;
      page.drawRectangle({
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
        color: rgb(0, 0, 0),
        borderColor: rgb(0, 0, 0),
        borderWidth: 0,
      });
    }
  }

  return pdfDoc.save();
}

export async function stripMetadata(pdfBytes: ArrayBuffer | Uint8Array): Promise<Uint8Array> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  pdfDoc.setTitle('');
  pdfDoc.setAuthor('');
  pdfDoc.setSubject('');
  pdfDoc.setKeywords([]);
  pdfDoc.setProducer('');
  pdfDoc.setCreator('');
  pdfDoc.setCreationDate(new Date(0));
  pdfDoc.setModificationDate(new Date(0));
  return pdfDoc.save();
}
