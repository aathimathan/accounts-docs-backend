import { Router, Request, Response } from 'express';
import { getDb } from '../controllers/imageController';
import { getStatus } from '../services/quickbooksService';

const router = Router();

// POST /api/exports/qb { imageId }
router.post('/qb', async (req: Request, res: Response) => {
    const { imageId } = req.body || {};
    if (!imageId) return res.status(400).json({ error: 'imageId required' });
    try {
        // Fail fast if QB is not connected
        const s = await getStatus().catch(() => ({ connected: false }));
        if (!s?.connected) return res.status(400).json({ error: 'QuickBooks not connected. Go to /qb to connect first.' });
        const now = new Date();
        const [r]: any = await getDb().execute(
            'INSERT INTO export_jobs (image_id, target, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ',
            [imageId, 'qb', 'queued', now, now]
        );
        res.json({ jobId: String(r?.[0]?.insertId || r?.insertId || '') });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to enqueue export' });
    }
});

// GET /api/exports
router.get('/', async (_req: Request, res: Response) => {
    try {
        const [rows]: any = await getDb().execute('SELECT id, image_id, target, status, created_at, updated_at, error FROM export_jobs ORDER BY updated_at DESC LIMIT 200');
        const items = (rows || []).map((r: any) => ({
            id: String(r.id), imageId: String(r.image_id), target: r.target, status: r.status,
            error: r.error || null, createdAt: new Date(r.created_at).toISOString(), updatedAt: new Date(r.updated_at).toISOString()
        }));
        res.json({ items });
    } catch (e) {
        console.error(e);
        res.status(500).json({ error: 'Failed to list exports' });
    }
});

export default router;
