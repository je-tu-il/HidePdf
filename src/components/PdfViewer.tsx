"use client";

import React, { useEffect, useRef, useState, useCallback } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import { extractTextFromPage, TextItemData } from '@/lib/pdfManager';
import { Rect } from '@/lib/redactionEngine';
import {
  ZoomIn,
  ZoomOut,
  RotateCcw,
  Trash2,
  Undo2,
  Redo2,
  ScanText,
} from 'lucide-react';

if (typeof window !== 'undefined' && !pdfjsLib.GlobalWorkerOptions.workerSrc) {
  pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdf.worker.mjs';
}

interface PdfViewerProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy | null;
  onTextExtracted: (text: TextItemData[]) => void;
  redactionRects: Rect[];
  onAddManualRedaction: (rect: Rect) => void;
  onUpdateRedaction: (index: number, newRect: Rect) => void;
  onRemoveRedaction: (index: number) => void;
  onClearPageRedactions: () => void;
  pageIndex: number;
  highlightedRect?: Rect | null;
  zoom: number;
  setZoom: React.Dispatch<React.SetStateAction<number>>;
  onUndo: () => void;
  canUndo: boolean;
  onRedo?: () => void;
  canRedo?: boolean;
  onRunOcr?: () => void;
  isOcrRunning?: boolean;
}

function pdfToViewportRect(vp: pdfjsLib.PageViewport, r: Rect) {
  const [p1x, p1y] = vp.convertToViewportPoint(r.x, r.y);
  const [p2x, p2y] = vp.convertToViewportPoint(r.x + r.width, r.y + r.height);
  return {
    x: Math.min(p1x, p2x),
    y: Math.min(p1y, p2y),
    width: Math.abs(p2x - p1x),
    height: Math.abs(p2y - p1y),
  };
}

function viewportToPdfRect(vp: pdfjsLib.PageViewport, r: Rect): Rect {
  const [p1x, p1y] = vp.convertToPdfPoint(r.x, r.y);
  const [p2x, p2y] = vp.convertToPdfPoint(r.x + r.width, r.y + r.height);
  return {
    x: Math.min(p1x, p2x),
    y: Math.min(p1y, p2y),
    width: Math.max(Math.abs(p2x - p1x), 2),
    height: Math.max(Math.abs(p2y - p1y), 2),
  };
}

type ScreenRect = { x: number; y: number; width: number; height: number };

type DragAction =
  | {
      type: 'move';
      index: number;
      startMouseX: number;
      startMouseY: number;
      initialScreen: ScreenRect;
    }
  | {
      type: 'resize';
      handle: string;
      index: number;
      startMouseX: number;
      startMouseY: number;
      initialScreen: ScreenRect;
    };

export default function PdfViewer({
  pdfDoc,
  onTextExtracted,
  redactionRects,
  onAddManualRedaction,
  onUpdateRedaction,
  onRemoveRedaction,
  onClearPageRedactions,
  pageIndex,
  highlightedRect,
  zoom,
  setZoom,
  onUndo,
  canUndo,
  onRedo,
  canRedo,
  onRunOcr,
  isOcrRunning,
}: PdfViewerProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  const highlightRef = useRef<HTMLDivElement>(null);
  const currentRenderTaskRef = useRef<pdfjsLib.RenderTask | null>(null);

  const [viewport, setViewport] = useState<pdfjsLib.PageViewport | null>(null);

  // Rectangle creation state
  const [isDrawing, setIsDrawing] = useState(false);
  const [startDrawPoint, setStartDrawPoint] = useState<{ x: number; y: number } | null>(null);
  const [currentDrawRect, setCurrentDrawRect] = useState<Rect | null>(null);

  // Existing rectangle manipulation state
  const [selectedRedaction, setSelectedRedaction] = useState<number | null>(null);
  const [hoveredRedaction, setHoveredRedaction] = useState<number | null>(null);
  const [dragAction, setDragAction] = useState<DragAction | null>(null);
  const [previewScreenRect, setPreviewScreenRect] = useState<{ index: number; rect: ScreenRect } | null>(null);

  const [isLoadingPage, setIsLoadingPage] = useState(false);
  const [windowWidth, setWindowWidth] = useState<number>(
    typeof window !== 'undefined' ? window.innerWidth : 1200
  );

  // Resize listener
  useEffect(() => {
    const handleResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, []);

  // Smooth scroll to highlighted item
  useEffect(() => {
    if (highlightedRect && highlightRef.current) {
      highlightRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlightedRect]);

  // Deselect redaction when page changes
  useEffect(() => {
    setSelectedRedaction(null);
    setPreviewScreenRect(null);
  }, [pageIndex]);

  // Keyboard Delete key to delete selected redaction
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (selectedRedaction !== null && (e.key === 'Delete' || e.key === 'Backspace')) {
        // Prevent deleting if focus is on an input or textarea
        const active = document.activeElement;
        if (active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA')) return;
        e.preventDefault();
        onRemoveRedaction(selectedRedaction);
        setSelectedRedaction(null);
        setPreviewScreenRect(null);
      } else if (e.key === 'Escape') {
        setSelectedRedaction(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [selectedRedaction, onRemoveRedaction]);

  // Render current page
  useEffect(() => {
    if (!pdfDoc) return;
    let isCancelled = false;

    const renderPage = async () => {
      // Safely cancel and await previous render
      if (currentRenderTaskRef.current) {
        currentRenderTaskRef.current.cancel();
        try {
          await currentRenderTaskRef.current.promise;
        } catch {
          // ignore cancel error
        }
        currentRenderTaskRef.current = null;
      }

      setIsLoadingPage(true);
      try {
        const page = await pdfDoc.getPage(pageIndex + 1);
        if (isCancelled) return;

        const baseVp = page.getViewport({ scale: 1.0 });
        const targetWidth = Math.max(windowWidth - 650, 480);
        const fitScale = targetWidth / baseVp.width;
        const finalScale = fitScale * zoom;

        const vp = page.getViewport({ scale: finalScale });
        if (isCancelled) return;
        setViewport(vp);

        const canvas = canvasRef.current;
        if (!canvas) return;
        const ctx = canvas.getContext('2d', { alpha: false });
        if (!ctx) return;

        // High-DPI (Retina) support
        const dpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
        canvas.width = Math.floor(vp.width * dpr);
        canvas.height = Math.floor(vp.height * dpr);
        canvas.style.width = `${Math.floor(vp.width)}px`;
        canvas.style.height = `${Math.floor(vp.height)}px`;

        const transform = dpr !== 1 ? [dpr, 0, 0, dpr, 0, 0] : undefined;
        // @ts-expect-error canvasContext accepts CanvasRenderingContext2D
        const renderTask = page.render({ canvasContext: ctx, viewport: vp, transform });
        currentRenderTaskRef.current = renderTask;

        await renderTask.promise;
        currentRenderTaskRef.current = null;

        if (isCancelled) return;
        const text = await extractTextFromPage(page);
        onTextExtracted(text);
      } catch (err: any) {
        if (err?.name !== 'RenderingCancelledException') {
          console.error('Rendering error:', err);
        }
      } finally {
        if (!isCancelled) {
          setIsLoadingPage(false);
        }
      }
    };

    renderPage();

    return () => {
      isCancelled = true;
      if (currentRenderTaskRef.current) {
        currentRenderTaskRef.current.cancel();
        currentRenderTaskRef.current = null;
      }
    };
  }, [pdfDoc, pageIndex, zoom, windowWidth, onTextExtracted]);

  // Relative coordinates clamped to canvas
  const getCanvasCoords = useCallback((e: MouseEvent | React.MouseEvent) => {
    if (!containerRef.current) return { x: 0, y: 0 };
    const rect = containerRef.current.getBoundingClientRect();
    const x = Math.max(0, Math.min(e.clientX - rect.left, rect.width));
    const y = Math.max(0, Math.min(e.clientY - rect.top, rect.height));
    return { x, y };
  }, []);

  // Clicking on canvas background starts drawing a NEW rectangle
  const handleCanvasMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return;
    // Deselect any selected redaction
    setSelectedRedaction(null);
    setPreviewScreenRect(null);

    const coords = getCanvasCoords(e);
    setStartDrawPoint(coords);
    setIsDrawing(true);
    setCurrentDrawRect({ x: coords.x, y: coords.y, width: 0, height: 0 });
  };

  // Clicking on existing black box starts MOVING it (does NOT create a new one)
  const handleBoxMouseDown = (e: React.MouseEvent, index: number) => {
    if (e.button !== 0 || !viewport) return;
    e.stopPropagation(); // Do not trigger canvas drawing!

    setSelectedRedaction(index);
    const initialScreen = pdfToViewportRect(viewport, redactionRects[index]);
    setDragAction({
      type: 'move',
      index,
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      initialScreen,
    });
    setPreviewScreenRect({ index, rect: initialScreen });
  };

  // Clicking on a resize handle starts RESIZING it
  const handleResizeHandleMouseDown = (e: React.MouseEvent, index: number, handle: string) => {
    if (e.button !== 0 || !viewport) return;
    e.stopPropagation();

    setSelectedRedaction(index);
    const initialScreen = pdfToViewportRect(viewport, redactionRects[index]);
    setDragAction({
      type: 'resize',
      handle,
      index,
      startMouseX: e.clientX,
      startMouseY: e.clientY,
      initialScreen,
    });
    setPreviewScreenRect({ index, rect: initialScreen });
  };

  // Window-level mouse handling during drawing or moving/resizing
  useEffect(() => {
    const handleWindowMouseMove = (e: MouseEvent) => {
      // 1. Drawing new box
      if (isDrawing && startDrawPoint) {
        const coords = getCanvasCoords(e);
        setCurrentDrawRect({
          x: Math.min(startDrawPoint.x, coords.x),
          y: Math.min(startDrawPoint.y, coords.y),
          width: Math.abs(coords.x - startDrawPoint.x),
          height: Math.abs(coords.y - startDrawPoint.y),
        });
        return;
      }

      // 2. Moving or Resizing existing box
      if (dragAction) {
        const dx = e.clientX - dragAction.startMouseX;
        const dy = e.clientY - dragAction.startMouseY;
        const init = dragAction.initialScreen;

        if (dragAction.type === 'move') {
          // Shift entire box
          const movedRect: ScreenRect = {
            x: init.x + dx,
            y: init.y + dy,
            width: init.width,
            height: init.height,
          };
          setPreviewScreenRect({ index: dragAction.index, rect: movedRect });
        } else if (dragAction.type === 'resize') {
          // Adjust specific sides based on handle direction
          let { x, y, width, height } = init;

          if (dragAction.handle.includes('e')) {
            width = Math.max(6, init.width + dx);
          }
          if (dragAction.handle.includes('w')) {
            const newWidth = Math.max(6, init.width - dx);
            x = init.x + (init.width - newWidth);
            width = newWidth;
          }
          if (dragAction.handle.includes('s')) {
            height = Math.max(6, init.height + dy);
          }
          if (dragAction.handle.includes('n')) {
            const newHeight = Math.max(6, init.height - dy);
            y = init.y + (init.height - newHeight);
            height = newHeight;
          }

          setPreviewScreenRect({
            index: dragAction.index,
            rect: { x, y, width, height },
          });
        }
      }
    };

    const handleWindowMouseUp = (e: MouseEvent) => {
      // 1. Finish Drawing
      if (isDrawing && startDrawPoint && viewport) {
        const coords = getCanvasCoords(e);
        const drawnScreen = {
          x: Math.min(startDrawPoint.x, coords.x),
          y: Math.min(startDrawPoint.y, coords.y),
          width: Math.abs(coords.x - startDrawPoint.x),
          height: Math.abs(coords.y - startDrawPoint.y),
        };

        if (drawnScreen.width > 4 && drawnScreen.height > 4) {
          const pdfRect = viewportToPdfRect(viewport, drawnScreen);
          if (pdfRect.width > 2 && pdfRect.height > 2) {
            onAddManualRedaction({ ...pdfRect, style: 'black' });
          }
        }
        setIsDrawing(false);
        setStartDrawPoint(null);
        setCurrentDrawRect(null);
      }

      // 2. Finish Moving or Resizing
      if (dragAction && previewScreenRect && viewport) {
        const hasMovedOrResized =
          Math.abs(e.clientX - dragAction.startMouseX) > 2 ||
          Math.abs(e.clientY - dragAction.startMouseY) > 2;

        if (hasMovedOrResized) {
          const newPdfRect = viewportToPdfRect(viewport, previewScreenRect.rect);
          const originalStyle = redactionRects[dragAction.index]?.style;
          onUpdateRedaction(dragAction.index, { ...newPdfRect, style: originalStyle });
        }

        setDragAction(null);
        setPreviewScreenRect(null);
      } else if (dragAction) {
        setDragAction(null);
        setPreviewScreenRect(null);
      }
    };

    if (isDrawing || dragAction) {
      window.addEventListener('mousemove', handleWindowMouseMove);
      window.addEventListener('mouseup', handleWindowMouseUp);
    }

    return () => {
      window.removeEventListener('mousemove', handleWindowMouseMove);
      window.removeEventListener('mouseup', handleWindowMouseUp);
    };
  }, [
    isDrawing,
    startDrawPoint,
    dragAction,
    previewScreenRect,
    viewport,
    getCanvasCoords,
    onAddManualRedaction,
    onUpdateRedaction,
  ]);

  return (
    <div className="flex flex-col items-center gap-3 w-full">
      {/* Viewer controls bar */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-900/90 backdrop-blur px-3 py-1.5 rounded-lg border border-slate-800 text-xs shadow-md">
        <button
          onClick={() => setZoom((z) => Math.max(0.5, Number((z - 0.15).toFixed(2))))}
          title="Zoom arrière"
          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <span className="font-mono text-slate-300 w-12 text-center text-xs">
          {Math.round(zoom * 100)}%
        </span>
        <button
          onClick={() => setZoom((z) => Math.min(3.0, Number((z + 0.15).toFixed(2))))}
          title="Zoom avant"
          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          <ZoomIn className="w-4 h-4" />
        </button>
        <button
          onClick={() => setZoom(1.0)}
          title="Réinitialiser zoom (100%)"
          className="p-1 hover:bg-slate-800 rounded text-slate-300 hover:text-white transition-colors cursor-pointer"
        >
          <RotateCcw className="w-3.5 h-3.5" />
        </button>

        <div className="w-px h-4 bg-slate-800 mx-1" />

        <button
          onClick={onUndo}
          disabled={!canUndo}
          title="Annuler (Ctrl+Z)"
          className="flex items-center gap-1 px-2 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded text-slate-300 hover:text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
        >
          <Undo2 className="w-3.5 h-3.5" /> Annuler
        </button>

        {onRedo && (
          <button
            onClick={onRedo}
            disabled={!canRedo}
            title="Rétablir (Ctrl+Y)"
            className="flex items-center gap-1 px-2 py-1 bg-slate-800 hover:bg-slate-700 disabled:opacity-40 rounded text-slate-300 hover:text-white transition-colors cursor-pointer disabled:cursor-not-allowed"
          >
            <Redo2 className="w-3.5 h-3.5" /> Rétablir
          </button>
        )}

        {onRunOcr && (
          <button
            onClick={onRunOcr}
            disabled={isOcrRunning}
            title="Exécuter la reconnaissance OCR sur cette page"
            className="flex items-center gap-1 px-2 py-1 bg-emerald-950/60 hover:bg-emerald-900/60 border border-emerald-800/40 text-emerald-300 rounded transition-colors disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
          >
            <ScanText className={`w-3.5 h-3.5 ${isOcrRunning ? 'animate-spin' : ''}`} />
            {isOcrRunning ? 'OCR en cours...' : 'OCR Page'}
          </button>
        )}

        {redactionRects.length > 0 && (
          <button
            onClick={onClearPageRedactions}
            title="Effacer tous les masquages de cette page"
            className="flex items-center gap-1 px-2 py-1 bg-red-950/50 hover:bg-red-900/60 text-red-300 border border-red-800/40 rounded transition-colors cursor-pointer"
          >
            <Trash2 className="w-3.5 h-3.5" /> Effacer page ({redactionRects.length})
          </button>
        )}
      </div>

      {/* Main Canvas Container */}
      <div
        className="relative shadow-2xl rounded-sm overflow-hidden border border-slate-700 bg-white select-none transition-shadow"
        ref={containerRef}
        onMouseDown={handleCanvasMouseDown}
        style={{
          width: viewport ? Math.floor(viewport.width) : 'auto',
          height: viewport ? Math.floor(viewport.height) : 'auto',
        }}
      >
        <canvas ref={canvasRef} className="block cursor-crosshair" />

        {/* Applied Redactions overlay with exact PDF point mapping */}
        {viewport &&
          redactionRects.map((r, i) => {
            // If currently dragging this box, show live preview rectangle
            const screen =
              previewScreenRect && previewScreenRect.index === i
                ? previewScreenRect.rect
                : pdfToViewportRect(viewport, r);

            const isSelected = selectedRedaction === i;
            const isHovered = hoveredRedaction === i;

            return (
              <div
                key={i}
                onMouseEnter={() => setHoveredRedaction(i)}
                onMouseLeave={() => setHoveredRedaction(null)}
                onMouseDown={(e) => handleBoxMouseDown(e, i)}
                className={`absolute group select-none ${
                  isSelected ? 'ring-2 ring-emerald-500 z-30' : 'z-20'
                }`}
                style={{
                  left: screen.x,
                  top: screen.y,
                  width: screen.width,
                  height: screen.height,
                  backgroundColor: '#000000',
                  opacity: 1, // 100% OPAQUE SOLID BLACK
                  cursor: 'move', // Clicking and dragging MOVES the box
                }}
              >

                {/* 8 Resize Handles when selected or hovered */}
                {(isSelected || isHovered) && (
                  <>
                    {/* Corners */}
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'nw')}
                      className="absolute -top-1.5 -left-1.5 w-3 h-3 bg-white border-2 border-emerald-500 rounded-xs cursor-nwse-resize z-40"
                      title="Redimensionner"
                    />
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'ne')}
                      className="absolute -top-1.5 -right-1.5 w-3 h-3 bg-white border-2 border-emerald-500 rounded-xs cursor-nesw-resize z-40"
                      title="Redimensionner"
                    />
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'se')}
                      className="absolute -bottom-1.5 -right-1.5 w-3 h-3 bg-white border-2 border-emerald-500 rounded-xs cursor-nwse-resize z-40"
                      title="Redimensionner"
                    />
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'sw')}
                      className="absolute -bottom-1.5 -left-1.5 w-3 h-3 bg-white border-2 border-emerald-500 rounded-xs cursor-nesw-resize z-40"
                      title="Redimensionner"
                    />

                    {/* Edges */}
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'n')}
                      className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-3 h-2 bg-white border border-emerald-500 rounded-xs cursor-ns-resize z-40"
                    />
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 's')}
                      className="absolute -bottom-1.5 left-1/2 -translate-x-1/2 w-3 h-2 bg-white border border-emerald-500 rounded-xs cursor-ns-resize z-40"
                    />
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'w')}
                      className="absolute -left-1.5 top-1/2 -translate-y-1/2 w-2 h-3 bg-white border border-emerald-500 rounded-xs cursor-ew-resize z-40"
                    />
                    <div
                      onMouseDown={(e) => handleResizeHandleMouseDown(e, i, 'e')}
                      className="absolute -right-1.5 top-1/2 -translate-y-1/2 w-2 h-3 bg-white border border-emerald-500 rounded-xs cursor-ew-resize z-40"
                    />
                  </>
                )}
              </div>
            );
          })}

        {/* Current Drawing rectangle */}
        {isDrawing && currentDrawRect && (
          <div
            className="absolute border-2 border-emerald-500 bg-emerald-500/25 pointer-events-none z-30"
            style={{
              left: currentDrawRect.x,
              top: currentDrawRect.y,
              width: currentDrawRect.width,
              height: currentDrawRect.height,
            }}
          />
        )}

        {/* Highlighted text item from inspector */}
        {highlightedRect && viewport && (
          (() => {
            const screen = pdfToViewportRect(viewport, highlightedRect);
            return (
              <div
                ref={highlightRef}
                className="absolute border-2 border-amber-400 bg-amber-400/35 animate-pulse pointer-events-none rounded-xs shadow-md z-30"
                style={{
                  left: screen.x,
                  top: screen.y,
                  width: Math.max(screen.width, 8),
                  height: Math.max(screen.height, 8),
                }}
              />
            );
          })()
        )}

        {/* Loading Spinner */}
        {isLoadingPage && (
          <div className="absolute inset-0 bg-slate-900/40 backdrop-blur-xs flex items-center justify-center pointer-events-none z-50">
            <div className="w-8 h-8 border-3 border-emerald-500 border-t-transparent rounded-full animate-spin" />
          </div>
        )}
      </div>
    </div>
  );
}
