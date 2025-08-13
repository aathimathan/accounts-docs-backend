import fs from 'fs';
import axios from 'axios';

const endpoint = process.env.FORM_RECOGNIZER_ENDPOINT!;
const apiKey = process.env.FORM_RECOGNIZER_KEY!;

export async function analyzeWithModel(filePath: string, modelId: string) {
    const url = `${endpoint}/formrecognizer/documentModels/${modelId}:analyze?api-version=2023-07-31`;
    const buf = fs.readFileSync(filePath);
    const kick = await axios.post(url, buf, {
        headers: { 'Content-Type': 'application/octet-stream', 'Ocp-Apim-Subscription-Key': apiKey }
    });
    const op = kick.headers['operation-location'];
    for (let i = 0; i < 20; i++) {
        await new Promise(r => setTimeout(r, 1000));
        const poll = await axios.get(op, { headers: { 'Ocp-Apim-Subscription-Key': apiKey } });
        if (poll.data.status === 'succeeded') return poll.data;
        if (poll.data.status === 'failed') throw new Error('Azure analyze failed');
    }
    throw new Error('Azure analyze timeout');
}
