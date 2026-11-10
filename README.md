# 🔒 SecurePDF Redactor (HidePdf)

> **Suite complète de caviardage, d'anonymisation et de sécurisation de documents PDF**, disponible sous forme d'application web moderne (Next.js 16) et d'un outil en ligne de commande (CLI). 100% local, sans envoi de données vers le cloud.

---

## 🎯 Vue d'ensemble & Fonctionnalités

SecurePDF permet de masquer ou de flouter définitivement les informations sensibles dans n'importe quel document PDF (contrats, fiches de paie, pièces d'identité, factures) :

### 🛡️ Moteur de Détection Automatique
- **Emails** : détection standard et adresses complexes.
- **Téléphones** : numéros français (fixes, mobiles) et formats internationaux (+33, 0033).
- **NIR (Numéro de Sécurité Sociale)** : numéros à 13 ou 15 chiffres avec clé de contrôle.
- **IBAN** : détection de coordonnées bancaires avec espacement variable.
- **Cartes bancaires** : séquences de 16 chiffres (Visa, Mastercard...).
- **Dates** : dates au format JJ/MM/AAAA ou JJ-MM-AAAA.
- **Motifs personnalisés** : saisie libre de mots-clés ou de Regex (`--custom`).

### 🎨 Styles de Masquage
- **Rectangle noir opaque (Redaction)** : suppression visuelle standard.
- **Flou sélectif (Blur)** : floutage esthétique préservant la mise en page tout en rendant le texte illisible.

### ⚡ Sécurité Anti-Fuite (Zero-Leak)
- **Aplatissement par Rastérisation** : transformation des pages en images haute définition via `@napi-rs/canvas` et `pdf-lib`. Le texte sous-jacent est physiquement détruit du flux vectoriel et ne peut être ni surligné, ni extrait par un lecteur PDF.
- **Purge des Métadonnées** : suppression des auteurs, titres, dates de création et historiques logiciels.
- **OCR 100% Local (Tesseract v7)** : reconnaissance optique de texte pour anonymiser même les documents scannés ou photographiés.

---

## 🏗️ Architecture du Projet

```
HidePdf/
├── cli.ts                     # Outil CLI Node.js autonome (anonymisation par terminal)
├── src/
│   ├── app/                   # Next.js App Router (Interface Web)
│   │   ├── layout.tsx         # Layout racine
│   │   └── page.tsx           # Dashboard web de glisser-déposer et prévisualisation
│   ├── components/            # Composants React (PDFViewer, RedactionBar, Toolbars)
│   └── lib/                   # Moteur partagé (Web & CLI)
│       ├── pdfManager.ts      # Extraction de texte, rendu canvas, manipulation pdf-lib
│       └── redactionEngine.ts # Expressions régulières, OCR Tesseract, fusion des rectangles
├── next.config.ts             # Configuration Next.js (Turbopack)
├── package.json               # Dépendances (Next 16, React 19, pdf-lib, @napi-rs/canvas, tesseract)
└── tsconfig.json              # Configuration TypeScript
```

---

## 🛠️ Stack Technique

- **Web** : Next.js 16.3, React 19, Tailwind CSS v4, Lucide Icons
- **PDF Core** : `pdf-lib` (écriture PDF), `pdfjs-dist` (lecture & extraction de glyphes)
- **Moteur Graphique Canvas** : `@napi-rs/canvas` (rastérisation ultra-rapide en Rust natif)
- **OCR** : `tesseract.js` v7
- **CLI Runner** : `tsx` (TypeScript execute)

---

## 🚀 Installation & Utilisation

### Installation
```bash
npm install
```

### 1. Utilisation Web (Interface Graphique)
```bash
# Démarrage du serveur de développement
npm run dev
# Ouvrir http://localhost:3000

# Compilation de production
npm run build
npm run start
```

### 2. Utilisation en Ligne de Commande (CLI)
```bash
# Afficher l'aide
npm run cli -- --help

# Anonymiser automatiquement emails et téléphones avec anti-fuite :
npm run cli -- mon_fichier.pdf --email --phone -o document_anonyme.pdf

# Tout anonymiser, mais en FLOUANT les emails et noircissant le reste :
npm run cli -- contrat.pdf --all --blur email -o contrat_clean.pdf

# Traiter un document scanné grâce à l'OCR local :
npm run cli -- scan.pdf --ocr --all -o scan_anonyme.pdf

# Mode inspection sans modifier le fichier (Dry Run) :
npm run cli -- document.pdf --all --inspect
```

---

## 🔍 Validation & Tests Effectués

| Test | Résultat | Notes |
|---|---|---|
| `npm run build` | ✅ Succès | Build Next.js 16 propre avec Turbopack |
| `npm run cli -- --version` | ✅ Succès | Version 0.1.0 fonctionnelle |
| `npm run cli -- --help` | ✅ Succès | Toutes les options et commandes reconnues |

---

## 🔧 Modifications Récentes Apportées

- **Correction du script CLI** : `npm run cli` échouait initialement par manque de l'exécutable `tsx` et de la dépendance `@napi-rs/canvas`.
  - Ajout de `tsx` dans `devDependencies`.
  - Enregistrement de `@napi-rs/canvas` dans `dependencies`.
  - Exécution vérifiée et validée.

---

## 🤖 Guide de Reprise pour une IA

Si vous devez faire évoluer ce projet :
1. **Ajout de nouveaux motifs de détection (`src/lib/redactionEngine.ts`)** :
   - Ajouter de nouvelles entrées dans `defaultPatterns` (par exemple : adresses postales, numéros de passeport ou plaques d'immatriculation).
2. **Traitement par lot (Batch Processing dans le CLI)** :
   - Ajouter la possibilité de passer un dossier complet (`--dir ./scans`) pour traiter automatiquement des centaines de documents en parallèle.
3. **Export Web multi-formats** :
   - Intégrer dans l'interface web la possibilité de basculer entre PDF aplati (Zero-Leak) et PDF vectoriel éditable selon le besoin utilisateur.
