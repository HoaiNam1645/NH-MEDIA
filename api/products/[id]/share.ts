import { randomBytes } from 'node:crypto';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from '../../_lib/prisma.js';
import { requireAuth } from '../../_lib/auth.js';
import { visibleCreatorIds } from '../../_lib/teamScope.js';
import { badRequest, methodNotAllowed, notFound, parseId, serverError } from '../../_lib/helpers.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (auth.role !== 'OWNER' && auth.role !== 'LEADER') {
    return res.status(403).json({ message: 'Owner or leader role required' });
  }

  const id = parseId(req.query.id);
  if (!id) return badRequest(res, 'id is required');

  try {
    const product = await prisma.product.findUnique({
      where: { id },
      select: { id: true, teamId: true, createdById: true },
    });
    if (!product || product.teamId !== auth.teamId) return notFound(res);

    const creatorIds = await visibleCreatorIds(auth);
    if (creatorIds && (!product.createdById || !creatorIds.includes(product.createdById))) {
      return notFound(res);
    }

    if (req.method === 'POST') {
      const share = await prisma.productPublicShare.upsert({
        where: { productId: product.id },
        update: {},
        create: {
          productId: product.id,
          token: randomBytes(32).toString('hex'),
          createdById: auth.userId,
        },
        select: { token: true },
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json({ path: `/share/files/${share.token}` });
    }

    if (req.method === 'DELETE') {
      await prisma.productPublicShare.deleteMany({ where: { productId: product.id } });
      return res.status(204).end();
    }

    return methodNotAllowed(res, ['POST', 'DELETE']);
  } catch (err) {
    return serverError(res, err);
  }
}
