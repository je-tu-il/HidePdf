import { TextItemData } from './pdfManager';

export type RedactionPattern = {
  name: string;
  regex: RegExp;
  enabled: boolean;
};

export const defaultPatterns: RedactionPattern[] = [
  {
    name: 'Email',
    regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/gi,
    enabled: true,
  },
  {
    name: 'Téléphone',
    // Matches French numbers with spaces/dots/dashes/parentheses, or international format
    regex: /\b(?:(?:\+|00)33[\s.-]*(?:\(0\)\s*)?|0)\s*[1-9](?:[\s.-]*\d{2}){4}\b|\b(?:\+?\d{1,3}[-.\s]?)?\(?\d{3}\)?[-.\s]?\d{3}[-.\s]?\d{4}\b/gi,
    enabled: true,
  },
  {
    name: 'Sécurité Sociale (NIR)',
    // 13 or 15 digits, handles space separations and Corsica 2A/2B
    regex: /\b[12]\s*\d{2}\s*(?:0[1-9]|1[0-2]|20)\s*(?:\d{2}|2[ABab])\s*\d{3}\s*\d{3}(?:\s*\d{2})?\b|\b\d{3}[-.\s]?\d{2}[-.\s]?\d{4}\b/gi,
    enabled: true,
  },
  {
    name: 'IBAN',
    // 14 to 34 chars starting with 2 letters + 2 digits, supporting space/dash grouping
    regex: /\b[A-Z]{2}\s*\d{2}(?:\s*[A-Z0-9]{4}){2,7}(?:\s*[A-Z0-9]{1,4})?\b/gi,
    enabled: true,
  },
  {
    name: 'Carte Bancaire',
    // Visa, Mastercard, Amex, etc. with or without spaces/dashes
    regex: /\b(?:4[0-9]{3}|5[1-5][0-9]{2}|6(?:011|5[0-9]{2})|3[47][0-9]{2})[\s-]?[0-9]{4}[\s-]?[0-9]{4}[\s-]?[0-9]{3,4}\b/g,
    enabled: false,
  },
  {
    name: 'Date (JJ/MM/AAAA)',
    regex: /\b(?:0[1-9]|[12][0-9]|3[01])[/.-](?:0[1-9]|1[0-2])[/.-](?:19|20)\d{2}\b/g,
    enabled: false,
  },
];

export type Rect = {
  x: number;
  y: number;
  width: number;
  height: number;
  style?: 'black' | 'blur';
};

export type PageTextItem = TextItemData & {
  pageIndex: number;
};

/**
 * Creates a regex pattern from user input (keyword or /regex/flags).
 * For keywords, handles multi-word phrases and boundaries intelligently.
 */
export function createCustomPattern(patternText: string): RegExp {
  const trimmed = patternText.trim();
  if (trimmed.startsWith('/') && trimmed.lastIndexOf('/') > 0) {
    const lastSlash = trimmed.lastIndexOf('/');
    const patternBody = trimmed.slice(1, lastSlash);
    const flags = trimmed.slice(lastSlash + 1);
    return new RegExp(patternBody, flags.includes('g') ? flags : flags + 'g');
  }

  // Plain string or multi-word search:
  // Convert whitespace to \s+ so multi-token keywords match across variable spacing in PDF
  const tokens = trimmed.split(/\s+/).map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  const pattern = tokens.join('\\s+');
  const boundaryStart = /^\w/.test(trimmed) ? '\\b' : '';
  const boundaryEnd = /\w$/.test(trimmed) ? '\\b' : '';
  return new RegExp(`${boundaryStart}${pattern}${boundaryEnd}`, 'gi');
}

/**
 * Clusters text items that visually sit on the same line, sorted left-to-right.
 */
export function groupItemsIntoLines(textItems: TextItemData[]): TextItemData[][] {
  if (textItems.length === 0) return [];

  // Sort primarily top-to-bottom (PDF Y descending), secondarily left-to-right (X ascending)
  const sorted = [...textItems].sort((a, b) => {
    const yDiff = b.y - a.y;
    const threshold = Math.min(a.height, b.height) * 0.45 || 4;
    if (Math.abs(yDiff) > threshold) {
      return yDiff;
    }
    return a.x - b.x;
  });

  const lines: TextItemData[][] = [];
  let currentLine: TextItemData[] = [];
  let currentY = sorted[0].y;

  for (const item of sorted) {
    const threshold = Math.min(item.height, 12) * 0.45 || 4;
    if (currentLine.length === 0 || Math.abs(item.y - currentY) <= threshold) {
      currentLine.push(item);
      currentY = (currentY * (currentLine.length - 1) + item.y) / currentLine.length;
    } else {
      currentLine.sort((a, b) => a.x - b.x);
      lines.push(currentLine);
      currentLine = [item];
      currentY = item.y;
    }
  }

  if (currentLine.length > 0) {
    currentLine.sort((a, b) => a.x - b.x);
    lines.push(currentLine);
  }

  return lines;
}

/**
 * Merges overlapping or adjacent redaction rectangles to keep exports clean.
 */
export function mergeOverlappingRects(rects: Rect[]): Rect[] {
  if (rects.length <= 1) return rects;

  const merged: Rect[] = [];
  const sorted = [...rects].sort((a, b) => (Math.abs(a.y - b.y) > 2 ? a.y - b.y : a.x - b.x));

  for (const r of sorted) {
    let combined = false;
    for (let i = 0; i < merged.length; i++) {
      const m = merged[i];
      // Check vertical overlap
      const yOverlap = Math.min(m.y + m.height, r.y + r.height) - Math.max(m.y, r.y);
      if (yOverlap > Math.min(m.height, r.height) * 0.5) {
        // Check horizontal overlap or near adjacency (gap <= 4 pt)
        const xOverlap = Math.min(m.x + m.width, r.x + r.width) - Math.max(m.x, r.x);
        if (xOverlap >= -4) {
          const newX = Math.min(m.x, r.x);
          const newY = Math.min(m.y, r.y);
          const newRight = Math.max(m.x + m.width, r.x + r.width);
          const newBottom = Math.max(m.y + m.height, r.y + r.height);
          merged[i] = {
            x: newX,
            y: newY,
            width: newRight - newX,
            height: newBottom - newY,
            style: m.style || r.style || 'black',
          };
          combined = true;
          break;
        }
      }
    }
    if (!combined) {
      merged.push({ ...r });
    }
  }

  return merged;
}

/**
 * Searches patterns across text items using line reconstruction.
 * Handles patterns split across multiple text items (e.g. emails, phones, names).
 */
export function findRedactions(
  textItems: TextItemData[],
  patterns: RedactionPattern[],
  style: 'black' | 'blur' = 'black'
): Rect[] {
  const rects: Rect[] = [];
  const activePatterns = patterns.filter((p) => p.enabled);

  if (activePatterns.length === 0 || textItems.length === 0) return rects;

  const lines = groupItemsIntoLines(textItems);

  for (const line of lines) {
    type CharInfo = {
      char: string;
      x: number;
      y: number;
      width: number;
      height: number;
    };

    const charInfos: CharInfo[] = [];
    let lineStr = '';

    for (let i = 0; i < line.length; i++) {
      const item = line[i];
      if (i > 0) {
        const prev = line[i - 1];
        const prevEnd = prev.x + prev.width;
        const gap = item.x - prevEnd;
        // If there's a visual gap between items not covered by whitespace
        if (gap > 2 && !prev.str.endsWith(' ') && !item.str.startsWith(' ')) {
          charInfos.push({
            char: ' ',
            x: prevEnd,
            y: item.y,
            width: gap,
            height: item.height,
          });
          lineStr += ' ';
        }
      }

      const len = Math.max(item.str.length, 1);
      const charWidth = item.width / len;

      for (let c = 0; c < item.str.length; c++) {
        charInfos.push({
          char: item.str[c],
          x: item.x + c * charWidth,
          y: item.y,
          width: charWidth,
          height: item.height,
        });
        lineStr += item.str[c];
      }
    }

    if (!lineStr.trim()) continue;

    for (const pattern of activePatterns) {
      pattern.regex.lastIndex = 0;
      const matches = [...lineStr.matchAll(pattern.regex)];

      for (const match of matches) {
        if (match.index === undefined) continue;
        const matchStr = match[0];
        if (!matchStr) continue;

        const startIdx = match.index;
        const endIdx = match.index + matchStr.length;
        const matchedChars = charInfos.slice(startIdx, endIdx);
        if (matchedChars.length === 0) continue;

        const minX = Math.min(...matchedChars.map((c) => c.x));
        const maxX = Math.max(...matchedChars.map((c) => c.x + c.width));
        const minY = Math.min(...matchedChars.map((c) => c.y));
        const maxH = Math.max(...matchedChars.map((c) => c.height));

        // Coverage padding to mask ascenders and descenders fully
        const paddingY = maxH * 0.18;
        rects.push({
          x: Math.max(0, minX - 1),
          y: Math.max(0, minY - paddingY),
          width: Math.max(maxX - minX + 2, 4),
          height: maxH + paddingY * 2,
          style,
        });
      }
    }
  }

  return mergeOverlappingRects(rects);
}
