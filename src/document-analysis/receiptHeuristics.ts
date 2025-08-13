export interface ReceiptResult {
    merchant?: string;
    date?: string;
    total?: number;
    paymentMethod?: string;
    items?: Array<{ description: string; qty?: number; price?: number; amount?: number }>;
    confidence: number; // 0..1
}

// Utility: get all text lines from OCR JSON
function getLines(document: any): string[] {
    if (
        document &&
        document.analyzeResult &&
        typeof document.analyzeResult.content === "string"
    ) {
        return document.analyzeResult.content
            .split('\n')
            .map((l: string) => l.trim())
            .filter(Boolean);
    }
    return [];
}

// Find line by keyword and extract value
function extractAfterKeyword(lines: string[], keyword: string): string | undefined {
    const re = new RegExp(`${keyword}\\s*[:\\-\\#]*\\s*(.+)`, 'i');
    for (const line of lines) {
        if (typeof line !== "string") continue;
        const match = line.match(re);
        if (Array.isArray(match) && typeof match[1] === "string") {
            return match[1].trim();
        }
    }
    return undefined;
}

// Extract probable date line
function extractDate(lines: string[]): string | undefined {
    for (const line of lines) {
        if (typeof line !== "string") continue;
        const match = line.match(/(\d{2}[\/\-]\d{2}[\/\-]\d{4})|(\d{4}[\/\-]\d{2}[\/\-]\d{2})/);
        if (Array.isArray(match) && typeof match[0] === "string") {
            return match[0];
        }
    }
    return undefined;
}

// Extract payment method (look for cash/card/visa/master)
function extractPaymentMethod(lines: string[]): string | undefined {
    for (const line of lines) {
        if (typeof line === "string" && /cash|visa|master|card|credit|debit/i.test(line)) return line;
    }
    return undefined;
}

// Extract total (look for last "total" line)
function extractTotal(lines: string[]): number | undefined {
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (typeof line !== "string") continue;
        if (/total/i.test(line)) {
            const amt = line.match(/([\d,]+\.\d{2})/);
            // Check amt is array and has a non-undefined string at [1]
            if (Array.isArray(amt) && amt.length > 1 && typeof amt[1] === "string") {
                return parseFloat(amt[1].replace(/,/g, ''));
            }
        }
    }
    return undefined;
}


// Extract items: usually lines between headers ("item"/"qty") and "total"
function extractItems(lines: string[]): Array<{ description: string; qty?: number; price?: number; amount?: number }> {
    let start = -1, end = -1;
    lines.forEach((line, idx) => {
        if (typeof line !== "string") return;
        if ((/item|desc/i.test(line) && start === -1) || (/qty/i.test(line) && start === -1)) start = idx + 1;
        if (/total/i.test(line) && end === -1 && start !== -1) end = idx;
    });
    if (start !== -1 && end > start) {
        return lines.slice(start, end).map(row => {
            if (typeof row !== "string") return { description: "" };
            const m = row.match(/^(\d+)\s+(.+?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/);
            if (
                Array.isArray(m) &&
                typeof m[1] === "string" &&
                typeof m[2] === "string" &&
                typeof m[3] === "string" &&
                typeof m[4] === "string"
            ) {
                // All description values are always string here
                return {
                    qty: parseInt(m[1]),
                    description: m[2],
                    price: parseFloat(m[3].replace(/,/g, '')),
                    amount: parseFloat(m[4].replace(/,/g, ''))
                };
            } else {
                // Defensive: always assign a string for description
                return { description: typeof row === "string" ? row : "" };
            }
        });
    }
    return [];
}

// Main extraction function
export function extractReceiptFields(document: any): ReceiptResult {
    const lines = getLines(document);

    const merchant = (Array.isArray(lines) && lines.length && typeof lines[0] === "string") ? lines[0] : undefined;
    const date = extractDate(lines);
    const total = extractTotal(lines);
    const paymentMethod = extractPaymentMethod(lines);
    const items = extractItems(lines);

    const confidence =
        ([merchant, date, total, paymentMethod].filter(Boolean).length + (items?.length ? 1 : 0)) / 5;

    const result: ReceiptResult = { confidence };

    if (merchant !== undefined) result.merchant = merchant;
    if (date !== undefined) result.date = date;
    if (total !== undefined) result.total = total;
    if (paymentMethod !== undefined) result.paymentMethod = paymentMethod;
    if (items && items.length) result.items = items;

    return result;
}
