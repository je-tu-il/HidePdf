#!/usr/bin/env node

/**
 * SecurePDF CLI - Outil d'anonymisation et de sécurisation PDF en ligne de commande
 * 
 * Supporte :
 *  - Détection automatique (Emails, Téléphones, NIR / Sécu, IBAN, Cartes bancaires, Dates)
 *  - Expressions régulières et mots-clés personnalisés (--custom)
 *  - Masquage noir opaque OU floutage sélectif (--blur, --blur-all, --style blur)
 *  - OCR 100% local (Tesseract v7) pour les documents scannés (--ocr)
 *  - Rastérisation haute définition anti-fuite (Zero-Leak) (--rasterize)
 *  - Purge des métadonnées (--strip-metadata)
 *  - Mode inspection / dry-run (--inspect)
 */

import fs from 'fs';
import path from 'path';
import { createCanvas } from '@napi-rs/canvas';
import { PDFDocument, rgb } from 'pdf-lib';
import { createWorker } from 'tesseract.js';
import {
  defaultPatterns,
  createCustomPattern,
  findRedactions,
  mergeOverlappingRects,
  groupItemsIntoLines,
  RedactionPattern,
  Rect,
} from './src/lib/redactionEngine';
import { TextItemData } from './src/lib/pdfManager';

// Dynamic import of pdfjs-dist legacy build for Node.js
async function getPdfJs() {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  return pdfjsLib;
}

// Colors for terminal output
const colors = {
  reset: '\x1b[0m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
  green: '\x1b[32m',
  cyan: '\x1b[36m',
  yellow: '\x1b[33m',
  red: '\x1b[31m',
  magenta: '\x1b[35m',
};

function printHelp() {
  console.log(`
${colors.bold}${colors.green}SecurePDF CLI${colors.reset} - Anonymisation & Sécurisation PDF en ligne de commande

${colors.bold}UTILISATION :${colors.reset}
  npx tsx cli.ts <fichier.pdf> [options]
  npm run cli -- <fichier.pdf> [options]

${colors.bold}OPTIONS DE FICHIER :${colors.reset}
  -i, --input <fichier>      Fichier PDF à traiter (peut aussi être passé en premier argument)
  -o, --output <fichier>     Fichier de sortie (par défaut: <nom>_securise.pdf)
  -p, --pages <range>        Pages à traiter (ex: 1, 1-3, 2,4,6) (défaut: toutes)

${colors.bold}RÈGLES D'ANONYMISATION :${colors.reset}
  --all                      Activer TOUTES les détections sensibles (emails, tél, IBAN, NIR, etc.)
  --email                    Masquer les adresses email
  --phone                    Masquer les numéros de téléphone (formats français & internationaux)
  --nir                      Masquer les numéros de Sécurité Sociale (NIR)
  --iban                     Masquer les codes IBAN
  --card                     Masquer les numéros de carte bancaire
  --date                     Masquer les dates (JJ/MM/AAAA)
  -c, --custom <motif>       Masquer un mot-clé ou une regex (ex: "Secret" ou "/[A-Z]{3}\\d{4}/i")
                             (Peut être spécifié plusieurs fois)

${colors.bold}STYLE DE MASQUAGE (NOIR vs FLOU) :${colors.reset}
  --style <black|blur>       Style par défaut des masquages (défaut: black)
  --blur <motif>             Spécifier un motif particulier à FLOUER au lieu de noircir !
                             Exemple: --all --blur email  (floute les emails, noircit le reste)
                             (Peut être répété : --blur phone --blur "Confidentiel")
  --blur-all                 Flouter TOUS les éléments masqués au lieu de les noircir

${colors.bold}RECONNAISSANCE OPTIQUE (OCR) :${colors.reset}
  --ocr                      Exécuter l'OCR local pour détecter le texte dans les pages scannées
  --ocr-lang <langues>       Langues OCR séparées par '+' (défaut: fra+eng)

${colors.bold}SÉCURITÉ & ANTI-LEAK :${colors.reset}
  --rasterize                Aplatit graphiquement les pages en images haute définition (défaut: actif)
  --no-rasterize             Désactive l'aplatissement (masquage vectoriel simple)
  --scale <facteur>          Échelle de rastérisation (défaut: 2.0 pour ~150-200 DPI)
  --strip-metadata           Supprime l'auteur, titre et historique de création (défaut: actif)
  --no-strip-metadata        Conserve les métadonnées

${colors.bold}INSPECTION & ANALYSE :${colors.reset}
  --inspect, --dry-run       Scanne le PDF et affiche les données détectées SANS modifier le fichier
  --dump-text                Affiche le texte brut extrait du PDF dans la console
  -h, --help                 Affiche cette aide détaillée
  -v, --version              Affiche le numéro de version

${colors.bold}EXEMPLES D'UTILISATION :${colors.reset}
  ${colors.dim}# 1. Noircir automatiquement emails et numéros de téléphone avec anti-fuite :${colors.reset}
  npx tsx cli.ts document.pdf --email --phone -o document_anonyme.pdf

  ${colors.dim}# 2. Tout anonymiser, mais en FLOUANT les emails et noircissant le reste :${colors.reset}
  npx tsx cli.ts contrat.pdf --all --blur email -o contrat_clean.pdf

  ${colors.dim}# 3. Traiter un PDF scanné avec l'OCR local :${colors.reset}
  npx tsx cli.ts scan.pdf --ocr --all -o scan_anonyme.pdf

  ${colors.dim}# 4. Flouter un mot-clé précis sur les pages 1 à 3 :${colors.reset}
  npx tsx cli.ts doc.pdf --custom "Projet Alpha" --blur "Projet Alpha" --pages 1-3

  ${colors.dim}# 5. Vérifier ce qui est détecté sans toucher au fichier (Dry Run) :${colors.reset}
  npx tsx cli.ts contrat.pdf --all --inspect
`);
}

// Applies heavy mosaic pixelation to make characters completely indistinct
function applyHeavyMosaicBlur(
  ctx: any,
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

// Parse page range string (e.g. "1,2,4-6") into 0-based page index array
function parsePageRange(rangeStr: string, totalPages: number): number[] {
  const pages = new Set<number>();
  const parts = rangeStr.split(',');

  for (const part of parts) {
    const trimmed = part.trim();
    if (trimmed.includes('-')) {
      const [startStr, endStr] = trimmed.split('-');
      const start = Math.max(1, parseInt(startStr, 10));
      const end = Math.min(totalPages, parseInt(endStr, 10));
      for (let i = start; i <= end; i++) {
        pages.add(i - 1);
      }
    } else {
      const p = parseInt(trimmed, 10);
      if (!isNaN(p) && p >= 1 && p <= totalPages) {
        pages.add(p - 1);
      }
    }
  }

  return Array.from(pages).sort((a, b) => a - b);
}

// Extract text items from PDF page using pdfjs-dist
async function extractTextFromPdfPage(page: any): Promise<TextItemData[]> {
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

// Perform OCR on PDF page in Node.js
async function performOcrOnPdfPageNode(
  page: any,
  lang: string = 'fra+eng',
  worker: any
): Promise<TextItemData[]> {
  const scale = 2.0;
  const viewport = page.getViewport({ scale });

  const canvas = createCanvas(viewport.width, viewport.height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);

  await page.render({ canvasContext: ctx, viewport }).promise;

  const imageBuffer = canvas.toBuffer('image/png');
  const { data } = await worker.recognize(imageBuffer, {}, { blocks: true });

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

// Merge OCR text items with native text items
function mergeTextItems(nativeItems: TextItemData[], ocrItems: TextItemData[]): TextItemData[] {
  if (ocrItems.length === 0) return nativeItems;
  if (nativeItems.length === 0) return ocrItems;

  const merged = [...nativeItems];

  for (const ocr of ocrItems) {
    const ocrCx = ocr.x + ocr.width / 2;
    const ocrCy = ocr.y + ocr.height / 2;

    const isCovered = nativeItems.some((nat) => {
      return (
        ocrCx >= nat.x - 3 &&
        ocrCx <= nat.x + nat.width + 3 &&
        ocrCy >= nat.y - 3 &&
        ocrCy <= nat.y + nat.height + 3
      );
    });

    if (!isCovered) {
      merged.push(ocr);
    }
  }

  return merged;
}

// Node.js implementation of high-definition zero-leak rasterization
async function rasterizePdfNode(
  pdfJsDoc: any,
  redactions: { pageIndex: number; rects: Rect[] }[],
  scale: number = 2.0
): Promise<Uint8Array> {
  const newPdfDoc = await PDFDocument.create();
  const numPages = pdfJsDoc.numPages;

  for (let i = 1; i <= numPages; i++) {
    const pageIndex = i - 1;
    const page = await pdfJsDoc.getPage(i);
    const viewport = page.getViewport({ scale });

    const canvas = createCanvas(Math.floor(viewport.width), Math.floor(viewport.height));
    const ctx = canvas.getContext('2d');

    // Fill solid white background
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    await page.render({ canvasContext: ctx, viewport }).promise;

    // Apply redactions directly on rendered canvas pixels
    const pageEntry = redactions.find((r) => r.pageIndex === pageIndex);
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
          ctx.fillStyle = '#000000';
          ctx.fillRect(rx, ry, rw, rh);
        }
      }
    }

    const pngBuffer = canvas.toBuffer('image/png');
    const embedImage = await newPdfDoc.embedPng(pngBuffer);

    const originalViewport = page.getViewport({ scale: 1.0 });
    const newPage = newPdfDoc.addPage([originalViewport.width, originalViewport.height]);

    newPage.drawImage(embedImage, {
      x: 0,
      y: 0,
      width: originalViewport.width,
      height: originalViewport.height,
    });
  }

  return newPdfDoc.save();
}

async function main() {
  const args = process.argv.slice(2);

  if (args.length === 0 || args.includes('-h') || args.includes('--help')) {
    printHelp();
    process.exit(0);
  }

  if (args.includes('-v') || args.includes('--version')) {
    console.log('SecurePDF CLI v0.1.0');
    process.exit(0);
  }

  // Parse arguments
  let inputPath: string | null = null;
  let outputPath: string | null = null;
  let pageRangeStr: string | null = null;

  let enableAll = false;
  let enableEmail = false;
  let enablePhone = false;
  let enableNir = false;
  let enableIban = false;
  let enableCard = false;
  let enableDate = false;
  const customPatterns: string[] = [];

  let defaultStyle: 'black' | 'blur' = 'black';
  const blurPatterns: string[] = [];
  let blurAll = false;

  let useOcr = false;
  let ocrLang = 'fra+eng';

  let isRasterize = true;
  let scale = 2.0;
  let isStripMetadata = true;

  let isInspect = false;
  let isDumpText = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];

    if (arg === '-i' || arg === '--input') {
      inputPath = args[++i];
    } else if (arg === '-o' || arg === '--output') {
      outputPath = args[++i];
    } else if (arg === '-p' || arg === '--pages') {
      pageRangeStr = args[++i];
    } else if (arg === '--all') {
      enableAll = true;
    } else if (arg === '--email') {
      enableEmail = true;
    } else if (arg === '--phone') {
      enablePhone = true;
    } else if (arg === '--nir') {
      enableNir = true;
    } else if (arg === '--iban') {
      enableIban = true;
    } else if (arg === '--card') {
      enableCard = true;
    } else if (arg === '--date') {
      enableDate = true;
    } else if (arg === '-c' || arg === '--custom') {
      customPatterns.push(args[++i]);
    } else if (arg === '--style') {
      const s = args[++i]?.toLowerCase();
      if (s === 'blur' || s === 'black') defaultStyle = s;
    } else if (arg === '--blur') {
      blurPatterns.push(args[++i]);
    } else if (arg === '--blur-all') {
      blurAll = true;
    } else if (arg === '--ocr') {
      useOcr = true;
    } else if (arg === '--ocr-lang') {
      ocrLang = args[++i];
    } else if (arg === '--rasterize') {
      isRasterize = true;
    } else if (arg === '--no-rasterize' || arg === '--vector-only') {
      isRasterize = false;
    } else if (arg === '--scale') {
      scale = parseFloat(args[++i]) || 2.0;
    } else if (arg === '--strip-metadata') {
      isStripMetadata = true;
    } else if (arg === '--no-strip-metadata') {
      isStripMetadata = false;
    } else if (arg === '--inspect' || arg === '--dry-run') {
      isInspect = true;
    } else if (arg === '--dump-text') {
      isDumpText = true;
    } else if (!arg.startsWith('-') && !inputPath) {
      inputPath = arg;
    }
  }

  if (!inputPath) {
    console.error(`${colors.red}Erreur: Aucun fichier PDF d'entrée spécifié.${colors.reset}`);
    console.log('Utilisez --help pour voir les options disponibles.');
    process.exit(1);
  }

  const resolvedInput = path.resolve(inputPath);
  if (!fs.existsSync(resolvedInput)) {
    console.error(`${colors.red}Erreur: Le fichier "${resolvedInput}" est introuvable.${colors.reset}`);
    process.exit(1);
  }

  if (!outputPath && !isInspect && !isDumpText) {
    const parsed = path.parse(resolvedInput);
    outputPath = path.join(parsed.dir, `${parsed.name}_securise.pdf`);
  }

  console.log(`${colors.cyan}${colors.bold}=== SecurePDF CLI ===${colors.reset}`);
  console.log(`${colors.dim}Document : ${resolvedInput}${colors.reset}`);

  // Load PDF buffer
  const fileBytes = fs.readFileSync(resolvedInput);

  const pdfjsLib = await getPdfJs();
  const pdfJsDoc = await pdfjsLib.getDocument({
    data: new Uint8Array(fileBytes),
  }).promise;

  const totalPages = pdfJsDoc.numPages;
  console.log(`${colors.dim}Pages totales : ${totalPages}${colors.reset}`);

  const targetPages = pageRangeStr
    ? parsePageRange(pageRangeStr, totalPages)
    : Array.from({ length: totalPages }, (_, i) => i);

  console.log(`${colors.dim}Pages ciblées : ${targetPages.map((p) => p + 1).join(', ')}${colors.reset}`);

  // Build pattern list
  const patternsToUse: { pattern: RedactionPattern; style: 'black' | 'blur' }[] = [];

  const checkPatternStyle = (patternName: string, patternRawText?: string): 'black' | 'blur' => {
    if (blurAll) return 'blur';
    const lowerName = patternName.toLowerCase();
    const shouldBlur = blurPatterns.some((bp) => {
      const lowerBp = bp.toLowerCase();
      return (
        lowerName.includes(lowerBp) ||
        (patternRawText && patternRawText.toLowerCase().includes(lowerBp))
      );
    });
    if (shouldBlur) return 'blur';
    return defaultStyle;
  };

  for (const p of defaultPatterns) {
    const isSelected =
      enableAll ||
      (p.name === 'Email' && enableEmail) ||
      (p.name === 'Téléphone' && enablePhone) ||
      (p.name === 'Sécurité Sociale (NIR)' && enableNir) ||
      (p.name === 'IBAN' && enableIban) ||
      (p.name === 'Carte Bancaire' && enableCard) ||
      (p.name === 'Date (JJ/MM/AAAA)' && enableDate);

    if (isSelected) {
      patternsToUse.push({
        pattern: { ...p, enabled: true },
        style: checkPatternStyle(p.name),
      });
    }
  }

  for (const customStr of customPatterns) {
    try {
      const regex = createCustomPattern(customStr);
      patternsToUse.push({
        pattern: { name: `Custom: "${customStr}"`, regex, enabled: true },
        style: checkPatternStyle(customStr, customStr),
      });
    } catch {
      console.warn(`${colors.yellow}Avertissement: Regex invalide "${customStr}", ignorée.${colors.reset}`);
    }
  }

  if (patternsToUse.length === 0 && !isDumpText) {
    console.error(
      `${colors.red}Erreur: Aucune règle de masquage activée. Utilisez --all, --email, --phone, ou --custom <motif>.${colors.reset}`
    );
    process.exit(1);
  }

  console.log(`${colors.bold}Règles actives :${colors.reset}`);
  for (const { pattern, style } of patternsToUse) {
    const styleBadge =
      style === 'blur'
        ? `${colors.yellow}[FLOU]${colors.reset}`
        : `${colors.bold}[NOIR]${colors.reset}`;
    console.log(`  - ${pattern.name} ${styleBadge}`);
  }

  // Initialize OCR worker if requested
  let ocrWorker: any = null;
  if (useOcr) {
    console.log(`${colors.cyan}Initialisation du moteur OCR local (${ocrLang})...${colors.reset}`);
    const langPath = path.resolve(__dirname, 'public/tesseract/lang-data');
    const langs = ocrLang.split('+');
    try {
      ocrWorker = await createWorker(langs, 1, {
        langPath: fs.existsSync(langPath) ? langPath : undefined,
        cachePath: fs.existsSync(langPath) ? langPath : undefined,
        gzip: false,
      });
      console.log(`${colors.green}✓ OCR prêt.${colors.reset}`);
    } catch (err) {
      console.warn(`${colors.yellow}Échec du worker OCR local, tentative par défaut...${colors.reset}`, err);
      ocrWorker = await createWorker(langs, 1);
    }
  }

  const allRedactions: { pageIndex: number; rects: Rect[] }[] = [];
  let totalDetections = 0;

  try {
    for (const pIdx of targetPages) {
      const pageNum = pIdx + 1;
      process.stdout.write(`Analyse page ${pageNum} / ${totalPages}... `);

      const page = await pdfJsDoc.getPage(pageNum);
      let textItems = await extractTextFromPdfPage(page);

      if (useOcr && ocrWorker) {
        process.stdout.write(`(OCR)... `);
        const ocrItems = await performOcrOnPdfPageNode(page, ocrLang, ocrWorker);
        textItems = mergeTextItems(textItems, ocrItems);
      }

      if (isDumpText) {
        console.log(`\n--- Contenu de la Page ${pageNum} ---`);
        const lines = groupItemsIntoLines(textItems);
        for (const line of lines) {
          console.log(line.map((it) => it.str).join(' '));
        }
        continue;
      }

      const pageRects: Rect[] = [];

      for (const { pattern, style } of patternsToUse) {
        const found = findRedactions(textItems, [pattern], style);
        if (found.length > 0) {
          pageRects.push(...found);
        }
      }

      const mergedPageRects = mergeOverlappingRects(pageRects);
      allRedactions.push({ pageIndex: pIdx, rects: mergedPageRects });
      totalDetections += mergedPageRects.length;

      console.log(`${colors.green}${mergedPageRects.length} détection(s)${colors.reset}`);
    }
  } finally {
    if (ocrWorker) {
      await ocrWorker.terminate();
    }
  }

  if (isDumpText) {
    process.exit(0);
  }

  console.log(
    `\n${colors.bold}Total des masquages détectés : ${colors.green}${totalDetections}${colors.reset}`
  );

  if (isInspect) {
    console.log(`\n${colors.cyan}--- Résultat de l'inspection (Dry-Run) ---${colors.reset}`);
    for (const entry of allRedactions) {
      if (entry.rects.length === 0) continue;
      console.log(`${colors.bold}Page ${entry.pageIndex + 1} (${entry.rects.length} zones) :${colors.reset}`);
      for (let i = 0; i < entry.rects.length; i++) {
        const r = entry.rects[i];
        const styleText = r.style === 'blur' ? `${colors.yellow}FLOU${colors.reset}` : 'NOIR';
        console.log(
          `  [#${i + 1}] x:${r.x.toFixed(1)} y:${r.y.toFixed(1)} w:${r.width.toFixed(1)} h:${r.height.toFixed(1)} | Style: ${styleText}`
        );
      }
    }
    console.log(`\n${colors.dim}Aucun fichier n'a été modifié en mode inspection.${colors.reset}`);
    process.exit(0);
  }

  if (totalDetections === 0) {
    console.log(`${colors.yellow}Aucun élément correspondant trouvé à masquer.${colors.reset}`);
    process.exit(0);
  }

  console.log(`\n${colors.cyan}Traitement et génération du fichier sécurisé...${colors.reset}`);

  // 1. Vector redaction with pdf-lib
  const pdfLibDoc = await PDFDocument.load(fileBytes);
  const pdfLibPages = pdfLibDoc.getPages();

  for (const entry of allRedactions) {
    const page = pdfLibPages[entry.pageIndex];
    if (!page) continue;

    for (const rect of entry.rects) {
      if (rect.style !== 'blur') {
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
  }

  let finalPdfBytes = await pdfLibDoc.save();

  // Check if any redactions have blur or if rasterization is enabled
  const hasBlur = allRedactions.some((r) => r.rects.some((b) => b.style === 'blur'));
  const shouldRasterize = isRasterize || hasBlur;

  if (shouldRasterize) {
    console.log(
      `${colors.cyan}Aplatissement graphique haute définition (Zero-Leak, anti-fuite)...${colors.reset}`
    );
    finalPdfBytes = await rasterizePdfNode(pdfJsDoc, allRedactions, scale);
  }

  // Strip metadata if enabled
  if (isStripMetadata) {
    console.log(`${colors.cyan}Purge des métadonnées (auteur, historique)...${colors.reset}`);
    const metaDoc = await PDFDocument.load(finalPdfBytes);
    metaDoc.setTitle('');
    metaDoc.setAuthor('');
    metaDoc.setSubject('');
    metaDoc.setKeywords([]);
    metaDoc.setProducer('');
    metaDoc.setCreator('');
    metaDoc.setCreationDate(new Date(0));
    metaDoc.setModificationDate(new Date(0));
    finalPdfBytes = await metaDoc.save();
  }

  // Save to output file
  const resolvedOutput = path.resolve(outputPath!);
  fs.writeFileSync(resolvedOutput, Buffer.from(finalPdfBytes));

  console.log(`\n${colors.bold}${colors.green}✓ Succès ! Fichier sécurisé généré :${colors.reset}`);
  console.log(`  -> ${resolvedOutput}`);
  console.log(`  (${totalDetections} zones anonymisées sur ${totalPages} pages)\n`);
}

main().catch((err) => {
  console.error(`\n${colors.red}Erreur fatale :${colors.reset}`, err);
  process.exit(1);
});
