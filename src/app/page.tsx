"use client";

import React, { useState, useCallback, useEffect, useMemo, useRef } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import PdfViewer from '@/components/PdfViewer';
import RedactionToolbar from '@/components/RedactionToolbar';
import InspectorPanel from '@/components/InspectorPanel';
import {
  defaultPatterns,
  RedactionPattern,
  findRedactions,
  createCustomPattern,
  mergeOverlappingRects,
  Rect,
} from '@/lib/redactionEngine';
import {
  TextItemData,
  applyRedactions,
  stripMetadata,
  extractTextFromPage,
  reconstructPageText,
} from '@/lib/pdfManager';
import { performOcrOnPdfPage } from '@/lib/ocrEngine';
import { rasterizePdf } from '@/lib/rasterizer';
import {
  saveDocumentToDb,
  getDocumentListFromDb,
  getDocumentFromDb,
  deleteDocumentFromDb,
  SavedDocMeta,
} from '@/lib/storage';
import {
  UploadCloud,
  ChevronLeft,
  ChevronRight,
  ShieldCheck,
  FileText,
  Clock,
  Trash2,
  FolderOpen,
  Plus,
  ArrowRight,
  CheckCircle2,
} from 'lucide-react';

// Configure worker locally
if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
}

type PageRedactions = { pageIndex: number; rects: Rect[] };

// Helper to intelligently merge OCR items with native items without erasing native text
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

export default function Home() {
  const [mounted, setMounted] = useState(false);
  const [view, setView] = useState<'dashboard' | 'editor'>('dashboard');
  const [savedDocs, setSavedDocs] = useState<SavedDocMeta[]>([]);
  const [activeDocId, setActiveDocId] = useState<string | null>(null);

  const [file, setFile] = useState<File | null>(null);
  const [pdfBytes, setPdfBytes] = useState<ArrayBuffer | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [textItems, setTextItems] = useState<TextItemData[]>([]);
  const [pageIndex, setPageIndex] = useState(0);
  const [numPages, setNumPages] = useState(0);
  const [zoom, setZoom] = useState(1.0);

  const [saveStatus, setSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');

  // Cache extracted/OCR text per page index
  const pageTextCache = useRef<Map<number, TextItemData[]>>(new Map());

  const [patterns, setPatterns] = useState<RedactionPattern[]>(defaultPatterns);
  const [customPattern, setCustomPattern] = useState("");
  const [redactions, setRedactions] = useState<PageRedactions[]>([]);

  // Undo / Redo history stacks
  const [undoStack, setUndoStack] = useState<PageRedactions[][]>([]);
  const [redoStack, setRedoStack] = useState<PageRedactions[][]>([]);

  // Security options: rasterization ON by default for true zero-leak sanitization
  const [isRasterize, setIsRasterize] = useState(true);
  const [isStripMetadata, setIsStripMetadata] = useState(true);

  // Loading & export states
  const [isExporting, setIsExporting] = useState(false);
  const [exportProgressText, setExportProgressText] = useState("");
  const [isOcrRunning, setIsOcrRunning] = useState(false);

  const [highlightedRect, setHighlightedRect] = useState<Rect | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  // Auto-save timer ref
  const autoSaveTimerRef = useRef<NodeJS.Timeout | null>(null);

  // Show transient toast
  const notify = useCallback((msg: string) => {
    setToastMessage(msg);
    setTimeout(() => {
      setToastMessage((cur) => (cur === msg ? null : cur));
    }, 3500);
  }, []);

  // Load saved documents from IndexedDB
  const loadSavedDocs = useCallback(async () => {
    try {
      const list = await getDocumentListFromDb();
      setSavedDocs(list);
    } catch (err) {
      console.error("Erreur lors du chargement des documents sauvegardés:", err);
    }
  }, []);

  useEffect(() => {
    setMounted(true);
    loadSavedDocs();
  }, [loadSavedDocs]);

  // Auto-save progressive changes to IndexedDB
  useEffect(() => {
    if (!activeDocId || !pdfBytes || !file) return;

    if (autoSaveTimerRef.current) {
      clearTimeout(autoSaveTimerRef.current);
    }

    setSaveStatus('saving');
    autoSaveTimerRef.current = setTimeout(async () => {
      try {
        await saveDocumentToDb({
          id: activeDocId,
          name: file.name,
          size: file.size || pdfBytes.byteLength,
          updatedAt: Date.now(),
          numPages,
          pdfBytes,
          redactions,
        });
        setSaveStatus('saved');
        loadSavedDocs();
      } catch (err) {
        console.error("Auto-save error:", err);
        setSaveStatus('idle');
      }
    }, 600);

    return () => {
      if (autoSaveTimerRef.current) {
        clearTimeout(autoSaveTimerRef.current);
      }
    };
  }, [redactions, activeDocId, pdfBytes, file, numPages, loadSavedDocs]);

  // Helper to update redactions with history tracking
  const updateRedactionsWithHistory = useCallback(
    (updater: (prev: PageRedactions[]) => PageRedactions[]) => {
      setRedactions((prev) => {
        const next = updater(prev);
        setUndoStack((u) => [...u, prev]);
        setRedoStack([]);
        return next;
      });
    },
    []
  );

  // Undo action
  const handleUndo = useCallback(() => {
    setUndoStack((prevUndo) => {
      if (prevUndo.length === 0) return prevUndo;
      const previousState = prevUndo[prevUndo.length - 1];
      setRedoStack((prevRedo) => [...prevRedo, redactions]);
      setRedactions(previousState);
      return prevUndo.slice(0, -1);
    });
  }, [redactions]);

  // Redo action
  const handleRedo = useCallback(() => {
    setRedoStack((prevRedo) => {
      if (prevRedo.length === 0) return prevRedo;
      const nextState = prevRedo[prevRedo.length - 1];
      setUndoStack((prevUndo) => [...prevUndo, redactions]);
      setRedactions(nextState);
      return prevRedo.slice(0, -1);
    });
  }, [redactions]);

  // Global Keyboard shortcuts: Ctrl+Z (Undo), Ctrl+Y / Ctrl+Shift+Z (Redo)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isCmdOrCtrl = e.ctrlKey || e.metaKey;
      if (isCmdOrCtrl && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) {
          handleRedo();
        } else {
          handleUndo();
        }
      } else if (isCmdOrCtrl && e.key.toLowerCase() === 'y') {
        e.preventDefault();
        handleRedo();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleUndo, handleRedo]);

  // Load new PDF file into memory & proxy
  const loadPdf = async (selectedFile: File) => {
    try {
      const buffer = await selectedFile.arrayBuffer();
      const docId = `doc_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

      pageTextCache.current.clear();
      const doc = await pdfjsLib.getDocument({ data: new Uint8Array(buffer.slice(0)) }).promise;

      setFile(selectedFile);
      setPdfBytes(buffer);
      setPdfDoc(doc);
      setNumPages(doc.numPages);
      setPageIndex(0);
      setRedactions([]);
      setUndoStack([]);
      setRedoStack([]);
      setHighlightedRect(null);
      setZoom(1.0);
      setActiveDocId(docId);
      setView('editor');

      // Save initial record to DB
      await saveDocumentToDb({
        id: docId,
        name: selectedFile.name,
        size: selectedFile.size,
        updatedAt: Date.now(),
        numPages: doc.numPages,
        pdfBytes: buffer,
        redactions: [],
      });
      loadSavedDocs();

      notify(`Fichier "${selectedFile.name}" chargé avec succès (${doc.numPages} pages)`);
    } catch (err) {
      console.error("Failed to load PDF file:", err);
      alert("Impossible de lire ce document PDF.");
    }
  };

  // Open existing document from IndexedDB
  const handleOpenSavedDoc = async (id: string) => {
    try {
      notify("Chargement du document...");
      const doc = await getDocumentFromDb(id);
      if (!doc) {
        alert("Document introuvable.");
        return;
      }

      const restoredFile = new File([doc.pdfBytes], doc.name, { type: 'application/pdf' });
      setFile(restoredFile);
      setPdfBytes(doc.pdfBytes);

      pageTextCache.current.clear();
      const pdfJsDoc = await pdfjsLib.getDocument({ data: new Uint8Array(doc.pdfBytes.slice(0)) }).promise;
      setPdfDoc(pdfJsDoc);
      setNumPages(doc.numPages || pdfJsDoc.numPages);
      setPageIndex(0);
      setRedactions(doc.redactions || []);
      setUndoStack([]);
      setRedoStack([]);
      setHighlightedRect(null);
      setZoom(1.0);
      setActiveDocId(doc.id);
      setView('editor');

      const totalZones = (doc.redactions || []).reduce((acc, r) => acc + r.rects.length, 0);
      notify(`"${doc.name}" ouvert (${totalZones} zone${totalZones > 1 ? 's' : ''} masquée${totalZones > 1 ? 's' : ''})`);
    } catch (err) {
      console.error("Failed to load saved doc:", err);
      alert("Erreur lors de l'ouverture du document.");
    }
  };

  // Delete saved document from IndexedDB
  const handleDeleteSavedDoc = async (id: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (!confirm("Voulez-vous supprimer définitivement ce document de votre historique local ?")) {
      return;
    }
    try {
      await deleteDocumentFromDb(id);
      if (activeDocId === id) {
        setActiveDocId(null);
        setPdfDoc(null);
        setPdfBytes(null);
        setFile(null);
        setRedactions([]);
      }
      loadSavedDocs();
      notify("Document supprimé de l'historique.");
    } catch (err) {
      console.error("Failed to delete document:", err);
      alert("Erreur lors de la suppression.");
    }
  };

  const handleFileDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      const droppedFile = e.dataTransfer.files[0];
      if (droppedFile.type === 'application/pdf' || droppedFile.name.endsWith('.pdf')) {
        loadPdf(droppedFile);
      } else {
        alert("Veuillez déposer un document au format PDF valide.");
      }
    }
  };

  const handleFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    if (e.target.files && e.target.files.length > 0) {
      loadPdf(e.target.files[0]);
    }
  };

  // Called when PdfViewer extracts text from current page
  const handleTextExtracted = useCallback(
    (extractedItems: TextItemData[]) => {
      const cached = pageTextCache.current.get(pageIndex);
      if (cached && cached.length > 0 && extractedItems.length === 0) {
        setTextItems(cached);
        return;
      }

      // Merge if we already had items for this page
      const merged = cached && cached.length > 0 ? mergeTextItems(cached, extractedItems) : extractedItems;
      pageTextCache.current.set(pageIndex, merged);
      setTextItems(merged);
    },
    [pageIndex]
  );

  // Add a manual redaction rectangle
  const handleAddManualRedaction = (rect: Rect) => {
    const styledRect: Rect = {
      ...rect,
      style: 'black',
    };
    updateRedactionsWithHistory((prev) => {
      const exists = prev.find((r) => r.pageIndex === pageIndex);
      if (exists) {
        return prev.map((entry) =>
          entry.pageIndex === pageIndex
            ? { ...entry, rects: mergeOverlappingRects([...entry.rects, styledRect]) }
            : entry
        );
      }
      return [...prev, { pageIndex, rects: [styledRect] }];
    });
  };

  // Update an existing redaction (after moving or resizing)
  const handleUpdateRedaction = (indexToUpdate: number, newRect: Rect) => {
    updateRedactionsWithHistory((prev) =>
      prev.map((entry) => {
        if (entry.pageIndex === pageIndex) {
          return {
            ...entry,
            rects: entry.rects.map((r, idx) => (idx === indexToUpdate ? { ...newRect, style: 'black' } : r)),
          };
        }
        return entry;
      })
    );
  };

  // Delete a specific redaction
  const handleRemoveRedaction = (indexToRemove: number) => {
    updateRedactionsWithHistory((prev) =>
      prev.map((entry) => {
        if (entry.pageIndex === pageIndex) {
          return {
            ...entry,
            rects: entry.rects.filter((_, idx) => idx !== indexToRemove),
          };
        }
        return entry;
      })
    );
  };

  // Unredact item in 1 single click: removes ALL rectangles that touch or cover this item
  const handleUnredactItem = (item: TextItemData) => {
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    updateRedactionsWithHistory((prev) =>
      prev.map((entry) => {
        if (entry.pageIndex === pageIndex) {
          return {
            ...entry,
            rects: entry.rects.filter((r) => {
              const overlaps =
                (item.x < r.x + r.width + 3 &&
                 item.x + item.width > r.x - 3 &&
                 item.y < r.y + r.height + 3 &&
                 item.y + item.height > r.y - 3) ||
                (cx >= r.x - 3 &&
                 cx <= r.x + r.width + 3 &&
                 cy >= r.y - 3 &&
                 cy <= r.y + r.height + 3);
              return !overlaps;
            }),
          };
        }
        return entry;
      })
    );
    notify(`Démasqué : "${item.str.slice(0, 25)}"`);
  };

  // Clear all redactions on current page
  const handleClearPageRedactions = () => {
    updateRedactionsWithHistory((prev) =>
      prev.map((entry) =>
        entry.pageIndex === pageIndex ? { ...entry, rects: [] } : entry
      )
    );
    notify(`Masquages de la page ${pageIndex + 1} effacés.`);
  };

  // Clear all redactions across all pages
  const handleClearAllRedactions = () => {
    updateRedactionsWithHistory(() => []);
    notify("Tous les masquages ont été réinitialisés.");
  };

  // Toggle pattern
  const handleTogglePattern = (name: string) => {
    setPatterns((prev) =>
      prev.map((p) => (p.name === name ? { ...p, enabled: !p.enabled } : p))
    );
  };

  // Add custom keyword or regex
  const handleAddCustomPattern = (patternText: string) => {
    try {
      const regex = createCustomPattern(patternText);
      setPatterns((prev) => [
        ...prev,
        {
          name: patternText,
          regex,
          enabled: true,
        },
      ]);
      notify(`Règle "${patternText}" ajoutée.`);
    } catch {
      alert("Expression régulière invalide.");
    }
  };

  // Remove pattern
  const handleRemovePattern = (name: string) => {
    setPatterns((prev) => prev.filter((p) => p.name !== name));
  };

  // Run OCR on current page or all pages
  const handleRunOcr = async (allPages: boolean = false) => {
    if (!pdfDoc) return;
    setIsOcrRunning(true);

    try {
      if (!allPages) {
        notify(`Lancement de l'OCR sur la page ${pageIndex + 1}...`);
        const page = await pdfDoc.getPage(pageIndex + 1);
        const ocrItems = await performOcrOnPdfPage(page);

        // Intelligent merge with existing items so native text is NEVER erased!
        const existing = pageTextCache.current.get(pageIndex) || textItems;
        const merged = mergeTextItems(existing, ocrItems);

        pageTextCache.current.set(pageIndex, merged);
        setTextItems(merged);
        notify(`OCR terminé : ${ocrItems.length} mot(s) détecté(s) sur la page ${pageIndex + 1} (${merged.length} au total)`);
      } else {
        setIsExporting(true);
        let totalWords = 0;

        for (let i = 1; i <= pdfDoc.numPages; i++) {
          const pIdx = i - 1;
          setExportProgressText(`Reconnaissance OCR de la page ${i} / ${pdfDoc.numPages}...`);
          const page = await pdfDoc.getPage(i);
          const ocrItems = await performOcrOnPdfPage(page);

          const existing = pageTextCache.current.get(pIdx) || [];
          const merged = mergeTextItems(existing, ocrItems);
          pageTextCache.current.set(pIdx, merged);
          totalWords += ocrItems.length;

          if (pIdx === pageIndex) {
            setTextItems(merged);
          }
        }

        notify(`OCR intégral terminé : ${totalWords} mot(s) reconnus à travers le document.`);
      }
    } catch (err) {
      console.error("OCR execution error:", err);
      alert("Erreur lors de l'exécution de l'OCR. Consultez la console.");
    } finally {
      setIsOcrRunning(false);
      setIsExporting(false);
      setExportProgressText("");
    }
  };

  // Quick auto-redact for specific types (Email, Phone, All)
  const handleQuickRedact = (type: 'email' | 'phone' | 'all') => {
    let targetPatterns: RedactionPattern[] = [];
    if (type === 'email') {
      targetPatterns = patterns.filter((p) => p.name === 'Email');
    } else if (type === 'phone') {
      targetPatterns = patterns.filter((p) => p.name === 'Téléphone');
    } else {
      targetPatterns = patterns.filter((p) => p.enabled);
    }

    if (targetPatterns.length === 0) {
      notify("Aucune règle de détection correspondante.");
      return;
    }

    if (textItems.length === 0) {
      const runOcrChoice = confirm(
        "Aucun texte détecté sur cette page (image scannée). Voulez-vous exécuter l'OCR pour détecter le texte ?"
      );
      if (runOcrChoice) {
        handleRunOcr(false);
      }
      return;
    }

    const foundRects = findRedactions(textItems, targetPatterns, 'black');
    if (foundRects.length === 0) {
      notify(
        `Aucun ${type === 'email' ? 'email' : type === 'phone' ? 'numéro de téléphone' : 'élément'} détecté sur cette page.`
      );
      return;
    }

    updateRedactionsWithHistory((prev) => {
      const pageEntry = prev.find((r) => r.pageIndex === pageIndex);
      if (pageEntry) {
        return prev.map((e) =>
          e.pageIndex === pageIndex
            ? { ...e, rects: mergeOverlappingRects([...e.rects, ...foundRects]) }
            : e
        );
      }
      return [...prev, { pageIndex, rects: foundRects }];
    });

    notify(
      `${foundRects.length} ${
        type === 'email' ? 'email(s)' : type === 'phone' ? 'téléphone(s)' : 'élément(s)'
      } masqué(s).`
    );
  };

  // Auto-redact page or all pages
  const handleApplyAutoRedaction = async (allPages: boolean) => {
    const activePatterns = patterns.filter((p) => p.enabled);
    if (activePatterns.length === 0) {
      alert("Veuillez cocher au moins une règle de détection.");
      return;
    }

    if (!allPages) {
      // Current page only
      const currentItems = textItems;
      if (currentItems.length === 0) {
        const runOcrChoice = confirm(
          "Aucun texte détecté sur cette page (image scannée). Voulez-vous exécuter l'OCR pour détecter le texte avant de masquer ?"
        );
        if (runOcrChoice) {
          await handleRunOcr(false);
        }
        return;
      }

      const foundRects = findRedactions(currentItems, activePatterns, 'black');
      if (foundRects.length === 0) {
        notify("Aucun élément correspondant trouvé sur cette page.");
        return;
      }

      updateRedactionsWithHistory((prev) => {
        const pageEntry = prev.find((r) => r.pageIndex === pageIndex);
        if (pageEntry) {
          return prev.map((e) =>
            e.pageIndex === pageIndex
              ? { ...e, rects: mergeOverlappingRects([...e.rects, ...foundRects]) }
              : e
          );
        }
        return [...prev, { pageIndex, rects: foundRects }];
      });
      notify(`${foundRects.length} masquage(s) ajouté(s) sur la page actuelle.`);
    } else {
      // All pages
      if (!pdfDoc) return;
      setIsExporting(true);
      setExportProgressText("Analyse et détection sur toutes les pages...");

      try {
        let totalFound = 0;
        const newPageRedactions: PageRedactions[] = [];

        for (let i = 1; i <= pdfDoc.numPages; i++) {
          const pIdx = i - 1;
          let pageItems = pageTextCache.current.get(pIdx);

          if (!pageItems || pageItems.length === 0) {
            const page = await pdfDoc.getPage(i);
            pageItems = await extractTextFromPage(page);
            pageTextCache.current.set(pIdx, pageItems);
          }

          const pageRects = findRedactions(pageItems, activePatterns, 'black');
          if (pageRects.length > 0) {
            totalFound += pageRects.length;
            newPageRedactions.push({ pageIndex: pIdx, rects: pageRects });
          }
        }

        if (totalFound === 0) {
          notify("Aucun élément correspondant détecté dans l'ensemble du document.");
          return;
        }

        updateRedactionsWithHistory((prev) => {
          const merged = prev.map((e) => ({ ...e, rects: [...e.rects] }));
          for (const incoming of newPageRedactions) {
            const existing = merged.find((r) => r.pageIndex === incoming.pageIndex);
            if (existing) {
              existing.rects = mergeOverlappingRects([...existing.rects, ...incoming.rects]);
            } else {
              merged.push(incoming);
            }
          }
          return merged;
        });

        notify(`${totalFound} masquage(s) appliqué(s) à travers le document.`);
      } catch (err) {
        console.error("Error auto-redacting document:", err);
      } finally {
        setIsExporting(false);
        setExportProgressText("");
      }
    }
  };

  // Inspect item click -> scroll to view & temporary highlight
  const handleItemClick = (item: TextItemData) => {
    setHighlightedRect({
      x: item.x,
      y: item.y,
      width: item.width,
      height: item.height,
    });
    setTimeout(() => setHighlightedRect(null), 3500);
  };

  // Redact directly from Inspector
  const handleRedactFromInspector = (item: TextItemData) => {
    const paddingY = item.height * 0.18;
    const newRect: Rect = {
      x: Math.max(0, item.x - 1),
      y: Math.max(0, item.y - paddingY),
      width: item.width + 2,
      height: item.height + paddingY * 2,
      style: 'black',
    };
    updateRedactionsWithHistory((prev) => {
      const exists = prev.find((r) => r.pageIndex === pageIndex);
      if (exists) {
        return prev.map((entry) =>
          entry.pageIndex === pageIndex
            ? { ...entry, rects: mergeOverlappingRects([...entry.rects, newRect]) }
            : entry
        );
      }
      return [...prev, { pageIndex, rects: [newRect] }];
    });
    notify(`Masquage appliqué sur "${item.str.slice(0, 20)}..."`);
  };

  // Copy full document text with real line breaks
  const copyAllText = async () => {
    if (!pdfDoc) return;
    try {
      const parts: string[] = [];
      for (let i = 1; i <= pdfDoc.numPages; i++) {
        const pIdx = i - 1;
        let items = pageTextCache.current.get(pIdx);
        if (!items || items.length === 0) {
          const page = await pdfDoc.getPage(i);
          items = await extractTextFromPage(page);
          pageTextCache.current.set(pIdx, items);
        }

        const pageFormatted = reconstructPageText(items);
        if (pageFormatted.trim()) {
          parts.push(`--- Page ${i} ---\n` + pageFormatted);
        }
      }

      if (parts.length === 0) {
        notify("Aucun texte à copier. Essayez de lancer l'OCR si le PDF est scanné.");
        return;
      }

      await navigator.clipboard.writeText(parts.join('\n\n'));
      notify("Texte intégral du document copié dans le presse-papier !");
    } catch (err) {
      console.error(err);
      alert("Erreur lors de la copie du texte.");
    }
  };

  // Export processed PDF
  const handleExport = async () => {
    if (!pdfBytes) return;
    setIsExporting(true);
    setExportProgressText("Application des masquages vectoriels...");

    try {
      // 1. Vector redaction with pdf-lib (solid black vector blocks)
      let processedBytes: Uint8Array = await applyRedactions(pdfBytes, redactions);

      // 2. Full rasterization if enabled (Zero-Leak)
      if (isRasterize) {
        setExportProgressText("Aplatissement graphique haute définition (anti-leak)...");
        processedBytes = await rasterizePdf(processedBytes, 2.0, redactions, (cur, total) => {
          setExportProgressText(`Aplatissement de la page ${cur} / ${total}...`);
        });
      }

      // 3. Strip metadata if enabled
      if (isStripMetadata) {
        setExportProgressText("Purge des métadonnées...");
        processedBytes = await stripMetadata(processedBytes);
      }

      // 4. Download file
      const blob = new Blob([processedBytes.buffer as ArrayBuffer], { type: 'application/pdf' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `securise_${file?.name || 'document.pdf'}`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      notify("PDF sécurisé téléchargé avec succès !");
    } catch (e) {
      console.error("Export failed", e);
      alert("Échec de l'exportation du PDF. Consultez la console pour plus d'informations.");
    } finally {
      setIsExporting(false);
      setExportProgressText("");
    }
  };

  // Count total active redactions across document
  const totalRedactionsCount = useMemo(() => {
    return redactions.reduce((acc, r) => acc + r.rects.length, 0);
  }, [redactions]);

  const currentPageRedactions = useMemo(() => {
    return redactions.find((r) => r.pageIndex === pageIndex)?.rects || [];
  }, [redactions, pageIndex]);

  // Client hydration check with suppressHydrationWarning to eliminate browser extension warnings
  if (!mounted) {
    return (
      <div suppressHydrationWarning className="min-h-screen bg-slate-950 text-slate-100 flex items-center justify-center">
        <div className="w-8 h-8 border-2 border-emerald-500 border-t-transparent rounded-full animate-spin" />
      </div>
    );
  }

  return (
    <div suppressHydrationWarning className="flex h-screen w-full bg-slate-950 text-slate-100 overflow-hidden font-sans">
      {view === 'dashboard' ? (
        /* ========================================================= */
        /*                   DASHBOARD (ACCUEIL) VIEW                */
        /* ========================================================= */
        <div suppressHydrationWarning className="flex-1 flex flex-col bg-slate-950 overflow-y-auto custom-scrollbar">
          {/* Dashboard Header */}
          <header className="border-b border-slate-800 bg-slate-900/80 backdrop-blur px-8 py-5 flex items-center justify-between shrink-0 sticky top-0 z-30">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-emerald-500 to-teal-700 flex items-center justify-center text-white shadow-lg shadow-emerald-950/40">
                <ShieldCheck className="w-6 h-6" />
              </div>
              <div>
                <h1 className="text-lg font-bold text-white tracking-tight flex items-center gap-2">
                  Tableau de bord
                  <span className="text-[10px] font-mono uppercase bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-0.5 rounded-full">
                    100% Local
                  </span>
                </h1>
                <p className="text-xs text-slate-400">
                  Historique de vos documents sécurisés et anonymisés dans votre navigateur
                </p>
              </div>
            </div>

            <div className="flex items-center gap-3">
              {pdfBytes && (
                <button
                  onClick={() => setView('editor')}
                  className="flex items-center gap-2 px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 hover:text-white rounded-lg text-xs font-semibold border border-slate-700 transition-all cursor-pointer shadow-sm"
                >
                  <ArrowRight className="w-4 h-4 text-emerald-400" />
                  Reprendre l&apos;édition
                </button>
              )}

              <div>
                <input
                  type="file"
                  accept="application/pdf"
                  onChange={handleFileSelect}
                  className="hidden"
                  id="dashboard-file-input"
                />
                <label
                  htmlFor="dashboard-file-input"
                  className="flex items-center gap-2 bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold px-4 py-2 rounded-lg shadow-lg shadow-emerald-950/40 transition-all cursor-pointer"
                >
                  <Plus className="w-4 h-4" />
                  Nouveau document
                </label>
              </div>
            </div>
          </header>

          {/* Dashboard Content */}
          <main className="flex-1 max-w-6xl w-full mx-auto p-8 space-y-8">
            {/* Quick Upload Banner */}
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleFileDrop}
              className="p-8 rounded-2xl border-2 border-dashed border-slate-800 bg-slate-900/30 hover:border-emerald-500/50 hover:bg-emerald-950/5 transition-all text-center flex flex-col items-center justify-center cursor-pointer group"
              onClick={() => document.getElementById('dashboard-file-input')?.click()}
            >
              <div className="w-12 h-12 rounded-xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-400 flex items-center justify-center mb-3 group-hover:scale-110 transition-transform">
                <UploadCloud className="w-6 h-6" />
              </div>
              <h2 className="text-base font-semibold text-white mb-1">
                Déposez un nouveau document PDF ici
              </h2>
              <p className="text-xs text-slate-400 max-w-md">
                Glissez-déposez ou cliquez pour parcourir. Les fichiers sont traités et conservés uniquement dans votre stockage local.
              </p>
            </div>

            {/* Document History Section */}
            <div>
              <div className="flex items-center justify-between mb-4">
                <div className="flex items-center gap-2">
                  <Clock className="w-4 h-4 text-slate-400" />
                  <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-300">
                    Historique des documents ({savedDocs.length})
                  </h2>
                </div>
                {savedDocs.length > 0 && (
                  <span className="text-xs text-slate-500">
                    Modifications enregistrées automatiquement au fur et à mesure
                  </span>
                )}
              </div>

              {savedDocs.length === 0 ? (
                <div className="p-12 text-center rounded-2xl border border-slate-800/80 bg-slate-900/20">
                  <FolderOpen className="w-10 h-10 text-slate-600 mx-auto mb-3" />
                  <p className="text-sm text-slate-400 font-medium">
                    Aucun document dans votre historique pour le moment
                  </p>
                  <p className="text-xs text-slate-500 mt-1">
                    Les documents que vous ouvrez seront sauvegardés ici pour vous permettre d&apos;y revenir à tout moment.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                  {savedDocs.map((doc) => {
                    const totalZones = (doc.redactions || []).reduce(
                      (acc, r) => acc + r.rects.length,
                      0
                    );
                    const formattedDate = new Date(doc.updatedAt).toLocaleDateString('fr-FR', {
                      day: '2-digit',
                      month: '2-digit',
                      year: 'numeric',
                      hour: '2-digit',
                      minute: '2-digit',
                    });
                    const sizeKb = (doc.size / 1024).toFixed(0);

                    return (
                      <div
                        key={doc.id}
                        onClick={() => handleOpenSavedDoc(doc.id)}
                        className={`p-5 rounded-xl border transition-all cursor-pointer group flex flex-col justify-between ${
                          activeDocId === doc.id
                            ? 'border-emerald-500/50 bg-slate-900/90 shadow-lg shadow-emerald-950/20'
                            : 'border-slate-800 bg-slate-900/40 hover:border-slate-700 hover:bg-slate-900/70'
                        }`}
                      >
                        <div>
                          <div className="flex items-start justify-between gap-3 mb-3">
                            <div className="flex items-center gap-2.5 min-w-0">
                              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
                                <FileText className="w-4 h-4" />
                              </div>
                              <div className="min-w-0">
                                <h3
                                  className="text-xs font-semibold text-white truncate group-hover:text-emerald-400 transition-colors"
                                  title={doc.name}
                                >
                                  {doc.name}
                                </h3>
                                <div className="text-[11px] text-slate-500 flex items-center gap-1.5 mt-0.5">
                                  <span>{formattedDate}</span>
                                  <span>•</span>
                                  <span>{sizeKb} Ko</span>
                                </div>
                              </div>
                            </div>

                            <button
                              onClick={(e) => handleDeleteSavedDoc(doc.id, e)}
                              className="p-1.5 text-slate-500 hover:text-rose-400 hover:bg-rose-950/30 rounded-lg transition-colors cursor-pointer shrink-0"
                              title="Supprimer définitivement ce document"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </div>

                          <div className="flex items-center gap-2 flex-wrap mb-4">
                            <span className="text-[11px] bg-slate-800 text-slate-300 px-2 py-0.5 rounded-md border border-slate-700/60 font-mono">
                              {doc.numPages} page{doc.numPages > 1 ? 's' : ''}
                            </span>
                            <span
                              className={`text-[11px] px-2 py-0.5 rounded-md border font-mono ${
                                totalZones > 0
                                  ? 'bg-emerald-950/30 text-emerald-300 border-emerald-800/40'
                                  : 'bg-slate-800/60 text-slate-400 border-slate-700/40'
                              }`}
                            >
                              {totalZones} zone{totalZones > 1 ? 's' : ''} masquée{totalZones > 1 ? 's' : ''}
                            </span>
                          </div>
                        </div>

                        <div className="pt-3 border-t border-slate-800/80 flex items-center justify-between text-xs font-semibold text-emerald-400 group-hover:text-emerald-300">
                          <span>Ouvrir &amp; Modifier</span>
                          <ArrowRight className="w-3.5 h-3.5 group-hover:translate-x-1 transition-transform" />
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </main>
        </div>
      ) : (
        /* ========================================================= */
        /*                     EDITOR VIEW                           */
        /* ========================================================= */
        <>
          {/* Left Sidebar Toolbar */}
          <RedactionToolbar
            patterns={patterns}
            onTogglePattern={handleTogglePattern}
            onAddCustomPattern={handleAddCustomPattern}
            onRemovePattern={handleRemovePattern}
            onApplyAutoRedaction={handleApplyAutoRedaction}
            onQuickRedact={handleQuickRedact}
            onClearAllRedactions={handleClearAllRedactions}
            totalRedactionsCount={totalRedactionsCount}
            onExport={handleExport}
            isRasterize={isRasterize}
            onToggleRasterize={() => setIsRasterize(!isRasterize)}
            stripMetadata={isStripMetadata}
            onToggleStripMetadata={() => setIsStripMetadata(!isStripMetadata)}
            customPattern={customPattern}
            onChangeCustomPattern={setCustomPattern}
            onCopyAllText={copyAllText}
            numPages={numPages}
            hasFile={!!pdfBytes}
            onRunOcr={handleRunOcr}
            isOcrRunning={isOcrRunning}
            onGoHome={() => setView('dashboard')}
          />

          {/* Center Main Stage */}
          <main className="flex-1 flex flex-col relative min-w-0 bg-slate-950">
            {/* Navigation & File Header */}
            <header className="h-14 border-b border-slate-800 flex items-center justify-between px-6 bg-slate-900/90 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <button
                  onClick={() => setView('dashboard')}
                  className="px-2.5 py-1 text-xs font-medium text-slate-400 hover:text-white bg-slate-800/80 hover:bg-slate-700/80 rounded-md border border-slate-700 transition-colors flex items-center gap-1.5 cursor-pointer"
                  title="Retour au tableau de bord"
                >
                  <ChevronLeft className="w-3.5 h-3.5" />
                  Accueil
                </button>

                <div className="h-4 w-px bg-slate-800" />

                <div className="text-sm font-medium text-slate-200 truncate max-w-sm flex items-center gap-2">
                  {file ? (
                    <>
                      <FileText className="w-4 h-4 text-emerald-400 shrink-0" />
                      <span className="truncate">{file.name}</span>
                    </>
                  ) : (
                    <span className="text-slate-500 italic">Aucun document chargé</span>
                  )}
                </div>

                {totalRedactionsCount > 0 && (
                  <span className="text-xs bg-slate-800 text-slate-300 px-2 py-0.5 rounded-full border border-slate-700 font-mono">
                    {totalRedactionsCount} zone{totalRedactionsCount > 1 ? 's' : ''}
                  </span>
                )}

                {/* Progressive Auto-save indicator */}
                {saveStatus === 'saving' ? (
                  <span className="text-[11px] text-slate-400 flex items-center gap-1 animate-pulse">
                    Enregistrement...
                  </span>
                ) : saveStatus === 'saved' ? (
                  <span className="text-[11px] text-emerald-400/80 flex items-center gap-1">
                    <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                    Enregistré
                  </span>
                ) : null}
              </div>

              {numPages > 0 && (
                <div className="flex items-center gap-2">
                  <button
                    disabled={pageIndex === 0}
                    onClick={() => setPageIndex((p) => Math.max(0, p - 1))}
                    className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-md disabled:opacity-40 text-slate-300 hover:text-white transition-colors border border-slate-700/60 cursor-pointer disabled:cursor-not-allowed"
                    title="Page précédente"
                  >
                    <ChevronLeft className="w-4 h-4" />
                  </button>
                  <div className="px-3 py-1 bg-slate-950/80 rounded-md text-xs font-mono border border-slate-800 text-slate-300">
                    {pageIndex + 1} / {numPages}
                  </div>
                  <button
                    disabled={pageIndex >= numPages - 1}
                    onClick={() => setPageIndex((p) => Math.min(numPages - 1, p + 1))}
                    className="p-1.5 bg-slate-800 hover:bg-slate-700 rounded-md disabled:opacity-40 text-slate-300 hover:text-white transition-colors border border-slate-700/60 cursor-pointer disabled:cursor-not-allowed"
                    title="Page suivante"
                  >
                    <ChevronRight className="w-4 h-4" />
                  </button>
                </div>
              )}
            </header>

            {/* PDF Stage View */}
            <div
              className="flex-1 overflow-auto p-6 flex justify-center items-start custom-scrollbar"
              onDragOver={(e) => e.preventDefault()}
              onDrop={handleFileDrop}
            >
              {pdfBytes && pdfDoc ? (
                <PdfViewer
                  pdfDoc={pdfDoc}
                  pageIndex={pageIndex}
                  onTextExtracted={handleTextExtracted}
                  redactionRects={currentPageRedactions}
                  onAddManualRedaction={handleAddManualRedaction}
                  onUpdateRedaction={handleUpdateRedaction}
                  onRemoveRedaction={handleRemoveRedaction}
                  onClearPageRedactions={handleClearPageRedactions}
                  highlightedRect={highlightedRect}
                  zoom={zoom}
                  setZoom={setZoom}
                  onUndo={handleUndo}
                  canUndo={undoStack.length > 0}
                  onRedo={handleRedo}
                  canRedo={redoStack.length > 0}
                  onRunOcr={() => handleRunOcr(false)}
                  isOcrRunning={isOcrRunning}
                />
              ) : (
                <div className="m-auto text-center max-w-md p-8 rounded-2xl border-2 border-dashed border-slate-800 bg-slate-900/40">
                  <div className="w-14 h-14 bg-emerald-500/10 border border-emerald-500/30 rounded-2xl mx-auto flex items-center justify-center text-emerald-400 mb-4 shadow-inner">
                    <UploadCloud className="w-7 h-7" />
                  </div>
                  <h2 className="text-lg font-semibold text-white mb-1">
                    Déposer un document PDF
                  </h2>
                  <p className="text-xs text-slate-400 mb-6 leading-relaxed">
                    Le traitement est exécuté à 100% dans votre navigateur. Aucun octet n&apos;est transmis sur un serveur distant.
                  </p>

                  <div>
                    <input
                      type="file"
                      accept="application/pdf"
                      onChange={handleFileSelect}
                      className="hidden"
                      id="pdf-file-input"
                    />
                    <label
                      htmlFor="pdf-file-input"
                      className="cursor-pointer bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-semibold px-6 py-2.5 rounded-lg shadow-lg shadow-emerald-950/40 transition-all inline-block"
                    >
                      Sélectionner un fichier PDF
                    </label>
                  </div>
                </div>
              )}
            </div>

            {/* Global Toast Notification */}
            {toastMessage && (
              <div className="absolute bottom-6 left-1/2 -translate-x-1/2 z-50 bg-slate-800 text-white text-xs px-4 py-2 rounded-full border border-slate-700 shadow-2xl flex items-center gap-2 animate-bounce">
                <ShieldCheck className="w-4 h-4 text-emerald-400" />
                <span>{toastMessage}</span>
              </div>
            )}

            {/* Loading Overlay */}
            {isExporting && (
              <div className="absolute inset-0 bg-slate-950/85 backdrop-blur-xs flex flex-col items-center justify-center z-50">
                <div className="w-10 h-10 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin mb-4" />
                <div className="text-emerald-400 text-base font-semibold">
                  {exportProgressText || 'Sécurisation et traitement du document...'}
                </div>
                <div className="text-xs text-slate-400 mt-1">Veuillez patienter quelques instants</div>
              </div>
            )}
          </main>

          {/* Right Sidebar: Inspector */}
          {pdfBytes && (
            <InspectorPanel
              textItems={textItems}
              redactionRects={currentPageRedactions}
              onItemClick={handleItemClick}
              onRedactItem={handleRedactFromInspector}
              onUnredactItem={handleUnredactItem}
              onRunOcr={() => handleRunOcr(false)}
              isOcrRunning={isOcrRunning}
            />
          )}
        </>
      )}
    </div>
  );
}
