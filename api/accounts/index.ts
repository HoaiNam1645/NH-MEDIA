import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from '../_lib/prisma.js';
import { requireAuth } from '../_lib/auth.js';
import { badRequest, methodNotAllowed, parseDate, serverError } from '../_lib/helpers.js';

export default async function handler(req: VercelRequest, res: VercelResponse) {
  const auth = await requireAuth(req, res);
  if (!auth) return;

  try {
    if (req.method === 'GET') {
      const accounts = await prisma.mailAccount.findMany({
        where: { teamId: auth.teamId },
        orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
      });

      // Visibility scoping:
      //   OWNER  → all team accounts
      //   LEADER → accounts linked by their seller-team members (+ own allowedAccounts)
      //   USER   → accounts they linked themselves (+ own allowedAccounts)
      let scoped = accounts;
      if (auth.role !== 'OWNER') {
        const me = await prisma.user.findUnique({
          where: { id: auth.userId },
          select: { id: true, sellerTeamId: true, allowedAccounts: true },
        });
        const allowedEmails = new Set(
          Array.isArray(me?.allowedAccounts) ? (me!.allowedAccounts as string[]) : []
        );
        const linkerIds = new Set<string>([auth.userId]);
        if (auth.role === 'LEADER' && me?.sellerTeamId) {
          const members = await prisma.user.findMany({
            where: { teamId: auth.teamId, sellerTeamId: me.sellerTeamId },
            select: { id: true },
          });
          members.forEach((m) => linkerIds.add(m.id));
        }
        scoped = accounts.filter(
          (a) => (a.linkedByUserId && linkerIds.has(a.linkedByUserId)) || allowedEmails.has(a.email)
        );
      }

      // Attach the linker's email for display in the Mail Accounts list.
      const linkerUserIds = Array.from(
        new Set(scoped.map((a) => a.linkedByUserId).filter(Boolean))
      ) as string[];
      const linkers = linkerUserIds.length
        ? await prisma.user.findMany({ where: { id: { in: linkerUserIds } }, select: { id: true, email: true } })
        : [];
      const linkerEmailById = new Map(linkers.map((u) => [u.id, u.email]));
      const withLinker = scoped.map((a) => ({
        ...a,
        linkedByEmail: a.linkedByUserId ? linkerEmailById.get(a.linkedByUserId) ?? null : null,
      }));

      return res.status(200).json({ accounts: withLinker });
    }

    if (req.method === 'POST') {
      const { email, label, provider, token, platforms, sortOrder } = req.body || {};
      if (!email || !provider || !token) {
        return badRequest(res, 'email, provider, token are required');
      }
      const providerEnum = String(provider).toUpperCase() === 'OUTLOOK' ? 'OUTLOOK' : 'GMAIL';

      let account = await prisma.mailAccount.upsert({
        where: { teamId_email: { teamId: auth.teamId, email: String(email).toLowerCase() } },
        update: {
          token: String(token),
          label: label ?? undefined,
          platforms: platforms ?? undefined,
        },
        create: {
          teamId: auth.teamId,
          email: String(email).toLowerCase(),
          label: label || null,
          provider: providerEnum,
          token: String(token),
          platforms: platforms ?? null,
          sortOrder: typeof sortOrder === 'number' ? sortOrder : null,
          // Record who connected this mailbox (drives per-user visibility).
          linkedByUserId: auth.userId,
        },
      });
      // Legacy accounts have no linker — the next user who re-links it claims it.
      if (!account.linkedByUserId) {
        account = await prisma.mailAccount.update({
          where: { id: account.id },
          data: { linkedByUserId: auth.userId },
        });
      }
      return res.status(201).json({ account });
    }

    return methodNotAllowed(res, ['GET', 'POST']);
  } catch (err) {
    return serverError(res, err);
  }
}
