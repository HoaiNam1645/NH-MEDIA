/**
 * Gmail Pub/Sub webhook — Prisma version.
 *
 * Flow:
 *   1. Google Pub/Sub POSTs here whenever a watched Gmail mailbox gets new mail.
 *   2. We look up the matching MailAccount by email and resolve the team.
 *   3. Fetch new messages via Gmail history API since the account's lastKnownHistoryId.
 *   4. Parse each new message with RULES → produce Records.
 *   5. Upsert Records into MySQL (idempotent on emailId).
 *   6. Update the account's lastKnownHistoryId.
 *   7. Insert a Notification row for each detected order/funds event (FCM disabled).
 *
 * Security: the request URL must include ?token=<WEBHOOK_SECRET_TOKEN>.
 */

import { Buffer } from 'buffer';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from './_lib/prisma.js';
import { getAccessTokenFromRefreshToken } from './_lib/googleAuthHelper.js';
import { parseMessage, RULES } from '../src/services/rules.js';
import { getHtmlFromGmailPayload, getPlainTextFromGmailPayload, hydrateGmailTextParts } from './_lib/gmailHelper.js';
import { triggerSyncSafe } from './_lib/exportSync.js';
import { triggerTelegramNotificationsSafe } from './_lib/telegramHelper.js';
import { syncEmailRefundTotal } from './_lib/refundTotals.js';

type NotificationEvent = { emailId: string; type: 'order' | 'funds' | 'message'; text: string };

function getCancellationTransactionId(record: any): string | null {
  const fromDetails = record?.details?.cancellation?.transactionId;
  const fromOrderId = record?.source === 'Etsy_Cancelled' ? record?.orderId : null;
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
  if (req.method !== 'POST') {
    res.setHeader('Allow', ['POST']);
    return res.status(405).send('Method Not Allowed');
  }

  const { token } = req.query;
  if (token !== process.env.WEBHOOK_SECRET_TOKEN) {
    console.warn('[gmail-webhook] Unauthorized webhook call attempt');
    return res.status(401).send('Unauthorized');
  }

  try {
    const pubSubMessage = (req.body && (req.body as any).message) || null;
    if (!pubSubMessage || !pubSubMessage.data) {
      console.warn('[gmail-webhook] Invalid Pub/Sub message received:', req.body);
      return res.status(400).send('Invalid Pub/Sub message');
    }

    const data = JSON.parse(Buffer.from(pubSubMessage.data, 'base64').toString('utf-8'));
    const userEmail: string | undefined = data.emailAddress;
    const newHistoryId: string | undefined = data.historyId;

    console.log(`[gmail-webhook] received push for ${userEmail}, historyId=${newHistoryId}`);

    if (!userEmail || !newHistoryId) {
      return res.status(400).send('Missing emailAddress or historyId');
    }

    // 1. Look up MailAccount by email (across all teams, since one email = one account)
    const account = await prisma.mailAccount.findFirst({
      where: { email: userEmail, provider: 'GMAIL' },
    });

    if (!account) {
      console.warn(`[gmail-webhook] no MailAccount registered for ${userEmail}`);
      return res.status(204).send('');
    }

    const teamId = account.teamId;
    const shopName = account.label || userEmail;
    const refreshToken = account.token;
    const lastKnownHistoryId = account.lastKnownHistoryId;

    // First-time webhook: just store the historyId so we have a starting point.
    if (!lastKnownHistoryId) {
      await prisma.mailAccount.update({
        where: { id: account.id },
        data: { lastKnownHistoryId: String(newHistoryId) },
      });
      return res.status(204).send('');
    }

    // 2. Exchange refresh token for short-lived access token
    const accessToken = await getAccessTokenFromRefreshToken(refreshToken);
    const historyUrl = `https://gmail.googleapis.com/gmail/v1/users/me/history?startHistoryId=${lastKnownHistoryId}&historyTypes=messageAdded`;

    const historyResponse = await fetch(historyUrl, {
      headers: { Authorization: `Bearer ${accessToken}` },
    });

    if (!historyResponse.ok) {
      const errorText = await historyResponse.text();
      // Any 404 from /history means the stored historyId is too old (or the
      // mailbox was reset). Rebase to the newer id from the Pub/Sub message so
      // future pushes succeed.
      if (historyResponse.status === 404) {
        await prisma.mailAccount.update({
          where: { id: account.id },
          data: { lastKnownHistoryId: String(newHistoryId) },
        });
        console.warn(`[gmail-webhook] history 404 — rebased ${userEmail} to ${newHistoryId}`);
        return res.status(204).send('');
      }
      console.warn('[gmail-webhook] history API non-OK', historyResponse.status, errorText);
      return res.status(204).send('');
    }

    const historyData = await historyResponse.json();

    if (!historyData.history || historyData.history.length === 0) {
      console.log(`[gmail-webhook] no new history items for ${userEmail} (cursor ${lastKnownHistoryId} → ${newHistoryId})`);
      await prisma.mailAccount.update({
        where: { id: account.id },
        data: { lastKnownHistoryId: String(newHistoryId) },
      });
      return res.status(204).send('');
    }

    console.log(`[gmail-webhook] processing ${historyData.history.length} history items for ${userEmail}`);

    // 3. For each new message, fetch + parse
    const newRecords: any[] = [];
    const notificationEvents: NotificationEvent[] = [];

    for (const item of historyData.history as any[]) {
      if (!item.messagesAdded) continue;

      for (const msgHeader of item.messagesAdded) {
        if (!msgHeader.message.labelIds?.includes('INBOX')) continue;

        const msgId = msgHeader.message.id as string;
        const msgUrl = `https://www.googleapis.com/gmail/v1/users/me/messages/${msgId}?format=full`;

        const msgResponse = await fetch(msgUrl, {
          headers: { Authorization: `Bearer ${accessToken}` },
        });

        if (!msgResponse.ok) continue;

        const msgData = await msgResponse.json();
        await hydrateGmailTextParts(msgData.payload, async (attachmentId) => {
          const attachmentResponse = await fetch(
            `https://gmail.googleapis.com/gmail/v1/users/me/messages/${msgId}/attachments/${attachmentId}`,
            { headers: { Authorization: `Bearer ${accessToken}` } },
          );
          if (!attachmentResponse.ok) return '';
          return (await attachmentResponse.json()).data || '';
        });
        const subject =
          msgData.payload?.headers?.find((h: any) => (h.name || '').toLowerCase() === 'subject')
            ?.value || '';
        const htmlBody = getHtmlFromGmailPayload(msgData.payload);
        const plainBody = getPlainTextFromGmailPayload(msgData.payload);
        const bodyForParsing = htmlBody || plainBody || '';

        console.log(`[gmail-webhook] inspecting msg ${msgId}: subject="${subject.slice(0, 80)}"`);

        let matched = false;
        for (const rule of RULES) {
          const parsedData = parseMessage(rule, subject, msgData.snippet || '', bodyForParsing);
          if (!parsedData) continue;
          matched = true;
          console.log(`[gmail-webhook]   matched rule=${rule.name} orderId=${parsedData.order_id} amount=${parsedData.amount}`);

          const dtLocal = new Date(parseInt(msgData.internalDate, 10));

          const recordData: any = {
            emailId: msgData.id,
            dtLocal,
            amount: parsedData.amount ?? 0,
            orderId: parsedData.order_id ?? null,
            currency: parsedData.currency ?? null,
            source: rule.name,
            accountEmail: userEmail,
            kind:
              parsedData.kind === 'order'
                ? 'ORDER'
                : parsedData.kind === 'Funds'
                ? 'FUNDS'
                : parsedData.kind === 'case'
                ? 'CASE'
                : parsedData.kind === 'message'
                ? 'MESSAGE'
                : 'HELP',
            caseMsg: parsedData.case_msg ?? null,
            helpKind: parsedData.help_kind ?? null,
            costTotal: parsedData.cost_total ?? null,
            designCost: parsedData.design_cost ?? null,
            refundAmount: (parsedData as any).refund_amount ?? null,
            ffCode: parsedData.ff_code ?? null,
            productName: parsedData.product_name ?? null,
            details: (parsedData as any).details ?? null,
          };

          newRecords.push(recordData);

          if (parsedData.kind === 'order') {
            notificationEvents.push({
              emailId: msgData.id,
              type: 'order',
              text: `New Order: ${parsedData.order_id || 'Unknown'} - $${parsedData.amount} (${shopName})`,
            });
          } else if (parsedData.kind === 'Funds') {
            notificationEvents.push({
              emailId: msgData.id,
              type: 'funds',
              text: `Funds Received: $${parsedData.amount} ${parsedData.currency || ''} (${shopName})`,
            });
          } else if (parsedData.kind === 'message') {
            notificationEvents.push({
              emailId: msgData.id,
              type: 'message',
              text: `${parsedData.case_msg || 'Buyer sent you a message'}${parsedData.order_id ? ` (Order #${parsedData.order_id})` : ''} (${shopName})`,
            });
          }
          break;
        }
        if (!matched) {
          console.log(`[gmail-webhook]   no rule matched msg ${msgId}`);
        }
      }
    }

    // 4. Persist records (idempotent on teamId+emailId)
    // Dedupe by emailId first — multiple records with the same emailId in one
    // batch would race each other inside the upsert and trip the
    // Record_teamId_emailId unique constraint. Keep the last occurrence.
    const recordsByEmailId = new Map<string, (typeof newRecords)[number]>();
    for (const r of newRecords) {
      if (!r.emailId) continue; // skip records without an emailId (can't dedupe/upsert on it)
      recordsByEmailId.set(r.emailId, r);
    }
    const dedupedRecords = Array.from(recordsByEmailId.values());

    const savedRecords: any[] = [];
    const existingEmailIds = new Set<string>();
    if (dedupedRecords.length > 0) {
      const existingRecords = await prisma.record.findMany({
        where: { teamId, emailId: { in: dedupedRecords.map((r) => r.emailId) } },
        select: { emailId: true },
      });
      existingRecords.forEach((r) => { if (r.emailId) existingEmailIds.add(r.emailId); });

      // Gmail messages are immutable. Existing email IDs must never rewrite
      // user-managed order fields such as Design classification and notes.
      for (const r of dedupedRecords) {
        if (existingEmailIds.has(r.emailId)) continue;

        const cancellationTransactionId = getCancellationTransactionId(r);
        if (r.source === 'Etsy_Cancelled' && cancellationTransactionId) {
          const matchedOrderId = await findOrderIdByTransactionId(
            teamId,
            cancellationTransactionId,
            account.id,
            userEmail
          );
          if (matchedOrderId) {
            r.orderId = matchedOrderId;
            r.details = {
              ...(r.details || {}),
              cancellation: {
                ...(r.details?.cancellation || {}),
                transactionId: cancellationTransactionId,
                matchedOrderId,
              },
            };
            await prisma.record.updateMany({
              where: {
                teamId,
                kind: 'ORDER',
                source: 'Etsy_Sales',
                orderId: matchedOrderId,
                deletedAt: null,
              },
              data: { orderStatus: 'CANCELLED' },
            });
          }
        }

        try {
          const saved = await prisma.record.create({
            data: {
              teamId,
              accountId: account.id,
              ...r,
              orderStatus: r.kind === 'ORDER' ? 'NEW' : null,
            },
          });
          savedRecords.push(saved);
        } catch (error: any) {
          if (error?.code !== 'P2002') throw error;
        }
      }
      console.log(`[gmail-webhook] Persisted ${savedRecords.length} new records for ${userEmail}`);
    }

    const refundOrderIds = new Set(
      savedRecords
        .filter((record) => record.source === 'Etsy_Refund' && record.orderId)
        .map((record) => String(record.orderId))
    );
    for (const orderId of refundOrderIds) {
      await syncEmailRefundTotal({ teamId, orderId, accountId: account.id, accountEmail: userEmail });
    }
    const newlyCreatedRecords = savedRecords;
    const newlyCreatedEmailIds = new Set(newlyCreatedRecords.map((record) => record.emailId).filter(Boolean));
    const freshNotificationEvents = notificationEvents.filter((event) => newlyCreatedEmailIds.has(event.emailId));

    // Real-time outbound sync: push freshly-saved Etsy orders to feline
    // (fire-and-forget; failures stay PENDING/FAILED for the cron to retry).
    triggerSyncSafe(savedRecords);
    triggerTelegramNotificationsSafe(newlyCreatedRecords);

    // 5. Advance the history cursor
    await prisma.mailAccount.update({
      where: { id: account.id },
      data: { lastKnownHistoryId: String(newHistoryId) },
    });

    // 6. Notifications (FCM disabled — persist to DB so the bell shows them)
    if (freshNotificationEvents.length > 0) {
      const appUrl = process.env.NEXT_PUBLIC_APP_URL || '';
      const orders = freshNotificationEvents.filter((e) => e.type === 'order');
      const funds = freshNotificationEvents.filter((e) => e.type === 'funds');
      const messages = freshNotificationEvents.filter((e) => e.type === 'message');

      if (freshNotificationEvents.length === 1) {
        const evt = freshNotificationEvents[0];
        await prisma.notification.create({
          data: {
            teamId,
            type: evt.type === 'order' ? 'NEW_ORDER' : evt.type === 'message' ? 'CASE_HELP' : 'FUND',
            title: evt.type === 'order' ? 'New Order!' : evt.type === 'message' ? 'New Message' : 'Funds Received!',
            body: evt.text,
            data: {
              url:
                evt.type === 'order'
                  ? `${appUrl}/?tab=Order+List`
                  : evt.type === 'message'
                  ? `${appUrl}/support?support=Message`
                  : `${appUrl}/?tab=Overview`,
            } as any,
          },
        });
      } else {
        if (orders.length > 0) {
          await prisma.notification.create({
            data: {
              teamId,
              type: 'NEW_ORDER',
              title: 'New Orders Arrived',
              body: `You have ${orders.length} new orders.`,
              data: { url: `${appUrl}/?tab=Order+List`, count: orders.length } as any,
            },
          });
        }
        if (funds.length > 0) {
          await prisma.notification.create({
            data: {
              teamId,
              type: 'FUND',
              title: 'New Funds Received',
              body: `You have ${funds.length} new payout updates.`,
              data: { url: `${appUrl}/?tab=Overview`, count: funds.length } as any,
            },
          });
        }
        if (messages.length > 0) {
          await prisma.notification.create({
            data: {
              teamId,
              type: 'CASE_HELP',
              title: messages.length === 1 ? 'New Message' : 'New Messages',
              body: messages.length === 1 ? messages[0].text : `You have ${messages.length} new buyer messages.`,
              data: { url: `${appUrl}/support?support=Message`, count: messages.length } as any,
            },
          });
        }
      }
    }

    return res.status(204).send('');
  } catch (error: any) {
    console.error('[API /gmail-webhook Error]', error);
    return res.status(500).send(error?.message || 'Internal Server Error');
  }
}
