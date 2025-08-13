export function getLines(document: any): string[] {
    if (document?.analyzeResult?.content)
        return document.analyzeResult.content.split('\n').map((l: string) => l.trim()).filter(Boolean);
    return [];
}

export function extractAfterKeyword(
    lines: string[],
    keyword: string | RegExp
): string | undefined {
    const re = typeof keyword === 'string'
        ? new RegExp(`${keyword}\\s*[:\\-\\#]*\\s*(.+)`, 'i')
        : keyword;
    for (const line of lines) {
        const match = line.match(re);
        if (match && match[1]) return match[1].trim();
    }
}

export function extractDate(lines: string[]): string | undefined {
    for (const line of lines) {
        const match = line.match(/(\d{2}[\/\-]\d{2}[\/\-]\d{4})|(\d{4}[\/\-]\d{2}[\/\-]\d{2})/);
        if (match && match[0]) return match[0];
    }
}

export function extractTotal(lines: string[]): number | undefined {
    for (let i = lines.length - 1; i >= 0; i--) {
        const line = lines[i];
        if (typeof line === 'string' && /total/i.test(line)) {
            const amt = line.match(/([\d,]+\.\d{2})/);
            if (amt && amt[1]) {
                // amt[1] is definitely string here
                return parseFloat(amt[1].replace(/,/g, ''));
            }
        }
    }
    return undefined;
}


export function extractPaymentMethod(lines: string[]): string | undefined {
    for (const line of lines) {
        if (/cash|visa|master|card|credit|debit/i.test(line)) return line;
    }
}
