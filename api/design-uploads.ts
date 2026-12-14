import { Prisma } from '@prisma/client';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from './_lib/prisma.js';
import { requireAuth } from './_lib/auth.js';
import { methodNotAllowed, serverError } from './_lib/helpers.js';
import { emailsByUserIds, visibleCreatorIds } from './_lib/teamScope.js';

const validDate = (value: unknown): Date | null => {
  if (typeof value !== 'string' || !value) return null;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : null;
};

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);

  try {
    const from = validDate(req.query.from);
    const to = validDate(req.query.to);
    const creatorIds = await visibleCreatorIds(auth);
    const creatorFilter = creatorIds
      ? (creatorIds.length ? Prisma.sql`AND p.createdById IN (${Prisma.join(creatorIds)})` : Prisma.sql`AND 1=0`)
      : Prisma.empty;
    const fromFilter = from ? Prisma.sql`AND p.fileUploadedAt >= ${from}` : Prisma.empty;
    const toFilter = to ? Prisma.sql`AND p.fileUploadedAt < ${to}` : Prisma.empty;

    const products = await prisma.$queryRaw<Array<{
      id: string;
      categoryId: string | null;
      title: string | null;
      listingTitle: string | null;
      status: string;
      source: string | null;
      createdById: string | null;
      fileUploadedById: string | null;
      fileUploadedAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
      imageCount: bigint | number | null;
    }>>(Prisma.sql`
      SELECT p.id, p.categoryId, p.title, p.listingTitle, p.status, p.source,
             p.createdById, p.fileUploadedById, p.fileUploadedAt,
             p.createdAt, p.updatedAt, JSON_LENGTH(p.images) AS imageCount
      FROM Product p
      WHERE p.teamId = ${auth.teamId}
        AND p.fileUploadedAt IS NOT NULL
        AND JSON_LENGTH(p.images) > 0
        ${creatorFilter} ${fromFilter} ${toFilter}
        AND EXISTS (SELECT 1 FROM ProductDesignLink l WHERE l.productId = p.id)
      ORDER BY p.fileUploadedAt DESC
    `);

    const productIds = products.map((product) => product.id);
    const links = productIds.length > 0
      ? await prisma.productDesignLink.findMany({
          where: { teamId: auth.teamId, productId: { in: productIds } },
          select: {
            id: true,
            productId: true,
            recordId: true,
            itemIndex: true,
            designItemKey: true,
            createdAt: true,
            record: {
              select: {
                id: true,
                orderId: true,
                accountEmail: true,
                orderStatus: true,
                productName: true,
                dtLocal: true,
                amount: true,
                currency: true,
                costTotal: true,
                designCost: true,
                refundAmount: true,
                ffCode: true,
                trackingCode: true,
                ffNote: true,
                etsyFees: true,
                details: true,
              },
            },
          },
        })
      : [];
    const linksByProduct = new Map<string, typeof links>();
    links.forEach((link) => {
      const list = linksByProduct.get(link.productId) ?? [];
      list.push(link);
      linksByProduct.set(link.productId, list);
    });
    const emailById = await emailsByUserIds(products.flatMap((product) => [product.createdById, product.fileUploadedById]));

    return res.status(200).json({
      products: products.map((product) => ({
        ...product,
        imageCount: Number(product.imageCount ?? 0),
        createdByEmail: product.createdById ? emailById.get(product.createdById) ?? null : null,
        fileUploadedByEmail: product.fileUploadedById ? emailById.get(product.fileUploadedById) ?? null : null,
        designLinks: linksByProduct.get(product.id) ?? [],
      })),
    });
  } catch (error) {
    return serverError(res, error);
  }
}
