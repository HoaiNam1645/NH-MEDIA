import { api } from './apiClient';

export interface ProductImage {
  url: string;
  publicId: string;
  width?: number;
  height?: number;
  source?: string;
  name?: string;   // original filename (design files); absent on legacy uploads
  format?: string; // file extension as stored
  bytes?: number;
}

export type UploadItem = string | { data: string; name?: string };

export interface ProductDesignLink {
  id: string;
  productId: string;
  recordId: string;
  itemIndex: number;
  designItemKey: string;
  createdAt: string;
  record?: {
    id: string;
    orderId: string | null;
    accountEmail: string | null;
    orderStatus: string | null;
    productName: string | null;
    dtLocal?: string;
    amount?: number | string | null;
    currency?: string | null;
    costTotal?: number | string | null;
    designCost?: number | string | null;
    refundAmount?: number | string | null;
    ffCode?: string | null;
    trackingCode?: string | null;
    ffNote?: string | null;
    etsyFees?: any;
    details?: any;
  } | null;
}

/** Images render inline; anything else is a downloadable design file. */
export function isImageFile(im: { url?: string; format?: string; name?: string }): boolean {
  const ext = (im.format || /\.([a-z0-9]{1,8})(?:\?|$)/i.exec(im.name || im.url || '')?.[1] || '').toLowerCase();
  return ['png', 'jpg', 'jpeg', 'webp', 'gif', 'avif', 'svg'].includes(ext);
}

export interface Product {
  id: string;
  categoryId: string | null;
  title: string | null;
  listingTitle: string | null;
  price: number | null;
  currency: string | null;
  description: string | null;
  images: ProductImage[];
  /** Set on lightweight design-index entries, where `images` is left empty */
  imageCount?: number;
  status: 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
  source: string | null;
  createdAt: string;
  updatedAt: string;
  createdByEmail?: string | null;
  fileUploadedByEmail?: string | null;
  fileUploadedAt?: string | null;
  designLinks: ProductDesignLink[];
}

export interface ProductPage {
  products: Product[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export async function listProducts(params?: {
  status?: string;
  q?: string;
  title?: string;
  categoryId?: string;
  page?: number;
  pageSize?: number;
}): Promise<ProductPage> {
  const qs = new URLSearchParams();
  if (params?.status) qs.set('status', params.status);
  if (params?.q) qs.set('q', params.q);
  if (params?.title) qs.set('title', params.title);
  if (params?.categoryId) qs.set('categoryId', params.categoryId);
  if (params?.page) qs.set('page', String(params.page));
  if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
  const data = await api.get<{
    products: any[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  }>(`/api/products?${qs.toString()}`);
  return {
    products: data.products.map(normalize),
    total: data.total,
    page: data.page,
    pageSize: data.pageSize,
    totalPages: data.totalPages,
  };
}

export async function createProduct(input: {
  title?: string;
  listingTitle?: string;
  price?: number | string;
  currency?: string;
  description?: string;
  images: ProductImage[];
  status?: string;
  source?: string;
  categoryId?: string | null;
}): Promise<Product> {
  const { product } = await api.post<{ product: any }>('/api/products', input);
  return normalize(product);
}

export async function getProduct(id: string): Promise<Product> {
  const { product } = await api.get<{ product: any }>(`/api/products/${id}`);
  return normalize(product);
}

export async function updateProduct(id: string, input: Partial<Product>): Promise<Product> {
  const { product } = await api.patch<{ product: any }>(`/api/products/${id}`, input);
  return normalize(product);
}

export async function deleteProduct(id: string): Promise<void> {
  await api.delete(`/api/products/${id}`);
}

export async function getOrCreateProductPublicLink(id: string): Promise<string> {
  const { path } = await api.post<{ path: string }>(`/api/products/${id}/share`);
  return path;
}

export async function linkProductDesignItems(productId: string, links: Array<{ recordId: string; itemIndex: number; designItemKey: string }>): Promise<ProductDesignLink[]> {
  const data = await api.post<{ links: ProductDesignLink[] }>('/api/design-links', { productId, links });
  return data.links;
}

export async function unlinkProductDesignItem(productId: string, designItemKey: string): Promise<void> {
  const qs = new URLSearchParams({ productId, designItemKey });
  await api.delete(`/api/design-links?${qs.toString()}`);
}

/** Upload base64 data URIs (or remote URLs) to Cloudinary via the backend. */
export async function uploadImages(sources: UploadItem[], categorySlug?: string): Promise<ProductImage[]> {
  const { images } = await api.post<{ images: ProductImage[] }>('/api/upload', {
    files: sources,
    categorySlug,
  });
  return images;
}

function normalize(p: any): Product {
  return {
    id: p.id,
    categoryId: p.categoryId ?? null,
    title: p.title ?? null,
    listingTitle: p.listingTitle ?? null,
    price: p.price != null ? Number(p.price) : null,
    currency: p.currency ?? null,
    description: p.description ?? null,
    images: Array.isArray(p.images) ? p.images : [],
    imageCount: typeof p.imageCount === 'number' ? p.imageCount : undefined,
    status: p.status ?? 'DRAFT',
    source: p.source ?? null,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
    createdByEmail: p.createdByEmail ?? null,
    fileUploadedByEmail: p.fileUploadedByEmail ?? null,
    fileUploadedAt: p.fileUploadedAt ?? null,
    designLinks: Array.isArray(p.designLinks) ? p.designLinks.map((link: any) => ({
      id: link.id,
      productId: link.productId ?? p.id,
      recordId: link.recordId,
      itemIndex: Number(link.itemIndex || 0),
      designItemKey: link.designItemKey,
      createdAt: link.createdAt,
      record: link.record ?? null,
    })) : [],
  };
}

/** Read a File (from <input type=file>) into a base64 data URI. */
/** Every product in the team, newest first (the picker/search work on the full set). */
export async function fetchAllProducts(max = 500): Promise<Product[]> {
  const out: Product[] = [];
  for (let page = 1; out.length < max; page++) {
    const res = await listProducts({ page, pageSize: 100 });
    out.push(...res.products);
    if (page >= res.totalPages || res.products.length === 0) break;
  }
  return out;
}

/**
 * Every design folder (any product linked to an order item) with its file count
 * but without image payloads. Unlike fetchAllProducts this is not capped, so
 * old orders keep showing their design status as the catalog grows.
 */
export async function fetchDesignProducts(): Promise<Product[]> {
  const { products } = await api.get<{ products: any[] }>('/api/products?designIndex=1');
  return products.map(normalize);
}

const dateKeyPlusDays = (dateKey: string, days: number): string => {
  const date = new Date(`${dateKey}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};

// Convert a calendar midnight in an IANA timezone to its UTC instant.
const zonedMidnightUtc = (dateKey: string, timeZone: string): string => {
  const target = Date.parse(`${dateKey}T00:00:00Z`);
  let guess = target;
  const formatter = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hourCycle: 'h23',
  });

  for (let i = 0; i < 3; i += 1) {
    const parts = formatter.formatToParts(new Date(guess));
    const value = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((part) => part.type === type)?.value || 0);
    const represented = Date.UTC(value('year'), value('month') - 1, value('day'), value('hour'), value('minute'), value('second'));
    guess += target - represented;
  }
  return new Date(guess).toISOString();
};

export async function fetchDesignUploads(params: { from?: string; to?: string; timeZone: string }): Promise<Product[]> {
  const qs = new URLSearchParams();
  if (params.from) qs.set('from', zonedMidnightUtc(params.from, params.timeZone));
  if (params.to) qs.set('to', zonedMidnightUtc(dateKeyPlusDays(params.to, 1), params.timeZone));
  const { products } = await api.get<{ products: any[] }>(`/api/design-uploads?${qs.toString()}`);
  return products.map(normalize);
}

const normalizeText = (s?: string | null) => (s || '')
  .normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '')
  .toLowerCase()
  .replace(/[^a-z0-9]+/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();
const tokenize = (s: string) => normalizeText(s).split(' ').filter((t) => t.length > 2);

const scoreText = (query: string, text?: string | null): number => {
  const q = normalizeText(query);
  const value = normalizeText(text);
  if (!q || !value) return 0;
  if (value === q) return 1;
  if (value.startsWith(q)) return 0.98;
  if (value.includes(q)) return 0.96;

  const queryTokens = tokenize(q);
  const valueTokens = tokenize(value);
  if (queryTokens.length === 0 || valueTokens.length === 0) return 0;
  if (q.includes(value)) {
    const containedCoverage = valueTokens.length / queryTokens.length;
    return queryTokens.length <= 4 && containedCoverage < 0.75 ? containedCoverage * 0.6 : 0.94;
  }

  const valueSet = new Set(valueTokens);
  const querySet = new Set(queryTokens);
  const queryCoverage = queryTokens.filter((token) => valueSet.has(token)).length / queryTokens.length;
  const folderCoverage = valueTokens.filter((token) => querySet.has(token)).length / valueTokens.length;

  // A short folder-name search should match nearly every entered word. For a
  // pasted Etsy title, a shorter folder name can still rank via folderCoverage.
  if (queryTokens.length <= 4 && queryCoverage < 0.75) return queryCoverage * 0.6;
  return (queryCoverage * 0.8) + (folderCoverage * 0.2);
};

/**
 * 0..1 relevance of a product for a query. Staff paste whole Etsy titles
 * ("Personalized Giraffe Baby Blanket, Custom Name…") while folder names are
 * short codes, so scoring is bidirectional: query words found in the product,
 * or product words found in the query — whichever matches better.
 */
export function scoreProduct(query: string, p: Product): number {
  return Math.max(
    scoreText(query, p.title),
    scoreText(query, p.listingTitle) * 0.97,
    scoreText(query, p.description) * 0.9,
  );
}

/** Ranked matches for a free-text query (paste an order's product name here). */
export function searchProducts(query: string, products: Product[], limit = 20): Product[] {
  const normalizedQuery = normalizeText(query);
  return products
    .map((p) => ({
      p,
      s: scoreProduct(query, p),
      titleDistance: Math.abs(normalizeText(p.title).length - normalizedQuery.length),
    }))
    .filter((r) => r.s >= 0.62)
    .sort((a, b) => (b.s - a.s) || (a.titleDistance - b.titleDistance))
    .slice(0, limit)
    .map((r) => r.p);
}

/** Read a File into the {data, name} shape the upload endpoint expects. */
export async function fileToUpload(file: File): Promise<{ data: string; name: string }> {
  return { data: await fileToDataUri(file), name: file.name };
}

export function fileToDataUri(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}
