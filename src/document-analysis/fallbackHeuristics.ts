interface GenericResult {
    keyValues?: Array<{ key: string; value: string }>;
    tables?: Array<{ rows: string[][] }>;
    confidence: number;
}

// Utility: get all text lines from OCR JSON
function getLines(document: any): string[] {
    if (
        document &&
        document.analyzeResult &&
        typeof document.analyzeResult.content === "string"
    ) {
        return document.analyzeResult.content
            .split("\n")
            .map((l: string) => l.trim())
            .filter(Boolean);
    }
    return [];
}

export function extractKeyValues(lines: string[] = []): Array<{ key: string; value: string }> {
    const pairs: Array<{ key: string; value: string }> = [];
    const re = /^(.{2,40}?)[\s\:]{1,4}([^\:]{1,50})$/;
    for (const line of lines) {
        if (typeof line !== "string") continue;
        const m = line.match(re);
        if (
            Array.isArray(m) &&          // ensures m is a match array
            typeof m[1] === "string" &&  // ensures m[1] is string
            typeof m[2] === "string" &&  // ensures m[2] is string
            !/qty|item|desc|amount|total/i.test(m[1])
        ) {
            pairs.push({ key: m[1].trim(), value: m[2].trim() });
        }
    }
    return pairs;
}


// Extract probable tables: group consecutive lines with numbers
function extractTables(lines: string[] = []): Array<{ rows: string[][] }> {
    const tables: Array<{ rows: string[][] }> = [];
    let current: string[][] = [];
    for (const line of lines) {
        if (typeof line !== "string") continue;
        const cols = line
            .split(/\s{2,}|\t+/)
            .map((v) => v.trim())
            .filter(Boolean);
        if (cols.length >= 2 && cols.some((c) => /\d/.test(c))) {
            current.push(cols);
        } else if (current.length) {
            tables.push({ rows: current });
            current = [];
        }
    }
    if (current.length) tables.push({ rows: current });
    return tables;
}

// Main extraction function
export function extractGenericFields(document: any): GenericResult {
    const lines = getLines(document);

    const keyValues = extractKeyValues(lines);
    const tables = extractTables(lines);

    const confidence = (keyValues.length ? 0.5 : 0) + (tables.length ? 0.5 : 0);

    const result: GenericResult = {
        confidence,
    };

    if (keyValues.length) result.keyValues = keyValues;
    if (tables.length) result.tables = tables;

    return result;
}
