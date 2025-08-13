import { Router, Request, Response } from 'express';
import { getAuthUrl, handleAuthCallback, createInvoice, getStatus } from '../services/quickbooksService';

const router = Router();

router.get('/auth/qb', (_req: Request, res: Response) => {
    res.redirect(getAuthUrl());
});

router.get('/auth/qb/callback', async (req: Request, res: Response) => {
    const code = req.query.code as string;
    const realmId = req.query.realmId as string;
    try {
        await handleAuthCallback(code, realmId);
        res.send('Authorization successful. You can close this window.');
    } catch (e) {
        res.status(400).send('Auth error');
    }
});

router.post('/api/qb/create-invoice', async (req: Request, res: Response) => {
    try {
        const qbRes = await createInvoice(req.body);
        res.json(qbRes);
    } catch (err: any) {
        res.status(400).json({ error: err.response?.data || err.message });
    }
});

router.get('/api/qb/status', async (_req: Request, res: Response) => {
    try { res.json(await getStatus()); } catch { res.json({ connected: false }); }
});

export default router;
