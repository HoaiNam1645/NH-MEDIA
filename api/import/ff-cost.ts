// Import factory fulfill cost (FF cost) from a factory debt sheet.
//
//   POST /api/import/ff-cost   { rows: [{ orderId, cost }], dryRun?: boolean }
//
// The client parses the Excel file and sends one row per sheet line. Lines are
// grouped by Order ID and their costs summed (one line per item), then written
// to Record.costTotal of the matching ORDER records (same team, exact Order ID).
// Only exact numeric Order IDs are eligible. Reprint/test suffixes such as CA,
// A, .1 or _test are reported as unmatched and never folded into a base order.
// The summed cost REPLACES any existing costTotal.
// dryRun=true only reports matched / unmatched without writing anything.

import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from '../_lib/prisma.js';
import { requireAuth } from '../_lib/auth.js';
import { visibleAccountEmails } from '../_lib/teamScope.js';
import { badRequest, methodNotAllowed, serverError } from '../_lib/helpers.js';

const normId = (v: unknown): string => String(v ?? '').replace(/\s+/g, '').trim();
const round2 = (n: number) => Math.round(n * 100) / 100;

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
      const cost = typeof row?.cost === 'number' ? row.cost : parseFloat(String(row?.cost ?? '').replace(/,/g, ''));
      if (!orderId || !isFinite(cost)) continue;
      parsed.push({ orderId, cost });
    }
    if (parsed.length === 0) return badRequest(res, 'Không tìm thấy dòng nào có Order Id và total cost hợp lệ');
    const exactOrderIds = [...new Set(parsed.filter((p) => /^\d+$/.test(p.orderId)).map((p) => p.orderId))];

    const visibleAccounts = await visibleAccountEmails(auth);
    const records = await prisma.record.findMany({
      where: {
        teamId: auth.teamId,
        kind: 'ORDER',
        deletedAt: null,
        orderId: { in: exactOrderIds },
        ...(visibleAccounts ? { accountEmail: { in: visibleAccounts } } : {}),
      },
      select: { id: true, orderId: true, costTotal: true },
    });

    const recordsById = new Map<string, { id: string; oldCost: number | null }[]>();
    for (const r of records) {
      if (!r.orderId) continue;
      const list = recordsById.get(r.orderId) || [];
      list.push({ id: r.id, oldCost: r.costTotal != null ? Number(r.costTotal) : null });
      recordsById.set(r.orderId, list);
    }

    // Group exact sheet IDs only. Non-numeric suffix variants remain unmatched.
    const costById = new Map<string, { cost: number; lines: number; mergedFrom: string[] }>();
    for (const p of parsed) {
      const key = p.orderId;
      const cur = costById.get(key) || { cost: 0, lines: 0, mergedFrom: [] };
      cur.cost += p.cost;
      cur.lines += 1;
      costById.set(key, cur);
    }
    const ids = [...costById.keys()];

    const matched = ids
      .filter((id) => recordsById.has(id))
      .map((id) => {
        const recs = recordsById.get(id)!;
        return {
          orderId: id,
          cost: round2(costById.get(id)!.cost),
          lines: costById.get(id)!.lines,
          mergedFrom: costById.get(id)!.mergedFrom,
          oldCost: recs[0].oldCost,
          recordIds: recs.map((r) => r.id),
        };
      });
    const unmatched = ids
      .filter((id) => !recordsById.has(id))
      .map((id) => ({ orderId: id, cost: round2(costById.get(id)!.cost), lines: costById.get(id)!.lines }));

    if (!dryRun && matched.length > 0) {
      await prisma.$transaction(
        matched.map((m) => prisma.record.updateMany({
          where: { id: { in: m.recordIds }, teamId: auth.teamId },
          data: { costTotal: m.cost },
        })),
      );
    }

    return res.status(200).json({
      dryRun: !!dryRun,
      total: ids.length,
      matched,
      unmatched,
      matchedCost: round2(matched.reduce((s, m) => s + m.cost, 0)),
      unmatchedCost: round2(unmatched.reduce((s, m) => s + m.cost, 0)),
    });
  } catch (err) {
    return serverError(res, err);
  }
}
