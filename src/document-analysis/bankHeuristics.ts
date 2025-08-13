export interface BankResult {
    accountNumber?: string;
    statementPeriod?: string;
    openingBalance?: number;
    closingBalance?: number;
    transactions?: Array<{
        date?: string;
        description: string;
        debit?: number;
        credit?: number;
        balance?: number;
    }>;
    confidence: number;
}

function toLines(doc: any): string[] {
    const raw: unknown = doc?.analyzeResult?.content;
    if (typeof raw !== 'string') return [];
    return raw
        .split('\n')
        .map((s: string) => s.trim())
        .filter((v: string) => v.length > 0);
}

function toNumber(s?: string): number | undefined {
    if (!s) return undefined;
    const cleaned = s.replace(/[,\s]/g, '');
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : undefined;
}

export function extractBank(doc: any): BankResult {
    const L: ReadonlyArray<string> = toLines(doc);

    // Account number
    let accountNumber: string | undefined;
    for (let i = 0; i < L.length; i++) {
        const line: string = L[i]!;
        const m = line.match(/account\s*(?:no|number)\s*[:\-]\s*(.+)/i);
        if (m && m[1]) { accountNumber = m[1].trim(); break; }
    }

    // Statement period (very loose)
    const joined = L.join(' ');
    const periodMatch =
        joined.match(/\bperiod\s*[:\-]\s*([^\n]+?)\b/i) ||
        joined.match(/\bfrom\s+(\d{1,2}[\/\-A-Za-z0-9]+)\s+to\s+(\d{1,2}[\/\-A-Za-z0-9]+)\b/i);
    const statementPeriod: string | undefined =
        periodMatch ? ((periodMatch[0] ?? '').trim() || undefined) : undefined;

    // Opening / Closing balances
    let openingBalance: number | undefined;
    let closingBalance: number | undefined;

    for (let i = 0; i < L.length; i++) {
        const line: string = L[i]!;
        if (/opening/i.test(line)) {
            const m = line.match(/([\-]?\d[\d,]*\.?\d*)/);
            if (m && m[1]) openingBalance = toNumber(m[1]);
        }
        if (/closing/i.test(line) || /balance\s*c\/?f/i.test(line)) {
            const m = line.match(/([\-]?\d[\d,]*\.?\d*)/);
            if (m && m[1]) closingBalance = toNumber(m[1]);
        }
    }

    // Transactions (naive): between a header row containing Date & Balance and next summary block
    let start = -1, end = L.length;
    for (let i = 0; i < L.length; i++) {
        const line: string = L[i]!;
        if (start < 0 && /date/i.test(line) && /balance/i.test(line)) start = i + 1;
        if (start >= 0 && (/closing/i.test(line) || /total/i.test(line))) { end = i; break; }
    }

    const transactions: NonNullable<BankResult['transactions']> = [];
    if (start >= 0 && end > start) {
        for (let i = start; i < end; i++) {
            const line: string = L[i]!;
            // Try: DATE  DESC  DEBIT  CREDIT  BAL
            const parts: string[] = line
                .split(/\s{2,}|\t+/)
                .map((p: string) => p.trim())
                .filter((p: string) => p.length > 0);

            if (parts.length >= 2) {
                const maybeDate: string | undefined = parts[0] || undefined;
                const desc: string = parts[1] ?? '';

                // pick last 3 numeric-ish cols if present
                const tail = parts.slice(-3);
                const nums = tail.map((t: string) => toNumber(t));
                const [n1, n2, n3] = nums.length === 3 ? nums : [undefined, undefined, undefined];

                const tx: { date?: string; description: string; debit?: number; credit?: number; balance?: number } = {
                    description: desc
                };
                if (maybeDate) tx.date = maybeDate;
                if (typeof n1 === 'number') tx.debit = n1;
                if (typeof n2 === 'number') tx.credit = n2;
                if (typeof n3 === 'number') tx.balance = n3;

                transactions.push(tx);
            } else {
                transactions.push({ description: line });
            }
        }
    }

    const score =
        (
            [accountNumber, statementPeriod, openingBalance, closingBalance]
                .filter((v) => v !== undefined).length +
            (transactions.length ? 1 : 0)
        ) / 5;

    const result: BankResult = { confidence: score };
    if (accountNumber) result.accountNumber = accountNumber;
    if (statementPeriod) result.statementPeriod = statementPeriod;
    if (typeof openingBalance === 'number') result.openingBalance = openingBalance;
    if (typeof closingBalance === 'number') result.closingBalance = closingBalance;
    if (transactions.length) result.transactions = transactions;

    return result;
}
