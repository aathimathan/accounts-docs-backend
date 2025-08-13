// src/controllers/imageController.ts
require('dotenv').config();

const mysql = require('mysql2/promise');

import type { Request, Response } from 'express';

import { analyzeWithModel } from '../services/azureDoc';
import { classify } from '../document-analysis/classifier';
import { extractInvoiceFields } from '../document-analysis/invoiceHeuristics';
import { extractPO } from '../document-analysis/purchaseOrderHeuristics';
import { extractBank } from '../document-analysis/bankHeuristics';
import { extractPackingList } from '../document-analysis/packingListHeuristics';

// Avoid strict multer typings mismatch by accessing req.file via `any` cast in handlers.

const pool = mysql.createPool({
    host: process.env.DB_HOST,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
    database: process.env.DB_NAME,
    connectionLimit: 20,
});

function getDb() {
    return pool;
}

type DocType = 'invoice' | 'receipt' | 'po' | 'bank' | 'packing_list' | 'generic';

type PipelineResult = {
    type: DocType;
    ocr: any;
    normalized: any;
    total?: number;
    docDate?: string;
    currency?: string;
    chosenModel: string;
};

/** Map arbitrary classifier outputs to our DocType union safely */
function normalizeDocType(s?: string | null): DocType {
    const v = String(s ?? '').toLowerCase().replace(/\s+/g, '_').replace(/-/g, '_');
    switch (v) {
        case 'invoice': return 'invoice';
        case 'receipt': return 'receipt';
        case 'po':
        case 'purchase_order': return 'po';
        case 'bank': return 'bank';
        case 'packing_list':
        case 'packinglist':
        case 'packing': return 'packing_list';
        default: return 'generic';
    }
}

/** Pad to two digits */
function pad2(n: number) {
    return n < 10 ? `0${n}` : String(n);
}

/** Lowercase a value if it's a string, else return empty string */
function safeLower(v: unknown): string {
    return typeof v === 'string' ? v.toLowerCase() : '';
}

/** Convert many human date formats to MySQL DATE (YYYY-MM-DD). Returns null if not parseable. */
function toSqlDate(input?: string | null): string | null {
    if (!input) return null;
    let s = String(input).trim();
    if (!s) return null;

    // remove ordinal suffixes: 1st, 2nd, 3rd, 4th
    s = s.replace(/\b(\d{1,2})(st|nd|rd|th)\b/gi, '$1');

    // ISO 2020-04-10
    {
        const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
        if (m) {
            const y = Number(m[1] ?? '');
            const mo = Number(m[2] ?? '');
            const d = Number(m[3] ?? '');
            if (y && mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
        }
    }

    const monthMap = {
        jan: 1, january: 1,
        feb: 2, february: 2,
        mar: 3, march: 3,
        apr: 4, april: 4,
        may: 5,
        jun: 6, june: 6,
        jul: 7, july: 7,
        aug: 8, august: 8,
        sep: 9, sept: 9, september: 9,
        oct: 10, october: 10,
        nov: 11, november: 11,
        dec: 12, december: 12,
    } as const;
    type MonthKey = keyof typeof monthMap;

    const normalizeYear = (yy: number) =>
        (yy >= 0 && yy <= 68 ? 2000 + yy : (yy <= 99 ? 1900 + yy : yy));

    // 10-Apr-22 or 10-Apr-2022 or 10 Apr 2022
    {
        const m = s.match(/^(\d{1,2})[\/\-\s]([A-Za-z]{3,9})[\/\-\s](\d{2,4})$/);
        if (m) {
            const d = Number(m[1] ?? '');
            const monKey = safeLower(m[2]) as MonthKey;
            const mo = monthMap[monKey] ?? 0;
            let y = Number(m[3] ?? '');
            if (y < 100) y = normalizeYear(y);
            if (mo && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
        }
    }

    // Apr 10, 2022 or April 10 2022
    {
        const m = s.match(/^([A-Za-z]{3,9})[,\s\-]+(\d{1,2})[,\s\-]+(\d{2,4})$/);
        if (m) {
            const monKey = safeLower(m[1]) as MonthKey;
            const d = Number(m[2] ?? '');
            const mo = monthMap[monKey] ?? 0;
            let y = Number(m[3] ?? '');
            if (y < 100) y = normalizeYear(y);
            if (mo && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
        }
    }

    // 10/04/2022 or 10-04-22 (assume D/M/Y)
    {
        const m = s.match(/^(\d{1,2})[\/\-\.](\d{1,2})[\/\-\.](\d{2,4})$/);
        if (m) {
            const d = Number(m[1] ?? '');
            const mo = Number(m[2] ?? '');
            let y = Number(m[3] ?? '');
            if (y < 100) y = normalizeYear(y);
            if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
        }
    }

    // 5 April 2022
    {
        const m = s.match(/^(\d{1,2})\s+([A-Za-z]{3,9})\s+(\d{2,4})$/);
        if (m) {
            const d = Number(m[1] ?? '');
            const monKey = safeLower(m[2]) as MonthKey;
            const mo = monthMap[monKey] ?? 0;
            let y = Number(m[3] ?? '');
            if (y < 100) y = normalizeYear(y);
            if (mo && d >= 1 && d <= 31) return `${y}-${pad2(mo)}-${pad2(d)}`;
        }
    }

    return null;
}

/**
 * Run the end-to-end OCR + classification + normalization pipeline for a file.
 */
async function runPipeline(filePath: string): Promise<PipelineResult> {
    // Optional Azure: if not configured, return a generic minimal result
    if (!process.env.FORM_RECOGNIZER_ENDPOINT || !process.env.FORM_RECOGNIZER_KEY) {
        return { type: 'generic', ocr: {}, normalized: { confidence: 0 }, chosenModel: 'disabled' } as PipelineResult;
    }
    // 1) Run Azure Layout to get plain text for classification
    const layout = await analyzeWithModel(filePath, 'prebuilt-layout');
    const content: string = layout?.analyzeResult?.content ?? '';

    // 2) Classify (defensively default to generic)
    const classified = classify(content) ?? 'generic';
    const type: DocType = normalizeDocType(classified);

    // 3) Choose the best Azure model for a second pass (if useful)
    const modelByType: Record<DocType, string> = {
        invoice: 'prebuilt-invoice',
        receipt: 'prebuilt-receipt',
        po: 'prebuilt-document',
        bank: 'prebuilt-document',
        packing_list: 'prebuilt-layout',
        generic: 'prebuilt-document',
    };

    const chosenModel: string = modelByType[type] ?? 'prebuilt-document';

    const isSpecialized = type === 'invoice' || type === 'receipt';
    const ocr = isSpecialized ? await analyzeWithModel(filePath, chosenModel) : layout;

    // 4) Normalize with heuristics
    let normalized: any = { confidence: 0 };
    let total: number | undefined;
    let docDate: string | undefined;
    let currency: string | undefined;

    if (type === 'invoice') {
        normalized = extractInvoiceFields(ocr);
        total = normalized?.total;
        docDate = normalized?.invoiceDate;
        currency = normalized?.currency;
    } else if (type === 'po') {
        normalized = extractPO(ocr);
        total = normalized?.total;
        docDate = normalized?.poDate;
    } else if (type === 'bank') {
        normalized = extractBank(ocr);
    } else if (type === 'packing_list') {
        normalized = extractPackingList(ocr);
        docDate = normalized?.date;
    } else {
        normalized = { confidence: 0.3 };
    }

    const out: PipelineResult = { type, ocr, normalized, chosenModel };
    if (typeof total === 'number') out.total = total;
    if (docDate) out.docDate = docDate;
    if (currency) out.currency = currency;

    return out;
}

/**
 * POST /api/images/upload
 * Saves file, runs pipeline, and stores results.
 */
const addImageRecord = async (req: Request, res: Response) => {
    try {
        const fileAny = (req as any).file as { filename: string; originalname: string } | undefined;
        if (!fileAny) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        // After guard, cast to a definite shape so TS knows it's defined.
        const fileObj = fileAny;

        const { entity_id } = req.body;
        const file_path: string = `uploads/${fileObj.filename}`;
        const original_filename: string = fileObj.originalname;
        const uploaded_at = new Date();

        // 1. Run the pipeline (Azure + heuristics)
        const { type, ocr, normalized, total, docDate, chosenModel } =
            await runPipeline(file_path);

        // Normalize date to MySQL DATE
        const sqlDocDate = toSqlDate(docDate);

        // 2. Store results
        const execRes: any = await getDb().execute(
            `INSERT INTO images
         (entity_id, file_path, uploaded_at, original_filename, category,
          extracted_json, heuristic_json, normalized_json,
          doc_type, total, doc_date, ocr_model)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
            [
                entity_id || null,
                file_path,
                uploaded_at,
                original_filename,
                type,
                JSON.stringify(ocr),
                JSON.stringify(normalized), // legacy field kept for compatibility
                JSON.stringify(normalized),
                type,
                typeof total === 'number' ? total : null,
                sqlDocDate, // always YYYY-MM-DD or null
                chosenModel,
            ]
        );

        const insertId: number | undefined = execRes?.[0]?.insertId;

        return res.json({
            message: 'Image uploaded and saved',
            imageId: insertId,
            file_path,
            original_filename,
            doc_type: type,
            ocr_model: chosenModel,
            normalized,
            ocr,
        });
    } catch (err: any) {
        console.error(err);
        res.status(500).json({ error: 'Failed to upload and save image' });
    }
};

/**
 * GET /api/images
 * Optional query: ?date=YYYY-MM-DD
 */
// GET /api/images?date=YYYY-MM-DD&page=1&size=50
const getAllImages = async (req: Request, res: Response) => {
    try {
        const q = (req.query as any)?.q as string | undefined;
        const docType = (req.query as any)?.doc_type as string | undefined;
        const status = (req.query as any)?.status as string | undefined;
        const date = (req.query as any)?.date as string | undefined;
        const page = Math.max(parseInt((req.query as any)?.page ?? '1', 10) || 1, 1);
        const size = Math.max(parseInt((req.query as any)?.size ?? '50', 10) || 50, 1);
        const offset = (page - 1) * size;

        const whereParts: string[] = [];
        const params: any[] = [];
        if (date) { whereParts.push('DATE(uploaded_at) = ?'); params.push(date); }
        if (docType) { whereParts.push('doc_type = ?'); params.push(docType); }
        if (status) { whereParts.push('status = ?'); params.push(status); }
        if (q) { whereParts.push('original_filename LIKE ?'); params.push(`%${q}%`); }
        const where = whereParts.length ? `WHERE ${whereParts.join(' AND ')}` : '';

        const [countRows]: any = await getDb().execute(
            `SELECT COUNT(*) AS total FROM images ${where}`, params
        );
        const total = countRows[0]?.total ?? 0;

        const sql = `SELECT id, original_filename, doc_type, uploaded_at,
                IFNULL(total, NULL) AS total,
                file_path,
                IFNULL(status, 'ready') AS status
               FROM images ${where}
               ORDER BY uploaded_at DESC LIMIT ${Number(size)} OFFSET ${Number(offset)}`;
        const [rows] = await getDb().execute(sql, params);

        const items = (rows as any[]).map((r: any) => {
            const upAt = r.uploaded_at ? new Date(r.uploaded_at) : new Date();
            let uploadedAtISO = new Date().toISOString();
            try { uploadedAtISO = upAt.toISOString(); } catch { }
            return {
                id: String(r.id),
                originalFilename: r.original_filename,
                docType: r.doc_type || undefined,
                status: (r.status || 'ready'),
                uploadedAt: uploadedAtISO,
                hasErrors: String(r.status || '').toLowerCase() === 'error',
                totalAmount: (r.total === null || r.total === undefined) ? undefined : Number(r.total),
                previewUrl: r.file_path ? `/${String(r.file_path).replace(/\\/g, '/')}` : undefined,
            };
        });
        res.json({ items, total });
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch images' });
    }
};

/**
 * GET /api/images/:id
 */
const getImageById = async (req: Request, res: Response) => {
    try {
        const id = (req.params as any).id;
        const [rows] = await getDb().execute('SELECT * FROM images WHERE id = ?', [id]);
        const list = rows as any[];
        if (!Array.isArray(list) || list.length === 0) return res.status(404).json({ error: 'Image not found' });
        const r = list[0];
        // Guard date and JSON parsing to avoid runtime errors
        const upAt = r.uploaded_at ? new Date(r.uploaded_at) : new Date();
        let uploadedAtISO = new Date().toISOString();
        try {
            uploadedAtISO = upAt.toISOString();
        } catch { }
        const safeParse = (val: any) => {
            if (!val) return null;
            if (typeof val === 'string') {
                try { return JSON.parse(val); } catch { return null; }
            }
            if (typeof val === 'object') return val;
            return null;
        };
        const image = {
            id: String(r.id),
            originalFilename: r.original_filename,
            docType: r.doc_type || undefined,
            status: (r.status || 'ready'),
            uploadedAt: uploadedAtISO,
            hasErrors: (r.status || '').toLowerCase() === 'error',
            totalAmount: r.total ?? undefined,
            previewUrl: r.file_path ? `/${String(r.file_path).replace(/\\/g, '/')}` : undefined,
        };
        let audit: any[] = [];
        let lastExport: any = undefined;
        try {
            const [aRows] = await getDb().execute('SELECT at, actor, action, diff FROM audit_log WHERE image_id = ? ORDER BY at DESC LIMIT 100', [id]);
            audit = (aRows as any[]).map(a => ({ at: new Date(a.at).toISOString(), actor: a.actor, action: a.action, diff: a.diff ? JSON.parse(a.diff) : undefined }));
        } catch { }
        try {
            const [eRows] = await getDb().execute('SELECT id, status, updated_at FROM export_jobs WHERE image_id = ? ORDER BY updated_at DESC LIMIT 1', [id]);
            const ej = (eRows as any[])[0];
            if (ej) lastExport = { lastJobId: String(ej.id), lastStatus: ej.status };
        } catch { }
        // Prefer normalized_json; if absent, fall back to heuristic_json for backward compatibility
        let normalizedVal: any = safeParse(r.normalized_json);
        const isEmptyObject = (v: any) => v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 0;
        if (!normalizedVal || isEmptyObject(normalizedVal)) {
            const h = safeParse(r.heuristic_json);
            if (h && (!normalizedVal || isEmptyObject(normalizedVal))) normalizedVal = h;
        }
        const bundle = {
            image,
            normalized: normalizedVal,
            ocr: safeParse(r.extracted_json),
            audit,
            export: lastExport,
        };
        res.json(bundle);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch image' });
    }
};

/**
 * PATCH /api/images/:id/normalized
 */
const saveNormalized = async (req: Request, res: Response) => {
    try {
        const id = (req.params as any).id;
        const normalized = req.body || {};
        await getDb().execute('UPDATE images SET normalized_json = ?, status = ? WHERE id = ?', [
            JSON.stringify(normalized), 'reviewed', id
        ]);
        // add audit entry (best-effort)
        try {
            await getDb().execute('INSERT INTO audit_log (image_id, actor, action, diff) VALUES (?, ?, ?, ?)', [id, 'user', 'save_normalized', JSON.stringify({ normalized })]);
        } catch { }
        res.status(204).send();
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to save normalized' });
    }
};

/**
 * POST /api/images/:id/reanalyze
 * Re-run OCR + normalization for an existing image row and update the database.
 */
const reanalyzeImage = async (req: Request, res: Response) => {
    try {
        const id = (req.params as any).id;
        const [rows] = await getDb().execute('SELECT * FROM images WHERE id = ?', [id]);
        const list = rows as any[];
        if (!Array.isArray(list) || list.length === 0) return res.status(404).json({ error: 'Image not found' });
        const r = list[0];
        const filePath: string = r.file_path;
        if (!filePath) return res.status(400).json({ error: 'Missing file path' });
        const azureEnabled = !!(process.env.FORM_RECOGNIZER_ENDPOINT && process.env.FORM_RECOGNIZER_KEY);
        let type: DocType;
        let ocr: any = null;
        let normalized: any = null;
        let total: number | undefined;
        let docDate: string | undefined;
        let chosenModel = 'disabled';

        if (azureEnabled) {
            const result = await runPipeline(filePath);
            type = result.type;
            ocr = result.ocr;
            normalized = result.normalized;
            total = result.total;
            docDate = result.docDate;
            chosenModel = result.chosenModel;

            const sqlDocDate = toSqlDate(docDate);
            await getDb().execute(
                `UPDATE images SET extracted_json = ?, normalized_json = ?, doc_type = ?, total = ?, doc_date = ?, ocr_model = ?, status = ? WHERE id = ?`,
                [JSON.stringify(ocr), JSON.stringify(normalized), type, (typeof total === 'number' ? total : null), sqlDocDate, chosenModel, 'ready', id]
            );
            // audit (best-effort)
            try {
                await getDb().execute('INSERT INTO audit_log (image_id, actor, action, diff) VALUES (?, ?, ?, ?)', [id, 'system', 'reanalyze', JSON.stringify({ type, total, docDate, chosenModel })]);
            } catch { }
        } else {
            // No Azure configured; reuse existing OCR if present and re-run heuristics only
            type = normalizeDocType(r.doc_type);
            try { ocr = r.extracted_json ? JSON.parse(r.extracted_json) : null; } catch { ocr = null; }
            normalized = { confidence: 0.3 };
            if (type === 'invoice') {
                normalized = extractInvoiceFields(ocr);
                total = normalized?.total;
                docDate = normalized?.invoiceDate;
            } else if (type === 'po') {
                normalized = extractPO(ocr);
                total = normalized?.total;
                docDate = normalized?.poDate;
            } else if (type === 'bank') {
                normalized = extractBank(ocr);
            } else if (type === 'packing_list') {
                normalized = extractPackingList(ocr);
                docDate = normalized?.date;
            } else {
                normalized = { confidence: 0.3 };
            }

            const sqlDocDate = toSqlDate(docDate);
            await getDb().execute(
                `UPDATE images SET normalized_json = ?, total = ?, doc_date = ?, ocr_model = ?, status = ? WHERE id = ?`,
                [JSON.stringify(normalized), (typeof total === 'number' ? total : null), sqlDocDate, 'disabled', 'ready', id]
            );
            try {
                await getDb().execute('INSERT INTO audit_log (image_id, actor, action, diff) VALUES (?, ?, ?, ?)', [id, 'system', 'reanalyze', JSON.stringify({ type, total, docDate, chosenModel: 'disabled' })]);
            } catch { }
        }

        // Return updated bundle (re-use getImageById mapping)
        const [rows2] = await getDb().execute('SELECT * FROM images WHERE id = ?', [id]);
        const list2 = rows2 as any[];
        const r2 = list2[0];
        const upAt = r2.uploaded_at ? new Date(r2.uploaded_at) : new Date();
        let uploadedAtISO = new Date().toISOString();
        try { uploadedAtISO = upAt.toISOString(); } catch { }
        const image = {
            id: String(r2.id),
            originalFilename: r2.original_filename,
            docType: r2.doc_type || undefined,
            status: (r2.status || 'ready'),
            uploadedAt: uploadedAtISO,
            hasErrors: (r2.status || '').toLowerCase() === 'error',
            totalAmount: r2.total ?? undefined,
            previewUrl: r2.file_path ? `/${String(r2.file_path).replace(/\\/g, '/')}` : undefined,
        };
        let audit: any[] = [];
        try {
            const [aRows] = await getDb().execute('SELECT at, actor, action, diff FROM audit_log WHERE image_id = ? ORDER BY at DESC LIMIT 100', [id]);
            audit = (aRows as any[]).map(a => ({ at: new Date(a.at).toISOString(), actor: a.actor, action: a.action, diff: a.diff ? JSON.parse(a.diff) : undefined }));
        } catch { }
        const parse2 = (val: any) => {
            if (!val) return null;
            if (typeof val === 'string') { try { return JSON.parse(val); } catch { return null; } }
            if (typeof val === 'object') return val;
            return null;
        };
        let normalized2 = parse2(r2.normalized_json);
        if (!normalized2) normalized2 = parse2(r2.heuristic_json);
        const bundle = {
            image,
            normalized: normalized2,
            ocr: parse2(r2.extracted_json),
            audit,
        };
        res.json(bundle);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to reanalyze image' });
    }
};

module.exports = { addImageRecord, getAllImages, getImageById, saveNormalized, runPipeline, getDb, toSqlDate, reanalyzeImage };
export { addImageRecord, getAllImages, getImageById, saveNormalized, runPipeline, getDb, toSqlDate, reanalyzeImage };
