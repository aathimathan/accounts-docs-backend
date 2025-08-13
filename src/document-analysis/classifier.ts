export type DocType =
    | 'invoice'
    | 'receipt'
    | 'po'
    | 'bank'
    | 'packing_list'
    | 'generic';

export function classify(content: string): DocType {
    const c = (content || '').toUpperCase();

    if (/PACKING\s+LIST/.test(c)) return 'packing_list';
    if (/\bINVOICE\b/.test(c)) return 'invoice';
    if (/\bRECEIPT\b/.test(c)) return 'receipt';
    if (/\bPURCHASE\s+ORDER\b|\bREQ\s*\/\s*PO\s*NO\b|\bPO\s*(NO|#)\b/.test(c)) return 'po';
    if (/\bSTATEMENT\b.*\bBALANCE\b|\bACCOUNT\s*(NO|NUMBER)\b.*\bSTATEMENT\b/.test(c)) return 'bank';

    return 'generic';
}
