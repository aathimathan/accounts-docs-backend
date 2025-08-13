import { extractInvoiceFields } from './invoiceHeuristics.js';
import { extractReceiptFields } from './receiptHeuristics.js';
import { extractGenericFields } from './fallbackHeuristics.js';

export function analyzeDocument(ocrJson: any) {
    // 1. Try invoice heuristics
    const invoice = extractInvoiceFields(ocrJson);
    if (invoice && invoice.confidence > 0.8) return { type: 'invoice', ...invoice };

    // 2. Try receipt heuristics
    const receipt = extractReceiptFields(ocrJson);
    if (receipt && receipt.confidence > 0.8) return { type: 'receipt', ...receipt };

    // 3. Fallback to generic extraction
    return { type: 'generic', ...extractGenericFields(ocrJson) };
}
