import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from '../../_lib/prisma.js';
import { methodNotAllowed, notFound, serverError } from '../../_lib/helpers.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'GET') return methodNotAllowed(res, ['GET']);

  const token = Array.isArray(req.query.token) ? req.query.token[0] : req.query.token;
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) return notFound(res);

  try {
    const share = await prisma.productPublicShare.findUnique({
      where: { token },
      select: {
        product: {
          select: { title: true, images: true, updatedAt: true },
        },
      },
    });
    if (!share) return notFound(res, 'This file link is unavailable');

    const rawFiles = Array.isArray(share.product.images) ? share.product.images as any[] : [];
    const files = rawFiles
      .filter((file) => typeof file?.url === 'string' && /^https:\/\//i.test(file.url))
      .map((file) => ({
        url: file.url,
        name: typeof file.name === 'string' && file.name.trim()
          ? file.name.trim()
          : String(file.publicId || file.url).split('/').pop() || 'File',
        format: typeof file.format === 'string' ? file.format : null,
        bytes: Number.isFinite(Number(file.bytes)) ? Number(file.bytes) : null,
      }));

    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({
      folder: share.product.title || 'Shared files',
      updatedAt: share.product.updatedAt,
      files,
    });
  } catch (err) {
    return serverError(res, err);
  }
}
