"use client";

import React, { useMemo } from 'react';
import { RedactionPattern } from '@/lib/redactionEngine';
import {
  Download,
  Copy,
  Plus,
  Trash2,
  Lock,
  Layers,
  RotateCcw,
  ScanText,
  Home,
  Zap,
  Mail,
  Phone,
  FileCheck2,
} from 'lucide-react';

interface ToolbarProps {
  patterns: RedactionPattern[];
  onTogglePattern: (name: string) => void;
  onAddCustomPattern: (patternText: string) => void;
  onRemovePattern: (name: string) => void;
  onApplyAutoRedaction: (allPages: boolean) => void;
  onQuickRedact: (type: 'email' | 'phone' | 'all') => void;
  onClearAllRedactions: () => void;
  totalRedactionsCount: number;
  onExport: () => void;
  isRasterize: boolean;
  onToggleRasterize: () => void;
  stripMetadata: boolean;
  onToggleStripMetadata: () => void;
  customPattern: string;
  onChangeCustomPattern: (val: string) => void;
  onCopyAllText: () => void;
  numPages: number;
  hasFile: boolean;
  onRunOcr?: (allPages: boolean) => void;
  isOcrRunning?: boolean;
  onGoHome: () => void;
}

const PRESET_NAMES = [
  'Email',
  'Téléphone',
  'Sécurité Sociale (NIR)',
  'IBAN',
  'Carte Bancaire',
  'Date (JJ/MM/AAAA)',
];

export default function RedactionToolbar({
  patterns,
  onTogglePattern,
  onAddCustomPattern,
  onRemovePattern,
  onApplyAutoRedaction,
  onQuickRedact,
  onClearAllRedactions,
  totalRedactionsCount,
  onExport,
  isRasterize,
  onToggleRasterize,
  stripMetadata,
  onToggleStripMetadata,
  customPattern,
  onChangeCustomPattern,
  onCopyAllText,
  numPages,
  hasFile,
  onRunOcr,
  isOcrRunning,
  onGoHome,
}: ToolbarProps) {
  const activeCount = useMemo(() => patterns.filter((p) => p.enabled).length, [patterns]);

  const handleCustomPatternSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (customPattern.trim()) {
      onAddCustomPattern(customPattern.trim());
      onChangeCustomPattern('');
    }
  };

  return (
    <div className="w-72 bg-slate-900 border-r border-slate-800 flex flex-col h-full text-slate-200 select-none">
      {/* Header with Home Return */}
      <div className="p-3 border-b border-slate-800 bg-slate-900/80 flex items-center justify-between">
        <button
          onClick={onGoHome}
          className="flex items-center gap-1.5 text-xs font-semibold text-slate-200 hover:text-white px-2.5 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 transition-colors border border-slate-700/60 cursor-pointer"
          title="Retourner au tableau de bord des fichiers"
        >
          <Home className="w-3.5 h-3.5 text-emerald-400" />
          Accueil
        </button>
        {hasFile && (
          <span className="text-[11px] font-mono text-emerald-400 bg-emerald-950/40 border border-emerald-800/40 px-2 py-0.5 rounded">
            {numPages} page{numPages > 1 ? 's' : ''}
          </span>
        )}
      </div>

      {/* Main Controls scroll area */}
      <div className="flex-1 overflow-y-auto p-4 space-y-5 custom-scrollbar text-sm">
        {/* Quick Auto-Redact Block */}
        <div className="space-y-2">
          <div className="text-xs font-semibold uppercase text-slate-400">
            Masquage automatique rapide
          </div>
          <div className="space-y-1.5">
            <button
              onClick={() => onQuickRedact('all')}
              disabled={!hasFile}
              className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white py-2 px-3 rounded-lg text-xs font-semibold shadow transition-colors flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
            >
              <Zap className="w-3.5 h-3.5" />
              Tout masquer (Emails &amp; Tél)
            </button>
            <div className="grid grid-cols-2 gap-1.5">
              <button
                onClick={() => onQuickRedact('email')}
                disabled={!hasFile}
                className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 py-1.5 px-2 rounded-lg text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                <Mail className="w-3 h-3 text-cyan-400" />
                Emails
              </button>
              <button
                onClick={() => onQuickRedact('phone')}
                disabled={!hasFile}
                className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 py-1.5 px-2 rounded-lg text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                <Phone className="w-3 h-3 text-emerald-400" />
                Téléphones
              </button>
            </div>
          </div>
        </div>

        {/* Detailed Pattern Selection */}
        <div className="space-y-2.5">
          <div className="text-xs font-semibold uppercase text-slate-400 flex items-center justify-between">
            <span>Règles de détection ({activeCount})</span>
          </div>

          <div className="space-y-1.5 bg-slate-950/60 p-2.5 rounded-lg border border-slate-800">
            {patterns.map((p) => (
              <div
                key={p.name}
                className="flex items-center justify-between group py-1 px-1 rounded hover:bg-slate-800/60 transition-colors"
              >
                <label className="flex items-center gap-2.5 text-xs text-slate-300 cursor-pointer flex-1 truncate">
                  <input
                    type="checkbox"
                    checked={p.enabled}
                    onChange={() => onTogglePattern(p.name)}
                    className="w-3.5 h-3.5 rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500 cursor-pointer accent-emerald-500"
                  />
                  <span className="truncate">{p.name}</span>
                </label>
                {!PRESET_NAMES.includes(p.name) && (
                  <button
                    onClick={() => onRemovePattern(p.name)}
                    className="opacity-0 group-hover:opacity-100 text-slate-500 hover:text-red-400 p-0.5 rounded transition-all cursor-pointer"
                    title="Supprimer la règle"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>

          {/* Add custom regex or keyword */}
          <form onSubmit={handleCustomPatternSubmit} className="flex gap-1.5">
            <input
              type="text"
              value={customPattern}
              onChange={(e) => onChangeCustomPattern(e.target.value)}
              placeholder="Mot-clé ou /regex/i..."
              className="flex-1 bg-slate-950 border border-slate-800 rounded-md px-2.5 py-1 text-xs text-slate-200 placeholder-slate-500 focus:outline-none focus:border-emerald-500/80 transition-colors"
            />
            <button
              type="submit"
              disabled={!customPattern.trim()}
              className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 px-2 py-1 rounded-md text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center cursor-pointer disabled:cursor-not-allowed"
              title="Ajouter la règle"
            >
              <Plus className="w-3.5 h-3.5" />
            </button>
          </form>
        </div>

        {/* Global Auto-Redaction Buttons */}
        <div className="space-y-2 pt-2 border-t border-slate-800/80">
          <div className="text-xs font-semibold uppercase text-slate-400">
            Application des règles
          </div>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => onApplyAutoRedaction(false)}
              disabled={!hasFile || activeCount === 0}
              className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 py-2 px-2.5 rounded-lg text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              title="Masquer automatiquement sur la page active"
            >
              <FileCheck2 className="w-3.5 h-3.5 text-emerald-400" />
              Page active
            </button>
            <button
              onClick={() => onApplyAutoRedaction(true)}
              disabled={!hasFile || activeCount === 0}
              className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 py-2 px-2.5 rounded-lg text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              title="Masquer automatiquement sur tout le document"
            >
              <Layers className="w-3.5 h-3.5 text-cyan-400" />
              Tout le PDF
            </button>
          </div>
        </div>

        {/* Tools (OCR & Copy) */}
        <div className="space-y-2 pt-2 border-t border-slate-800/80">
          <div className="text-xs font-semibold uppercase text-slate-400">Outils</div>
          <div className="grid grid-cols-2 gap-2">
            <button
              onClick={() => onRunOcr && onRunOcr(false)}
              disabled={!hasFile || isOcrRunning}
              className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 py-1.5 px-2 rounded-lg text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              title="Exécuter l'OCR sur cette page"
            >
              <ScanText className={`w-3.5 h-3.5 text-emerald-400 ${isOcrRunning ? 'animate-spin' : ''}`} />
              {isOcrRunning ? 'OCR...' : 'OCR Page'}
            </button>
            <button
              onClick={onCopyAllText}
              disabled={!hasFile}
              className="bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 py-1.5 px-2 rounded-lg text-xs font-medium border border-slate-700/60 transition-colors flex items-center justify-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              title="Copier le texte extrait"
            >
              <Copy className="w-3.5 h-3.5 text-slate-400" />
              Copier texte
            </button>
          </div>
        </div>

        {/* Security Options */}
        <div className="space-y-2 pt-2 border-t border-slate-800/80">
          <div className="text-xs font-semibold uppercase text-slate-400">Sécurité &amp; Anti-fuite</div>

          <label className="flex items-start gap-2.5 group cursor-pointer">
            <input
              type="checkbox"
              checked={isRasterize}
              onChange={onToggleRasterize}
              className="mt-0.5 w-3.5 h-3.5 rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500 cursor-pointer accent-emerald-500"
            />
            <div className="text-xs">
              <span className="font-medium text-slate-200 group-hover:text-emerald-400 transition-colors flex items-center gap-1">
                <Layers className="w-3.5 h-3.5 text-slate-400" />
                Aplatissement Intégral (Zero-Leak)
              </span>
              <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
                Convertit les pages en images haute définition pour supprimer définitivement le texte sous-jacent.
              </p>
            </div>
          </label>

          <label className="flex items-start gap-2.5 group cursor-pointer">
            <input
              type="checkbox"
              checked={stripMetadata}
              onChange={onToggleStripMetadata}
              className="mt-0.5 w-3.5 h-3.5 rounded border-slate-700 bg-slate-900 text-emerald-500 focus:ring-emerald-500 cursor-pointer accent-emerald-500"
            />
            <div className="text-xs">
              <span className="font-medium text-slate-200 group-hover:text-emerald-400 transition-colors flex items-center gap-1">
                <Lock className="w-3.5 h-3.5 text-slate-400" />
                Purger les métadonnées
              </span>
              <p className="text-[11px] text-slate-400 leading-tight mt-0.5">
                Supprime l&apos;auteur, l&apos;historique de création et le logiciel d&apos;origine.
              </p>
            </div>
          </label>
        </div>
      </div>

      {/* Footer / Export */}
      <div className="p-4 border-t border-slate-800 bg-slate-900/90 space-y-2">
        <div className="flex items-center justify-between text-xs text-slate-400 mb-1">
          <span>Zones actives :</span>
          <span className="font-mono font-semibold text-emerald-400 bg-emerald-950/40 px-2 py-0.5 rounded border border-emerald-800/40">
            {totalRedactionsCount}
          </span>
        </div>

        <button
          onClick={onExport}
          disabled={!hasFile || totalRedactionsCount === 0}
          className="w-full bg-emerald-600 hover:bg-emerald-500 disabled:opacity-40 text-white py-2.5 px-4 rounded-lg font-medium text-xs shadow-lg shadow-emerald-950/50 transition-all flex items-center justify-center gap-2 cursor-pointer disabled:cursor-not-allowed"
        >
          <Download className="w-4 h-4" />
          Télécharger le PDF Sécurisé
        </button>

        {totalRedactionsCount > 0 && (
          <button
            onClick={onClearAllRedactions}
            className="w-full text-slate-400 hover:text-red-400 text-xs py-1 transition-colors flex items-center justify-center gap-1 cursor-pointer"
          >
            <RotateCcw className="w-3 h-3" />
            Réinitialiser tous les masquages
          </button>
        )}
      </div>
    </div>
  );
}
