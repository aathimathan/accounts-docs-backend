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

interface MulterRequest extends Request {
    file?: {
        filename: string;
        originalname: string;
    };
}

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
const addImageRecord = async (req: MulterRequest, res: Response) => {
    try {
        if (!req.file) {
            return res.status(400).json({ error: 'No file uploaded' });
        }

        // After guard, cast to a definite shape so TS knows it's defined.
        const fileObj = req.file as { filename: string; originalname: string };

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
        const date = (req.query as any)?.date as string | undefined;
        const page = Math.max(parseInt((req.query as any)?.page ?? '1', 10) || 1, 1);
        const size = Math.max(parseInt((req.query as any)?.size ?? '50', 10) || 50, 1);
        const offset = (page - 1) * size;

        const params: any[] = [];
        const where = date ? 'WHERE DATE(uploaded_at) = ?' : '';
        if (date) params.push(date);

        const [countRows]: any = await getDb().execute(
            `SELECT COUNT(*) AS total FROM images ${where}`, params
        );
        const total = countRows[0]?.total ?? 0;

        const listParams = [...params, size, offset];
        const [rows] = await getDb().execute(
            `SELECT * FROM images ${where} ORDER BY uploaded_at DESC LIMIT ? OFFSET ?`,
            listParams
        );

        res.json({ items: rows, total });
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
        const [rows] = await getDb().execute('SELECT * FROM images WHERE id = ?', [
            (req.params as any).id,
        ]);
        const list = rows as any[];
        if (!Array.isArray(list) || list.length === 0) {
            return res.status(404).json({ error: 'Image not found' });
        }
        res.json(list[0]);
    } catch (err) {
        console.error(err);
        res.status(500).json({ error: 'Failed to fetch image' });
    }
};

module.exports = { addImageRecord, getAllImages, getImageById };
