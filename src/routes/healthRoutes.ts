import { Router, Request, Response } from 'express';
import { getDb } from '../controllers/imageController';

const router = Router();

router.get('/', async (_req: Request, res: Response) => {
    try {
        await getDb().execute('SELECT 1');
        res.json({ status: 'ok', db: 'ok', time: new Date().toISOString() });
    } catch (e: any) {
        res.status(500).json({ status: 'error', db: 'error', message: e?.message || String(e) });
    }
});

export default router;
