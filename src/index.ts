const dotenv = require('dotenv');
const express = require('express');
const cors = require('cors');
import path from 'path';

const imageRoutes = require('./routes/imageRoutes');
import qbRoutes from './routes/qbRoutes';



dotenv.config();

console.log('DB_USER:', process.env.DB_USER);

const app = express();
app.use(
    cors({
        origin: ['http://localhost:4200'],
        methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
        allowedHeaders: ['Content-Type', 'Authorization'],
        credentials: false,
    })
);
//app.options('/(.*)', cors());
app.use(express.json());
app.use('/uploads', express.static(path.resolve('uploads')));
app.use('/api/images', imageRoutes);
app.use(qbRoutes);

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
});
