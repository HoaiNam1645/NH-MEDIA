import { prisma } from './prisma.js';

const IDEAS_URL = 'https://ideas.felineez.com/api/public/listed-ideas';
// Upper bound on pages read; the real page count comes from the API (34 pages / 3,318 ideas at 100 per page).
const MAX_IDEAS_PAGES = 500;

type ListedIdeaPayload = {
  product_name?: string;
  sku?: string;
};

export type IdeasSkuMapResult = {
  ideas: number;
  scanned: number;
  updatedRecords: number;
  updatedItems: number;
};

export const normalizeIdeaName = (value?: string | null) =>
  (value || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const IDEAS_PAGE_BATCH = 20;

async function fetchIdeasPage(page: number): Promise<{ rows: ListedIdeaPayload[]; lastPage: number }> {
  const url = new URL(IDEAS_URL);
  url.searchParams.set('page', String(page));
  const response = await fetch(url);
  if (!response.ok) {
    throw new Error(`Ideas API failed with HTTP ${response.status} (page ${page})`);
  }
  const payload = await response.json();
  return {
    rows: Array.isArray(payload?.data) ? payload.data : [],
    lastPage: Math.max(1, Number(payload?.meta?.last_page || 1)),
  };
}

export async function fetchIdeasSkuMap(): Promise<Map<string, string>> {
  const skuByName = new Map<string, string>();
  const addRows = (rows: ListedIdeaPayload[]) => {
    for (const item of rows) {
      const key = normalizeIdeaName(item.product_name);
      const sku = String(item.sku || '').trim();
      if (key && sku && !skuByName.has(key)) skuByName.set(key, sku);
    }
  };

  const first = await fetchIdeasPage(1);
  addRows(first.rows);
  const lastPage = Math.min(first.lastPage, MAX_IDEAS_PAGES);

  // Remaining pages are fetched IDEAS_PAGE_BATCH at a time. Results are applied in page
  // order so the first idea for a name still wins, same as a sequential read.
  for (let start = 2; start <= lastPage; start += IDEAS_PAGE_BATCH) {
    const end = Math.min(start + IDEAS_PAGE_BATCH - 1, lastPage);
    const pages = Array.from({ length: end - start + 1 }, (_, i) => start + i);
    const results = await Promise.all(pages.map((page) => fetchIdeasPage(page)));
    results.forEach((result) => addRows(result.rows));
  }

  return skuByName;
}

export async function mapMissingOrderSkusFromIdeas(options: { teamId?: string; limit?: number } = {}): Promise<IdeasSkuMapResult> {
  const skuByName = await fetchIdeasSkuMap();
  const take = Math.min(Math.max(options.limit || 5000, 1), 20000);
  const where: any = { kind: 'ORDER', deletedAt: null };
  if (options.teamId) where.teamId = options.teamId;

  const records = await prisma.record.findMany({
    where,
    take,
    orderBy: { dtLocal: 'desc' },
    select: { id: true, details: true, etsyFees: true },
  });

  let updatedRecords = 0;
  let updatedItems = 0;

  for (const record of records) {
    const details = record.details && typeof record.details === 'object' && !Array.isArray(record.details)
      ? structuredClone(record.details as any)
      : null;
    if (!details || !Array.isArray(details.items)) continue;

    let changed = false;
    details.items = details.items.map((item: any) => {
      if (!item || typeof item !== 'object' || String(item.sku || '').trim()) return item;
      const sku = skuByName.get(normalizeIdeaName(item.name));
      if (!sku) return item;
      changed = true;
      updatedItems++;
      return { ...item, sku };
    });

    if (!changed) continue;

    const fees = record.etsyFees && typeof record.etsyFees === 'object' && !Array.isArray(record.etsyFees)
      ? (record.etsyFees as any)
      : {};
    const data: any = { details };
    if (details.items.length === 1) data.etsyFees = { ...fees, sku: details.items[0]?.sku || null };

    await prisma.record.update({
      where: { id: record.id },
      data,
    });
    updatedRecords++;
  }

  return {
    ideas: skuByName.size,
    scanned: records.length,
    updatedRecords,
    updatedItems,
  };
}
