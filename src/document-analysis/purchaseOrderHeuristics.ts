export interface POResult {
    poNumber?: string;
    poDate?: string;
    total?: number;
    items?: Array<{ description: string; qty?: number; unitPrice?: number; amount?: number }>;
    confidence: number;
}

function lines(doc: any): string[] {
    const raw: unknown = doc?.analyzeResult?.content;
    if (typeof raw !== 'string') return [];
    return raw
        .split('\n')
        .map((s: string) => s.trim())
        .filter((v: string) => v.length > 0);
}

export function extractPO(doc: any): POResult {
    const L: ReadonlyArray<string> = lines(doc);
    const get = (re: RegExp): string | undefined => L.find((l) => re.test(l));

    const numLine = get(/po\s*(?:no|#)\s*[:\-\s]+/i);
    const poNumber =
        numLine ? (numLine.match(/po\s*(?:no|#)\s*[:\-\s]+(.+)/i)?.[1] ?? '').trim() || undefined : undefined;

    const dateMatch = L.join(' ').match(
        /\b(\d{1,2}[\/\-][A-Za-z]{3}[\/\-]\d{2,4}|\d{2}[\/\-]\d{2}[\/\-]\d{2,4}|\d{4}[\/\-]\d{2}[\/\-]\d{2})\b/
    );
    const poDate = dateMatch ? dateMatch[0] : undefined;

    let total: number | undefined;
    for (let i = L.length - 1; i >= 0; i--) {
        const line = L[i];
        if (!line) continue; // noUncheckedIndexedAccess guard
        if (/total/i.test(line)) {
            const m = line.match(/([\d,]+\.\d{2})/);
            if (m && m[1]) {
                total = parseFloat(m[1].replace(/,/g, ''));
                break;
            }
        }
    }

    // crude items block between headers and total
    let start = -1,
        end = -1;
    for (let i = 0; i < L.length; i++) {
        const l = L[i];
        if (!l) continue; // guard
        if (start < 0 && (/(?:item|description).*(qty)/i.test(l) || /qty/i.test(l))) start = i + 1;
        if (start >= 0 && end < 0 && /total/i.test(l)) {
            end = i;
            break;
        }
    }

    const parsedItems: Array<{ description: string; qty?: number; unitPrice?: number; amount?: number }> =
        start >= 0 && end > start
            ? L.slice(start, end).map((r) => {
                const m = r.match(/^(\d+(?:\.\d+)?)\s+(.+?)\s+([\d,]+\.\d{2})\s+([\d,]+\.\d{2})$/);
                if (m) {
                    const qtyStr = m[1] ?? '0';
                    const desc = m[2] ?? '';
                    const unitStr = m[3] ?? '0';
                    const amtStr = m[4] ?? '0';
                    return {
                        qty: Number(qtyStr),
                        description: desc,
                        unitPrice: Number(unitStr.replace(/,/g, '')),
                        amount: Number(amtStr.replace(/,/g, '')),
                    };
                }
                return { description: r };
            })
            : [];

    const confidence =
        ([poNumber, poDate, total].filter((v) => v !== undefined).length + (parsedItems.length ? 1 : 0)) / 4;

    const result: POResult = { confidence };
    if (poNumber) result.poNumber = poNumber;
    if (poDate) result.poDate = poDate;
    if (typeof total === 'number') result.total = total;
    if (parsedItems.length) result.items = parsedItems;

    return result;
}
