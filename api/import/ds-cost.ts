// Import design cost from a two-column Excel/CSV file.
// Duplicate Order IDs are summed, then the result replaces Record.designCost.

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from '../_lib/prisma.js';
import { requireAuth } from '../_lib/auth.js';
import { visibleAccountEmails } from '../_lib/teamScope.js';
import { badRequest, methodNotAllowed, serverError } from '../_lib/helpers.js';

const normId = (value: unknown): string => String(value ?? '').replace(/\s+/g, '').trim();
const round2 = (value: number): number => Math.round(value * 100) / 100;

export default async function handler(req: VercelRequest, res: VercelResponse) {
  if (req.method !== 'POST') return methodNotAllowed(res, ['POST']);
  const auth = await requireAuth(req, res);
  if (!auth) return;
  if (auth.role !== 'OWNER' && auth.role !== 'LEADER') {
    return res.status(403).json({ message: 'Owner or leader role required' });
  }

  try {
    const { rows, dryRun } = req.body || {};
    if (!Array.isArray(rows) || rows.length === 0) return badRequest(res, 'rows (array) is required');
    if (rows.length > 20000) return badRequest(res, 'Too many rows');

    const parsed: { orderId: string; cost: number }[] = [];
    for (const row of rows) {
      const orderId = normId(row?.orderId);
      const cost = typeof row?.cost === 'number' ? row.cost : parseFloat(String(row?.cost ?? '').replace(/[$,\s]/g, ''));
      if (!orderId || !Number.isFinite(cost) || cost < 0) continue;
      parsed.push({ orderId, cost });
    }
    if (parsed.length === 0) return badRequest(res, 'Không tìm thấy dòng Order ID và Cost hợp lệ');

    const costByOrderId = new Map<string, { cost: number; lines: number }>();
    for (const row of parsed) {
      const current = costByOrderId.get(row.orderId) || { cost: 0, lines: 0 };
      current.cost += row.cost;
      current.lines += 1;
      costByOrderId.set(row.orderId, current);
    }
    const orderIds = [...costByOrderId.keys()];
    const numericOrderIds = orderIds.filter((orderId) => /^\d+$/.test(orderId));

    const visibleAccounts = await visibleAccountEmails(auth);
    const records = await prisma.record.findMany({
      where: {
        teamId: auth.teamId,
        kind: 'ORDER',
        deletedAt: null,
        orderId: { in: numericOrderIds },
        ...(visibleAccounts ? { accountEmail: { in: visibleAccounts } } : {}),
      },
      select: { id: true, orderId: true, designCost: true },
    });

    const recordsByOrderId = new Map<string, { id: string; oldCost: number | null }[]>();
    for (const record of records) {
      if (!record.orderId) continue;
      const list = recordsByOrderId.get(record.orderId) || [];
      list.push({ id: record.id, oldCost: record.designCost == null ? null : Number(record.designCost) });
      recordsByOrderId.set(record.orderId, list);
    }

    const matched = orderIds
      .filter((orderId) => recordsByOrderId.has(orderId))
      .map((orderId) => {
        const linkedRecords = recordsByOrderId.get(orderId)!;
        const grouped = costByOrderId.get(orderId)!;
        return {
          orderId,
          cost: round2(grouped.cost),
          lines: grouped.lines,
          oldCost: linkedRecords[0].oldCost,
          recordIds: linkedRecords.map((record) => record.id),
        };
      });
    const unmatched = orderIds
      .filter((orderId) => !recordsByOrderId.has(orderId))
      .map((orderId) => ({
        orderId,
        cost: round2(costByOrderId.get(orderId)!.cost),
        lines: costByOrderId.get(orderId)!.lines,
        reason: /^\d+$/.test(orderId) ? 'Không tìm thấy đơn trong hệ thống' : 'Order ID không đúng định dạng số',
      }));

    const updated: typeof matched = [];
    const failed: Array<{ orderId: string; cost: number; lines: number; reason: string }> = [];
    if (!dryRun) {
      for (const item of matched) {
        try {
          const result = await prisma.record.updateMany({
            where: { id: { in: item.recordIds }, teamId: auth.teamId },
            data: { designCost: item.cost },
          });
          if (result.count !== item.recordIds.length) {
            failed.push({ orderId: item.orderId, cost: item.cost, lines: item.lines, reason: `Chỉ cập nhật ${result.count}/${item.recordIds.length} bản ghi` });
          } else {
            updated.push(item);
          }
        } catch (error: any) {
          failed.push({ orderId: item.orderId, cost: item.cost, lines: item.lines, reason: error?.message || 'Lỗi cập nhật cơ sở dữ liệu' });
        }
      }
    }

    const successful = dryRun ? matched : updated;
    return res.status(200).json({
      dryRun: !!dryRun,
      total: orderIds.length,
      matched,
      updated: successful,
      unmatched,
      failed,
      matchedCost: round2(matched.reduce((sum, item) => sum + item.cost, 0)),
      updatedCost: round2(successful.reduce((sum, item) => sum + item.cost, 0)),
      unmatchedCost: round2(unmatched.reduce((sum, item) => sum + item.cost, 0)),
      overwritten: successful.filter((item) => item.oldCost != null && item.oldCost !== item.cost).length,
    });
  } catch (error) {
    return serverError(res, error);
  }
}
