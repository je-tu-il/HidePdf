"use client";

import React, { useState, useMemo } from 'react';
import { TextItemData } from '@/lib/pdfManager';
import { Rect } from '@/lib/redactionEngine';
import { Search, AlertTriangle, Eye, ShieldAlert, EyeOff, ScanText } from 'lucide-react';

interface InspectorProps {
  textItems: TextItemData[];
  redactionRects: Rect[];
  onItemClick: (item: TextItemData) => void;
  onRedactItem: (item: TextItemData) => void;
  onUnredactItem: (item: TextItemData) => void;
  onRunOcr?: () => void;
  isOcrRunning?: boolean;
}

export default function InspectorPanel({
  textItems,
  redactionRects,
  onItemClick,
  onRedactItem,
  onUnredactItem,
  onRunOcr,
  isOcrRunning,
}: InspectorProps) {
  const [filter, setFilter] = useState('');
  const [onlySuspicious, setOnlySuspicious] = useState(false);

  // Check if a text item is covered by any existing redaction
  const isItemRedacted = (item: TextItemData): boolean => {
    const cx = item.x + item.width / 2;
    const cy = item.y + item.height / 2;
    return redactionRects.some(
      (r) =>
        (item.x < r.x + r.width + 3 &&
         item.x + item.width > r.x - 3 &&
         item.y < r.y + r.height + 3 &&
         item.y + item.height > r.y - 3) ||
        (cx >= r.x - 3 &&
         cx <= r.x + r.width + 3 &&
         cy >= r.y - 3 &&
         cy <= r.y + r.height + 3)
    );
  };

  // Heuristic for prompt injections, hidden text, micro-fonts
  const isSuspicious = (item: TextItemData) => {
    if (!item.str || item.str.trim() === '') return false;
    if (item.height < 4 || item.width < 1) return true;
    const lower = item.str.toLowerCase();
    return (
      lower.includes('ignore previous') ||
      lower.includes('system prompt') ||
      lower.includes('assistant:') ||
      lower.includes('hidden') ||
      lower.includes('instruction')
    );
  };

  const suspiciousCount = useMemo(
    () => textItems.filter(isSuspicious).length,
    [textItems]
  );

  const filteredItems = useMemo(() => {
    return textItems.filter((item) => {
      if (item.str.trim() === '') return false;
      if (onlySuspicious && !isSuspicious(item)) return false;
      if (filter && !item.str.toLowerCase().includes(filter.toLowerCase())) return false;
      return true;
    });
  }, [textItems, filter, onlySuspicious]);

  return (
    <div className="w-80 bg-slate-900 p-4 border-l border-slate-800 flex flex-col h-full text-slate-300 select-none">
      {/* Header */}
      <div className="mb-3">
        <div className="flex items-center justify-between">
          <h3 className="font-semibold text-xs uppercase tracking-wider text-slate-300">
            Texte Détecté
          </h3>
          {suspiciousCount > 0 && (
            <span className="inline-flex items-center gap-1 text-[10px] bg-red-950/60 border border-red-500/40 text-red-300 font-mono px-1.5 py-0.5 rounded-full">
              <AlertTriangle className="w-2.5 h-2.5" />
              {suspiciousCount} suspect{suspiciousCount > 1 ? 's' : ''}
            </span>
          )}
        </div>
      </div>

      {/* Search and Filters */}
      <div className="space-y-2 mb-3">
        <div className="relative">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-slate-500" />
          <input
            type="text"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filtrer dans la page..."
            className="w-full bg-slate-950/80 border border-slate-700/80 rounded-lg pl-8 pr-2.5 py-1.5 text-xs text-white placeholder-slate-500 focus:outline-none focus:border-emerald-500"
          />
        </div>

        <div className="flex items-center justify-between text-xs">
          <span className="text-slate-500 text-[11px]">
            {filteredItems.length} élément{filteredItems.length > 1 ? 's' : ''}
          </span>
          {textItems.length > 0 && (
            <button
              onClick={() => setOnlySuspicious((v) => !v)}
              className={`px-2 py-0.5 rounded text-[11px] transition-colors border cursor-pointer ${
                onlySuspicious
                  ? 'bg-red-900/40 border-red-500/50 text-red-300'
                  : 'bg-slate-800/80 border-slate-700 text-slate-400 hover:text-white'
              }`}
            >
              {onlySuspicious ? 'Tous' : 'Suspects'}
            </button>
          )}
        </div>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto space-y-2 pr-1 custom-scrollbar">
        {textItems.length === 0 ? (
          <div className="p-4 rounded-xl border border-dashed border-slate-800 bg-slate-950/40 text-center space-y-3 my-4">
            <div className="w-9 h-9 rounded-full bg-slate-800 flex items-center justify-center mx-auto text-slate-400">
              <ScanText className="w-5 h-5" />
            </div>
            <div>
              <div className="text-xs font-medium text-slate-300">Aucun texte détecté</div>
              <div className="text-[11px] text-slate-500 mt-1">
                Cette page semble être un scan ou une image.
              </div>
            </div>
            {onRunOcr && (
              <button
                onClick={onRunOcr}
                disabled={isOcrRunning}
                className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white text-xs font-medium py-1.5 px-3 rounded-lg shadow transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                <ScanText className={`w-3.5 h-3.5 ${isOcrRunning ? 'animate-spin' : ''}`} />
                {isOcrRunning ? 'OCR en cours...' : 'Lancer l’OCR'}
              </button>
            )}
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="text-xs text-slate-500 italic text-center py-8">
            Aucun résultat correspondant au filtre.
          </div>
        ) : (
          filteredItems.map((item, idx) => {
            const suspicious = isSuspicious(item);
            const isRedacted = isItemRedacted(item);

            return (
              <div
                key={idx}
                className={`p-2.5 rounded-lg text-xs border transition-all ${
                  isRedacted
                    ? 'border-emerald-500/30 bg-emerald-950/15'
                    : suspicious
                    ? 'border-red-500/40 bg-red-950/20 text-red-200 hover:border-red-500/70'
                    : 'border-slate-800 bg-slate-950/40 hover:border-slate-700'
                }`}
              >
                <div className="font-mono text-white break-all mb-2 selection:bg-emerald-500 selection:text-black">
                  {item.str}
                </div>

                <div className="flex items-center justify-between pt-1 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => onItemClick(item)}
                    className="flex items-center gap-1 text-[11px] text-slate-400 hover:text-white transition-colors cursor-pointer"
                    title="Localiser sur le document"
                  >
                    <Eye className="w-3 h-3 text-cyan-400" />
                    Localiser
                  </button>

                  {isRedacted ? (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUnredactItem(item);
                      }}
                      className="flex items-center gap-1 text-[11px] text-emerald-400 hover:text-emerald-300 font-medium transition-colors cursor-pointer"
                      title="Démasquer cet élément"
                    >
                      <EyeOff className="w-3.5 h-3.5" />
                      Démasquer
                    </button>
                  ) : (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRedactItem(item);
                      }}
                      className="flex items-center gap-1 text-[11px] text-rose-400 hover:text-rose-300 font-medium transition-colors cursor-pointer"
                      title="Masquer cet élément"
                    >
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Masquer
                    </button>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
