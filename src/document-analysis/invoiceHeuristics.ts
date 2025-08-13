// src/document-analysis/invoiceHeuristics.ts

export interface InvoiceItem {
    description: string;
    quantity?: number;
    unitPrice?: number;
    amount?: number;
}

export interface InvoiceNormalized {
    vendor?: string;
    invoiceNumber?: string;
    invoiceDate?: string; // ISO yyyy-mm-dd preferred
    currency?: string;    // ISO 4217 like "MYR"
    total?: number;
    subTotal?: number;
    tax?: number;
    purchaseOrder?: string;
    billTo?: string;
    shipTo?: string;
    items?: InvoiceItem[];
    confidence: number;
}

type AnyObj = Record<string, any>;

function pickString(field: AnyObj | undefined): string | undefined {
    if (!field) return undefined;
    return field.valueString ?? field.content ?? undefined;
}

function pickAddress(field: AnyObj | undefined): string | undefined {
    if (!field) return undefined;
    const va = field.valueAddress as AnyObj | undefined;
    if (va) {
        const lines: string[] = [];
        const push = (s?: string) => { if (s && s.trim()) lines.push(s.trim()); };
        push(va.streetAddress ?? [va.level, va.house].filter(Boolean).join(' ').trim());
        push([va.road, va.city].filter(Boolean).join(', ').trim());
        push([va.postalCode, va.region, va.countryRegion].filter(Boolean).join(' ').trim());
        const block = lines.filter(Boolean).join('\n').trim();
        if (block) return block;
    }
    const raw = typeof field.content === 'string' ? field.content.trim() : '';
    return raw || undefined;
}

// IMPORTANT: With exactOptionalPropertyTypes, never return `{ code: undefined }`.
function pickCurrencyAmount(
    field: AnyObj | undefined
): { amount?: number; code?: string } {
    const out: { amount?: number; code?: string } = {};
    if (!field) return out;

    const vc = field.valueCurrency as AnyObj | undefined;
    if (vc) {
        if (typeof vc.amount === 'number' && Number.isFinite(vc.amount)) {
            out.amount = vc.amount;
        }
        if (typeof vc.currencyCode === 'string' && vc.currencyCode.trim()) {
            out.code = vc.currencyCode.trim();
        }
        return out;
    }

    // fallback: parse number from content like "$ 1,234.56"
    const raw = String(field.content ?? '');
    const m = raw.replace(/[\s,]/g, '').match(/(\d+(?:\.\d+)?)/);
    const n = m ? Number(m[1]) : NaN;
    if (Number.isFinite(n)) out.amount = n;
    return out;
}

function parseNumberLoose(s?: string): number | undefined {
    if (!s) return undefined;
    const n = Number(s.replace(/[,\s]/g, ''));
    return Number.isFinite(n) ? n : undefined;
}

function fromArray<T>(v: unknown): T[] | undefined {
    return Array.isArray(v) ? (v as T[]) : undefined;
}

function buildConfidence(parts: Array<unknown>): number {
    const hits = parts.filter(Boolean).length;
    return Math.max(0.3, Math.min(1, hits / 5));
}

/**
 * Extract normalized invoice fields, prioritizing Azure prebuilt-invoice fields.
 * Falls back to light regex parsing from the full content.
 */
export function extractInvoiceFields(doc: unknown): InvoiceNormalized {
    const ar = (doc as AnyObj)?.analyzeResult as AnyObj | undefined;
    const fullText = typeof ar?.content === 'string' ? ar!.content : '';
    const azDoc = fromArray<AnyObj>(ar?.documents)?.[0];
    const fields = (azDoc?.fields ?? {}) as AnyObj;

    // Primary fields from Azure
    const vendor = pickString(fields.VendorName);
    const invoiceNumber = pickString(fields.InvoiceId);
    const invoiceDateIso: string | undefined = fields.InvoiceDate?.valueDate;
    const po = pickString(fields.PurchaseOrder);

    // Money
    const totalInfo = pickCurrencyAmount(fields.InvoiceTotal);
    const subTotalInfo = pickCurrencyAmount(fields.SubTotal);
    const taxInfo =
        pickCurrencyAmount(fields.Tax) ||
        pickCurrencyAmount(fields.SalesTax) ||
        pickCurrencyAmount(fields.TotalTax);

    const currency =
        totalInfo.code ??
        subTotalInfo.code ??
        taxInfo.code ??
        undefined;

    const total = totalInfo.amount;
    const subTotal = subTotalInfo.amount;
    const tax = taxInfo.amount;

    // Parties / Addresses
    const billToName = pickString(fields.CustomerName ?? fields.CustomerAddressRecipient);
    const billToAddr = pickAddress(fields.CustomerAddress);
    const shipToName = pickString(fields.ShippingAddressRecipient);
    const shipToAddr = pickAddress(fields.ShippingAddress);

    const billTo = [billToName, billToAddr].filter(Boolean).join('\n') || undefined;
    const shipTo = [shipToName, shipToAddr].filter(Boolean).join('\n') || undefined;

    // Items
    const items: InvoiceItem[] = [];
    const azItems = fromArray<AnyObj>(fields.Items?.valueArray);
    if (azItems && azItems.length) {
        for (const it of azItems) {
            const obj = (it?.valueObject ?? {}) as AnyObj;
            const desc = pickString(obj.Description) ?? '';
            const qty =
                typeof obj.Quantity?.valueNumber === 'number'
                    ? obj.Quantity.valueNumber
                    : parseNumberLoose(obj.Quantity?.content);
            const unit =
                typeof obj.UnitPrice?.valueCurrency?.amount === 'number'
                    ? obj.UnitPrice.valueCurrency.amount
                    : parseNumberLoose(obj.UnitPrice?.content);
            const amt =
                typeof obj.Amount?.valueCurrency?.amount === 'number'
                    ? obj.Amount.valueCurrency.amount
                    : parseNumberLoose(obj.Amount?.content);

            if (desc || qty !== undefined || unit !== undefined || amt !== undefined) {
                const row: InvoiceItem = { description: desc || '' };
                if (qty !== undefined) row.quantity = qty;
                if (unit !== undefined) row.unitPrice = unit;
                if (amt !== undefined) row.amount = amt;
                items.push(row);
            }
        }
    }

    // Light regex fallbacks
    const fallbackNumber =
        invoiceNumber ??
        fullText.match(/\bInvoice\s*(?:#|No\.?)\s*:?\s*([A-Za-z0-9\-\/]+)/i)?.[1];

    const fallbackDate =
        invoiceDateIso ??
        fullText.match(/\bDate\s*:?\s*([0-9]{1,2}[-/][A-Za-z]{3}[-/][0-9]{2,4})/i)?.[1];

    let fallbackTotal = total;
    if (fallbackTotal === undefined) {
        const m = fullText.match(/\bTotal\b[^\d]*(\d{1,3}(?:[, ]\d{3})*(?:\.\d+)?)/i);
        if (m?.[1]) fallbackTotal = parseNumberLoose(m[1]);
    }

    // Build result (omit undefined properties)
    const result: InvoiceNormalized = { confidence: 0.3 };

    const confidence = buildConfidence([
        vendor,
        fallbackNumber || invoiceNumber,
        invoiceDateIso || fallbackDate,
        total ?? fallbackTotal,
        items.length ? 1 : 0,
    ]);
    result.confidence = confidence;

    if (vendor) result.vendor = vendor;
    if (fallbackNumber) result.invoiceNumber = fallbackNumber;
    if (invoiceDateIso || fallbackDate) result.invoiceDate = (invoiceDateIso ?? fallbackDate)!;
    if (currency) result.currency = currency;
    if (total ?? fallbackTotal) result.total = (total ?? fallbackTotal)!;
    if (subTotal !== undefined) result.subTotal = subTotal;
    if (tax !== undefined) result.tax = tax;
    if (po) result.purchaseOrder = po;
    if (billTo) result.billTo = billTo;
    if (shipTo) result.shipTo = shipTo;
    if (items.length) result.items = items;

    return result;
}
