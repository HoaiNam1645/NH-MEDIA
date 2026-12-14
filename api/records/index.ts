import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from '../_lib/prisma.js';
import { requireAuth } from '../_lib/auth.js';
import { badRequest, methodNotAllowed, parseDate, serverError } from '../_lib/helpers.js';
import { triggerSyncSafe } from '../_lib/exportSync.js';
import { triggerTelegramNotificationsSafe } from '../_lib/telegramHelper.js';
import { visibleAccountEmails } from '../_lib/teamScope.js';
import { syncEmailRefundTotal } from '../_lib/refundTotals.js';

const KIND_MAP: Record<string, 'ORDER' | 'FUNDS' | 'CASE' | 'HELP' | 'MESSAGE'> = {
  order: 'ORDER',
  Funds: 'FUNDS',
  funds: 'FUNDS',
  case: 'CASE',
  help: 'HELP',
  message: 'MESSAGE',
};

function toEnum(kind: unknown): 'ORDER' | 'FUNDS' | 'CASE' | 'HELP' | 'MESSAGE' | null {
  if (typeof kind !== 'string') return null;
  return KIND_MAP[kind] ?? null;
}

const USER_MANAGED_DETAIL_KEYS = ['designRequestedAt', 'designRequests', 'designTypes', 'orderNote'] as const;

function mergeRecordDetails(existing: any, incoming: any) {
  if (!existing || typeof existing !== 'object' || Array.isArray(existing)) return incoming;
  if (!incoming || typeof incoming !== 'object' || Array.isArray(incoming)) return existing;

  const merged: any = { ...existing, ...incoming };
  for (const key of USER_MANAGED_DETAIL_KEYS) {
    if (Object.prototype.hasOwnProperty.call(existing, key)) merged[key] = existing[key];
  }

  if (Array.isArray(incoming.items) && Array.isArray(existing.items)) {
    merged.items = incoming.items.map((item: any, index: number) => {
      const previous = existing.items[index];
      if (!previous || typeof previous !== 'object' || previous.sku === undefined) return item;
      return { ...item, sku: previous.sku };
    });
  }

  return merged;
}

function isRecentForTelegram(record: any): boolean {
  const maxHours = Math.max(Number(process.env.TELEGRAM_NOTIFY_MAX_RECORD_AGE_HOURS || 6), 0);
  if (!maxHours) return true;
  const ts = new Date(record?.dtLocal || record?.dt_local || 0).getTime();
  if (!Number.isFinite(ts)) return false;
  return Date.now() - ts <= maxHours * 60 * 60 * 1000;
}

function getCancellationTransactionId(record: any): string | null {
  const fromDetails = record?.details?.cancellation?.transactionId;
  const fromOrderId = record?.source === 'Etsy_Cancelled' ? (record?.order_id ?? record?.orderId) : null;
  const value = fromDetails ?? fromOrderId;
  return value ? String(value).trim() : null;
}

function hasTransactionId(details: any, transactionId: string): boolean {
  const items = Array.isArray(details?.items) ? details.items : [];
  return items.some((item: any) => String(item?.transactionId || '').trim() === transactionId);
}

async function findOrderIdByTransactionId(teamId: string, transactionId: string, accountId?: string | null, accountEmail?: string | null) {
  const baseWhere: any = {
    teamId,
    kind: 'ORDER',
    source: 'Etsy_Sales',
    deletedAt: null,
  };

  const scopedWhere = { ...baseWhere };
  if (accountId) scopedWhere.accountId = accountId;
  else if (accountEmail) scopedWhere.accountEmail = accountEmail;

  const findMatch = async (where: any) => {
    const candidates = await prisma.record.findMany({
      where,
      orderBy: { dtLocal: 'desc' },
      take: 10000,
      select: { orderId: true, details: true },
    });
    return candidates.find((record: any) => hasTransactionId(record.details, transactionId))?.orderId || null;
  };

  const scopedMatch = (accountId || accountEmail) ? await findMatch(scopedWhere) : null;
  return scopedMatch || await findMatch(baseWhere);
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    if (req.method === 'GET') {
      const { from, to, updatedSince, accountId, kind, q, limit = '5000', cursor } = req.query as Record<string, string>;

      const updatedSinceDate = parseDate(updatedSince);
      const where: any = {
        teamId: auth.teamId,
        ...(updatedSinceDate ? { updatedAt: { gte: updatedSinceDate } } : { deletedAt: null }),
      };

      // Server-side visibility: non-owners only see records of shops they can
      // access (leader = team's shops, user = own/allowed shops).
      const visibleEmails = await visibleAccountEmails(auth);
      if (visibleEmails) where.accountEmail = { in: visibleEmails };
      const fromDate = parseDate(from);
      const toDate = parseDate(to);
      if (fromDate || toDate) {
        where.dtLocal = {};
        if (fromDate) where.dtLocal.gte = fromDate;
        if (toDate) where.dtLocal.lte = toDate;
      }
      if (accountId) where.accountId = accountId;
      if (kind) {
        const k = toEnum(kind);
        if (k) where.kind = k;
      }
      if (q) {
        where.OR = [
          { orderId: { contains: q } },
          { productName: { contains: q } },
          { source: { contains: q } },
        ];
      }

      const take = Math.min(parseInt(limit, 10) || 5000, 10000);
      const records = await prisma.record.findMany({
        where,
        take,
        ...(cursor ? { skip: 1, cursor: { id: cursor } } : {}),
        orderBy: updatedSinceDate
          ? [{ updatedAt: 'asc' }, { id: 'asc' }]
          : [{ dtLocal: 'desc' }, { id: 'desc' }],
      });

      return res.status(200).json({
        records,
        nextCursor: records.length === take ? records[records.length - 1].id : null,
      });
    }

    if (req.method === 'PATCH') {
      const { ids, items, sku } = req.body || {};
      const itemUpdates = Array.isArray(items)
        ? items
          .filter((item: any) => typeof item?.recordId === 'string' && Number.isInteger(item?.itemIndex) && item.itemIndex >= 0)
          .map((item: any) => ({ recordId: item.recordId.trim(), itemIndex: item.itemIndex }))
        : [];
      if (typeof sku !== 'string') return badRequest(res, 'invalid sku');

      const cleanIds = itemUpdates.length > 0
        ? Array.from(new Set(itemUpdates.map((item) => item.recordId).filter(Boolean)))
        : Array.from(new Set((Array.isArray(ids) ? ids : []).filter((id: unknown) => typeof id === 'string' && id.trim()).map((id: string) => id.trim())));
      if (cleanIds.length === 0) return badRequest(res, 'ids or items array is required');
      if (cleanIds.length > 500) return badRequest(res, 'max 500 records per request');
      if (itemUpdates.length > 1000) return badRequest(res, 'max 1000 items per request');

      const cleanSku = sku.trim().slice(0, 190);
      if (!cleanSku) return badRequest(res, 'sku is required');

      const where: any = { teamId: auth.teamId, kind: 'ORDER', deletedAt: null, id: { in: cleanIds } };
      const visibleEmails = await visibleAccountEmails(auth);
      if (visibleEmails) where.accountEmail = { in: visibleEmails };

      const records = await prisma.record.findMany({
        where,
        select: { id: true, details: true, etsyFees: true },
      });

      let updatedItems = 0;
      for (const record of records) {
        const fees = record.etsyFees && typeof record.etsyFees === 'object' && !Array.isArray(record.etsyFees)
          ? (record.etsyFees as any)
          : {};
        const data: any = {};

        if (itemUpdates.length > 0) {
          const indexes = itemUpdates
            .filter((item) => item.recordId === record.id)
            .map((item) => item.itemIndex);
          const details = record.details && typeof record.details === 'object' && !Array.isArray(record.details)
            ? structuredClone(record.details as any)
            : null;
          if (!details || !Array.isArray(details.items)) continue;
          const uniqueIndexes = Array.from(new Set(indexes));
          uniqueIndexes.forEach((index) => {
            if (details.items[index] && typeof details.items[index] === 'object') {
              details.items[index] = { ...details.items[index], sku: cleanSku };
              updatedItems++;
            }
          });
          if (uniqueIndexes.length === 0) continue;
          data.details = details;
          if (details.items.length === 1) data.etsyFees = { ...fees, sku: cleanSku };
        } else {
          data.etsyFees = { ...fees, sku: cleanSku };
        }

        await prisma.record.update({
          where: { id: record.id },
          data,
        });
      }

      return res.status(200).json({ updated: records.length, updatedItems, sku: cleanSku });
    }

    if (req.method === 'POST') {
      // Bulk upsert from sync workers
      const { records, createOnly = false } = req.body || {};
      if (!Array.isArray(records) || records.length === 0) {
        return badRequest(res, 'records array is required');
      }

      // Dedupe by emailId so the same email isn't upserted twice in one batch.
      // Records without an emailId can't be deduped, so keep them all.
      const seenEmailIds = new Set<string>();
      const dedupedRecords = records.filter((r: any) => {
        const emailId = r.email_id ?? r.emailId ?? null;
        if (!emailId) return true;
        if (seenEmailIds.has(emailId)) return false;
        seenEmailIds.add(emailId);
        return true;
      });

      let upserted = 0;
      let skipped = 0;
      const savedRecords: any[] = [];
      const existingEmailIds = new Set<string>();
      const existingByEmailId = new Map<string, any>();
      const incomingEmailIds = dedupedRecords
        .map((r: any) => r.email_id ?? r.emailId ?? null)
        .filter((emailId: unknown): emailId is string => typeof emailId === 'string' && !!emailId);
      if (incomingEmailIds.length > 0) {
        const existingRecords = await prisma.record.findMany({
          where: { teamId: auth.teamId, emailId: { in: incomingEmailIds } },
          select: { emailId: true, details: true },
        });
        existingRecords.forEach((r) => {
          if (!r.emailId) return;
          existingEmailIds.add(r.emailId);
          existingByEmailId.set(r.emailId, r);
        });
      }
      const newlyCreatedRecords: any[] = [];
      for (const r of dedupedRecords) {
        const kindEnum = toEnum(r.kind) ?? 'ORDER';
        const emailId = r.email_id ?? r.emailId ?? null;
        const wasExisting = emailId ? existingEmailIds.has(emailId) : true;
        if (createOnly && wasExisting) {
          skipped++;
          continue;
        }
        const fields = {
          dtLocal: parseDate(r.dt_local || r.dtLocal) ?? new Date(),
          amount: r.amount ?? 0,
          orderId: r.order_id ?? r.orderId ?? null,
          currency: r.currency ?? null,
          source: r.source ?? null,
          accountEmail: r.account ?? r.accountEmail ?? null,
          accountId: r.accountId ?? null,
          kind: kindEnum,
          caseMsg: r.case_msg ?? r.caseMsg ?? null,
          helpKind: r.help_kind ?? r.helpKind ?? null,
          costTotal: r.cost_total ?? r.costTotal ?? null,
          designCost: r.design_cost ?? r.designCost ?? null,
          refundAmount: r.refund_amount ?? r.refundAmount ?? null,
          ffCode: r.ff_code ?? r.ffCode ?? null,
          productName: r.product_name ?? r.productName ?? null,
          details: r.details ?? undefined,
        };

        const cancellationTransactionId = getCancellationTransactionId(r);
        if (r.source === 'Etsy_Cancelled' && cancellationTransactionId) {
          const matchedOrderId = await findOrderIdByTransactionId(
            auth.teamId,
            cancellationTransactionId,
            fields.accountId,
            fields.accountEmail
          );

          if (matchedOrderId) {
            fields.orderId = matchedOrderId;
            fields.details = {
              ...(fields.details || {}),
              cancellation: {
                ...(fields.details?.cancellation || {}),
                transactionId: cancellationTransactionId,
                matchedOrderId,
              },
            };
            await prisma.record.updateMany({
              where: {
                teamId: auth.teamId,
                kind: 'ORDER',
                source: 'Etsy_Sales',
                orderId: matchedOrderId,
                deletedAt: null,
              },
              data: { orderStatus: 'CANCELLED' },
            });
          }
        }

        // Email re-parsing does not include fulfillment fields. Preserve the
        // existing values unless the caller explicitly supplied each field.
        const updateFields: any = { ...fields };
        const hasOwn = (key: string) => Object.prototype.hasOwnProperty.call(r, key);
        if (!hasOwn('cost_total') && !hasOwn('costTotal')) delete updateFields.costTotal;
        if (!hasOwn('design_cost') && !hasOwn('designCost')) delete updateFields.designCost;
        if (!hasOwn('refund_amount') && !hasOwn('refundAmount')) delete updateFields.refundAmount;
        if (!hasOwn('ff_code') && !hasOwn('ffCode')) delete updateFields.ffCode;
        if (!hasOwn('product_name') && !hasOwn('productName')) delete updateFields.productName;
        if (wasExisting && emailId && updateFields.details !== undefined) {
          updateFields.details = mergeRecordDetails(existingByEmailId.get(emailId)?.details, updateFields.details);
        }

        try {
          const saved = await prisma.record.upsert({
            where: emailId
              ? { teamId_emailId: { teamId: auth.teamId, emailId } }
              : { id: r.id || '__never__' },
            update: updateFields,
            create: {
              teamId: auth.teamId,
              emailId,
              ...fields,
              // New orders start the fulfillment pipeline; a manual status is
              // never overwritten because `update` doesn't touch orderStatus.
              orderStatus: kindEnum === 'ORDER' ? 'NEW' : null,
            },
          });
          savedRecords.push(saved);
          if (saved.source === 'Etsy_Refund' && saved.orderId) {
            await syncEmailRefundTotal({
              teamId: auth.teamId,
              orderId: saved.orderId,
              accountId: saved.accountId,
              accountEmail: saved.accountEmail,
            });
          }
          if (!wasExisting) newlyCreatedRecords.push(saved);
        } catch (e: any) {
          // P2002 = unique constraint race: a concurrent sync request inserted
          // this (teamId, emailId) between our SELECT and INSERT. Fall back to
          // an update so the batch still succeeds.
          if (e?.code === 'P2002' && emailId) {
            if (createOnly) {
              skipped++;
              continue;
            }
            const saved = await prisma.record.update({
              where: { teamId_emailId: { teamId: auth.teamId, emailId } },
              data: updateFields,
            });
            savedRecords.push(saved);
            if (saved.source === 'Etsy_Refund' && saved.orderId) {
              await syncEmailRefundTotal({
                teamId: auth.teamId,
                orderId: saved.orderId,
                accountId: saved.accountId,
                accountEmail: saved.accountEmail,
              });
            }
          } else {
            throw e;
          }
        }
        upserted++;
      }

      // Auto-advance to PRODUCING once a fulfillment code arrives, but only
      // from pre-production statuses (never off SHIPPED/ON_HOLD/CANCELLED).
      const producingIds = savedRecords
        .filter(
          (s) =>
            s.kind === 'ORDER' &&
            s.ffCode &&
            ['NEW', 'DESIGNING', 'READY', null].includes(s.orderStatus ?? null)
        )
        .map((s) => s.id);
      if (producingIds.length > 0) {
        await prisma.record.updateMany({
          where: { id: { in: producingIds }, deletedAt: null },
          data: { orderStatus: 'PRODUCING' },
        });
      }

      // Real-time outbound sync: push freshly-upserted Etsy orders to feline.
      triggerSyncSafe(savedRecords);
      triggerTelegramNotificationsSafe(newlyCreatedRecords.filter(isRecentForTelegram));

      return res.status(200).json({
        upserted,
        created: newlyCreatedRecords.length,
        updated: savedRecords.length - newlyCreatedRecords.length,
        skipped,
        records: savedRecords,
        createdRecords: newlyCreatedRecords,
      });
    }

    return methodNotAllowed(res, ['GET', 'PATCH', 'POST']);
  } catch (err) {
    return serverError(res, err);
  }
}
