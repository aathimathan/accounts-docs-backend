const dotenv = require('dotenv');
const express = require('express');
const cors = require('cors');
import path from 'path';
import fs from 'fs';

const imageRoutes = require('./routes/imageRoutes');
const { reanalyzeImage } = require('./controllers/imageController');
import exportRoutes from './routes/exportRoutes';
import uploadRoutes from './routes/uploadRoutes';
import qbRoutes from './routes/qbRoutes';
import { migrate } from './db/migrate';
import { getDb } from './controllers/imageController';
import { startExportWorker } from './workers/exportWorker';
import healthRoutes from './routes/healthRoutes';
import statsRoutes from './routes/statsRoutes';



dotenv.config();

console.log('DB_USER:', process.env.DB_USER);

const app = express();
app.use(
    cors({
        origin: ['http://localhost:4200', 'http://localhost:4201', 'http://localhost:4210', 'http://127.0.0.1:4210'],
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization'],
        credentials: false,
    })
);
//app.options('/(.*)', cors());
app.use(express.json({ limit: '10mb' }));
// Ensure uploads directory exists
const uploadsDir = path.resolve('uploads');
if (!fs.existsSync(uploadsDir)) fs.mkdirSync(uploadsDir, { recursive: true });
app.use('/uploads', express.static(uploadsDir));
app.use('/api/images', imageRoutes);
// Explicit mapping to ensure POST reanalyze is available even if router load order changes
app.post('/api/images/:id/reanalyze', reanalyzeImage);
app.use('/api/exports', exportRoutes);
app.use('/api/upload', uploadRoutes);
app.use('/api/health', healthRoutes);
app.use('/api/stats', statsRoutes);
app.use(qbRoutes);

const PORT = process.env.PORT || 3000;
(async () => {
    try {
        await migrate(getDb());
        app.listen(PORT, () => {
            console.log(`Server running on port ${PORT}`);
        });
        startExportWorker();
    } catch (e) {
        console.error('Migration failed', e);
        process.exit(1);
    }
})();
