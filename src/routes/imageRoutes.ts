const express = require('express');
const multer = require('multer');
const path = require('path');
// Replace '*' with the actual exported functions from imageController
const { addImageRecord, getAllImages, getImageById, saveNormalized, reanalyzeImage } = require('../controllers/imageController');
import type { Request, Response } from 'express';



const router = express.Router();

// Configure multer for local file storage
const storage = multer.diskStorage({
    destination: (req: any, file: any, cb: any) => {
        cb(null, 'uploads/');
    },
    filename: (req: any, file: any, cb: any) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});
const upload = multer({ storage });

router.post('/upload', upload.single('image'), addImageRecord);
router.get('/', getAllImages);
// Reanalyze should be defined before the generic :id route; also add an alternate path for safety
router.post('/:id/reanalyze', reanalyzeImage);
router.post('/reanalyze/:id', reanalyzeImage);
router.get('/:id', getImageById);
router.patch('/:id/normalized', saveNormalized);

module.exports = router;
