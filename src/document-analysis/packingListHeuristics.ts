// src/document-analysis/packingListHeuristics.ts

export interface PackingListItem {
    lineNo?: string;
    description: string;
    quantity?: number;
    nettKg?: number;
    grossKg?: number;
    volumeM3?: number;
}

export interface PackingListResult {
    title?: string;
    supplier?: string;
    date?: string;
    poNumber?: string;
    soldTo?: string;      // left here in case you want to fill later
    destination?: string;
    items?: PackingListItem[];
    confidence: number;
}

function toLines(doc: unknown): string[] {
    const raw = (doc as any)?.analyzeResult?.content;
    if (typeof raw !== 'string') return [];
    return raw
        .split('\n')
        .map((s: string) => s.trim())
        .filter((v: string) => v.length > 0);
}

function toNumber(s?: string): number | undefined {
    if (!s) return undefined;
    const cleaned = s.replace(/[,\s]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
}

export function extractPackingList(doc: unknown): PackingListResult {
    const L: ReadonlyArray<string> = toLines(doc);
    const txt = L.join(' ');

    // Title
    const title = L.find((l) => /\bPACKING\s+LIST\b/i.test(l));

    // Supplier block: from "Supplier:" up to (but not including) "Date:"
    let supplier: string | undefined;
    const supIdx = L.findIndex((l) => /^Supplier\s*:?/i.test(l));
    if (supIdx >= 0) {
        const chunk: string[] = [];
        for (let i = supIdx; i < Math.min(supIdx + 6, L.length); i++) {
            const li = L[i] ?? '';
            if (!li) break;
            if (/^Date\s*:?/i.test(li)) break;
            const cleaned = li.replace(/^Supplier\s*:?\s*/i, '').trim();
            if (cleaned) chunk.push(cleaned);
        }
        const s = chunk.join(' ').replace(/\s{2,}/g, ' ').trim();
        if (s) supplier = s;
    }

    // Date (supports ordinals: 5th April 2022)
    const date = txt.match(/\b(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\s+\d{4})\b/)?.[1];

    // Req / PO No:
    let poNumber: string | undefined;
    for (const line of L) {
        const m = line.match(/Req\s*\/\s*PO\s*No\s*:?\s*(.+)/i);
        if (m?.[1]) { poNumber = m[1].trim(); break; }
    }

    // Destination block: from "Destination:" until the table header
    let destination: string | undefined;
    const destIdx = L.findIndex((l) => /^Destination\s*:?/i.test(l));
    if (destIdx >= 0) {
        const chunk: string[] = [];
        for (let i = destIdx; i < Math.min(destIdx + 8, L.length); i++) {
            const li = L[i] ?? '';
            if (!li) break;
            if (/^No\b.*Description/i.test(li)) break; // stop when header appears
            const cleaned = li.replace(/^Destination\s*:?\s*/i, '').trim();
            if (cleaned) chunk.push(cleaned);
        }
        const d = chunk.join(' ').replace(/\s{2,}/g, ' ').trim();
        if (d) destination = d;
    }

    // Items via Azure Layout tables (preferred)
    type TableCell = { rowIndex?: number; columnIndex?: number; kind?: string; content?: string };
    type Table = { rowCount?: number; columnCount?: number; cells?: TableCell[] };
    const tables = (doc as any)?.analyzeResult?.tables as Table[] | undefined;

    const items: PackingListItem[] = [];
    if (Array.isArray(tables) && tables.length > 0) {
        const t = tables[0] as Table;
        const rowCount = t?.rowCount ?? 0;
        const colCount = t?.columnCount ?? 0;
        const grid: string[][] = Array.from({ length: rowCount }, () => Array(colCount).fill(''));

        for (const cell of (t?.cells ?? [])) {
            const r = cell.rowIndex ?? -1;
            const c = cell.columnIndex ?? -1;
            if (r >= 0 && r < rowCount && c >= 0 && c < colCount) {
                const row = grid[r];
                if (row) row[c] = (cell.content ?? '').trim();
            }
        }

        const headerRows = (t?.cells ?? [])
            .filter((c) => c.kind === 'columnHeader')
            .reduce((max, c) => Math.max(max, (c.rowIndex ?? 0) + 1), 0);

        for (let r = headerRows; r < rowCount; r++) {
            const row = grid[r];
            if (!row || row.every((v) => v === '')) continue;

            const no = row[0] ?? '';
            const desc = row[1] ?? '';
            const qty = row[2];
            const nett = row[3];
            const gross = row[4];
            const vol = row[5];

            const item: PackingListItem = { description: desc || '' };
            if (no) item.lineNo = no;

            const qn = toNumber(qty);
            if (qn !== undefined) item.quantity = qn;

            const nk = toNumber(nett);
            if (nk !== undefined) item.nettKg = nk;

            const gk = toNumber(gross);
            if (gk !== undefined) item.grossKg = gk;

            const vm = toNumber(vol);
            if (vm !== undefined) item.volumeM3 = vm;

            items.push(item);
        }
    }

    const confidence =
        ([title, supplier, date, poNumber].filter(Boolean).length + (items.length ? 1 : 0)) / 5;

    const result: PackingListResult = { confidence };
    if (title) result.title = title;
    if (supplier) result.supplier = supplier;
    if (date) result.date = date;
    if (poNumber) result.poNumber = poNumber;
    if (destination) result.destination = destination;
    if (items.length) result.items = items;

    return result;
}
