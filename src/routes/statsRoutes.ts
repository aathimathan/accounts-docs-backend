import { Router, Request, Response } from 'express';
import { getDb } from '../controllers/imageController';

const router = Router();

router.get('/', async (_req: Request, res: Response) => {
    try {
        const [[{ totalImages }]]: any = await getDb().query('SELECT COUNT(*) AS totalImages FROM images');
        const [[{ needsReview }]]: any = await getDb().query("SELECT COUNT(*) AS needsReview FROM images WHERE status = 'ready'");
        const [[{ failed }]]: any = await getDb().query("SELECT COUNT(*) AS failed FROM images WHERE status = 'error'");
        const [[{ exported24 }]]: any = await getDb().query("SELECT COUNT(*) AS exported24 FROM export_jobs WHERE status = 'sent' AND updated_at >= NOW() - INTERVAL 1 DAY");
        // recent
        const [recentImages]: any = await getDb().query('SELECT id, original_filename, uploaded_at FROM images ORDER BY uploaded_at DESC LIMIT 5');
        const [recentExports]: any = await getDb().query('SELECT id, image_id, target, status, created_at, updated_at FROM export_jobs ORDER BY updated_at DESC LIMIT 5');

        res.json({
            totals: { totalImages, needsReview, failed, exported24 },
            recentImages,
            recentExports,
        });
    } catch (e: any) {
        res.status(500).json({ error: e?.message || String(e) });
    }
});

export default router;
