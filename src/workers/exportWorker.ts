import { getDb } from '../controllers/imageController';
import { createInvoice, getStatus } from '../services/quickbooksService';

let running = false;

async function handleJob(job: any) {
    const conn = getDb();
    try {
        // Ensure QB is connected before doing any work
        const qb = await getStatus().catch(() => ({ connected: false }));
        if (!qb?.connected) {
            await conn.execute('UPDATE export_jobs SET status = ?, updated_at = NOW(), error = ? WHERE id = ?', ['failed', 'QuickBooks not connected (Not authorized). Connect first.', job.id]);
            return;
        }
        // fetch normalized payload; handle MySQL JSON (string or object) and fallback to heuristic_json
        const [rows]: any = await conn.execute('SELECT normalized_json, heuristic_json FROM images WHERE id = ?', [job.image_id]);
        const toObj = (val: any) => {
            if (!val) return null;
            if (typeof val === 'string') { try { return JSON.parse(val); } catch { return null; } }
            if (typeof val === 'object') return val;
            return null;
        };
        const normalized = toObj(rows?.[0]?.normalized_json) || toObj(rows?.[0]?.heuristic_json);
        const cleanDate = (d?: string) => {
            if (!d) return undefined;
            // Accept ISO or YYYY-MM-DD; output YYYY-MM-DD
            try {
                const dt = new Date(d);
                if (isNaN(dt.getTime())) return undefined;
                const mm = String(dt.getMonth() + 1).padStart(2, '0');
                const dd = String(dt.getDate()).padStart(2, '0');
                return `${dt.getFullYear()}-${mm}-${dd}`;
            } catch { return undefined; }
        };

        // Build minimal QB invoice payload (best-effort)
        const lines = (normalized?.lines || normalized?.items || []) as Array<any>;
        let qbLines = lines.map((l: any) => {
            const qty = Number(l?.quantity) > 0 ? Number(l.quantity) : 1;
            const unitPrice = Number(l?.unitPrice) || (Number(l?.amount) && qty ? Number(l.amount) / qty : 0);
            const amount = Number(l?.amount) || (qty * unitPrice);
            return {
                Amount: Math.round((amount || 0) * 100) / 100,
                DetailType: 'SalesItemLineDetail',
                Description: l?.description || 'Item',
                SalesItemLineDetail: {
                    ItemRef: { value: '1' }, // TODO: map to real ItemRef
                    Qty: qty,
                    UnitPrice: Math.round((unitPrice || 0) * 100) / 100,
                },
            };
        });
        if (!qbLines.length && (normalized?.total || normalized?.amount)) {
            const total = Number(normalized.total || normalized.amount) || 0;
            qbLines = [{
                Amount: Math.round(total * 100) / 100,
                DetailType: 'SalesItemLineDetail',
                Description: 'Total',
                SalesItemLineDetail: { ItemRef: { value: '1' }, Qty: 1, UnitPrice: Math.round(total * 100) / 100 },
            }];
        }
        const qbInvoice: any = {
            Line: qbLines.length ? qbLines : undefined,
            CustomerRef: { value: '1' }, // TODO: map to real CustomerRef
            DocNumber: normalized?.invoiceNumber || undefined,
            TxnDate: cleanDate(normalized?.invoiceDate),
            CurrencyRef: normalized?.currency ? { value: String(normalized.currency) } : undefined,
        };
        // Debug log: capture payload shape for diagnostics (do not include in production logs)
        try { console.log('QB INV payload', JSON.stringify(qbInvoice).slice(0, 800)); } catch { }

        // Attempt to export
        const res = await createInvoice(qbInvoice);
        await conn.execute('UPDATE export_jobs SET status = ?, updated_at = NOW(), error = NULL WHERE id = ?', ['sent', job.id]);
        return res;
    } catch (e: any) {
        let msg: string;
        try {
            if (e?.response?.data) msg = typeof e.response.data === 'string' ? e.response.data : JSON.stringify(e.response.data);
            else if (e?.data) msg = typeof e.data === 'string' ? e.data : JSON.stringify(e.data);
            else if (e?.message) msg = e.message;
            else msg = JSON.stringify(e);
        } catch {
            msg = String(e?.message || e);
        }
        const http = e?.response ? ` [HTTP ${e.response.status} ${e.response.statusText}]` : '';
        msg = (String(msg) + http).slice(0, 2000);
        await getDb().execute('UPDATE export_jobs SET status = ?, updated_at = NOW(), error = ? WHERE id = ?', ['failed', msg, job.id]);
    }
}

export function startExportWorker(intervalMs = 5000) {
    if (running) return;
    running = true;
    setInterval(async () => {
        try {
            const [rows]: any = await getDb().execute('SELECT id, image_id, target FROM export_jobs WHERE status = ? ORDER BY created_at ASC LIMIT 5', ['queued']);
            for (const job of rows || []) {
                await handleJob(job);
            }
        } catch (e) {
            // log and continue
            console.error('Worker error', e);
        }
    }, intervalMs);
}
