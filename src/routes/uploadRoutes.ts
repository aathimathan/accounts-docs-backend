import { Router, Request, Response } from 'express';
import multer from 'multer';
import path from 'path';
import { addImageRecord } from '../controllers/imageController';

const router = Router();

const storage = multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, 'uploads/'),
    filename: (_req, file, cb) => cb(null, `${Date.now()}-${Math.round(Math.random() * 1e9)}${path.extname(file.originalname)}`)
});
const upload = multer({ storage });

// Single file upload compatible with frontend UploadService demo
router.post('/', upload.single('file'), addImageRecord);

// Bulk upload; process files sequentially for simplicity
router.post('/bulk', upload.array('files', 20), async (req: Request, res: Response) => {
    const files = (req as any).files as Express.Multer.File[] | undefined;
    if (!files || !files.length) return res.status(400).json({ error: 'No files' });
    const results: any[] = [];
    for (const f of files) {
        const fakeReq: any = { ...req, file: f };
        const fakeRes: any = { json: (v: any) => results.push(v), status: (_: number) => ({ json: (v: any) => results.push(v) }) };
        // Reuse controller to run pipeline and insert DB records
        await addImageRecord(fakeReq, fakeRes);
    }
    res.json({ items: results });
});

export default router;
