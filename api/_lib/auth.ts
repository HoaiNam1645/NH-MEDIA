import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import type { VercelRequest, VercelResponse } from '@vercel/node';
import { prisma } from './prisma.js';

const JWT_SECRET = process.env.JWT_SECRET || '';
const JWT_EXPIRES_IN = process.env.JWT_EXPIRES_IN || '7d';

if (!JWT_SECRET) {
  console.warn('[auth] JWT_SECRET is not set');
}

export interface AuthTokenPayload {
  userId: string;
  teamId: string;
  role: 'OWNER' | 'LEADER' | 'USER' | 'FULFILLMENT' | 'DESIGN';
  email: string;
  sessionVersion: number;
}

export function signToken(payload: AuthTokenPayload): string {
  return jwt.sign(payload, JWT_SECRET, { expiresIn: JWT_EXPIRES_IN } as jwt.SignOptions);
}

export function verifyToken(token: string): AuthTokenPayload | null {
  try {
    return jwt.verify(token, JWT_SECRET) as AuthTokenPayload;
  } catch {
    return null;
  }
}

export function hashPassword(plain: string): Promise<string> {
  return bcrypt.hash(plain, 10);
}

export function comparePassword(plain: string, hash: string): Promise<boolean> {
  return bcrypt.compare(plain, hash);
}

/**
 * Extract & verify auth token from request.
 * Returns payload if valid, otherwise sends 401 response and returns null.
 */
export async function requireAuth(req: VercelRequest, res: VercelResponse): Promise<AuthTokenPayload | null> {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ message: 'Missing or invalid Authorization header' });
    return null;
  }
  const token = header.slice('Bearer '.length).trim();
  const payload = verifyToken(token);
  if (!payload) {
    res.status(401).json({ message: 'Invalid or expired token' });
    return null;
  }
  const user = await prisma.user.findUnique({
    where: { id: payload.userId },
    select: { email: true, role: true, teamId: true, sessionVersion: true, deletedAt: true },
  });
  if (!user || user.deletedAt) {
    res.status(401).json({ message: 'Session is no longer valid' });
    return null;
  }
  if (Number(payload.sessionVersion ?? 0) !== user.sessionVersion) {
    res.status(401).json({ message: 'Password changed. Please sign in again.' });
    return null;
  }
  return {
    ...payload,
    email: user.email,
    role: user.role,
    teamId: user.teamId,
    sessionVersion: user.sessionVersion,
  };
}

/**
 * Same as requireAuth but also enforces OWNER role.
 */
export async function requireOwner(req: VercelRequest, res: VercelResponse): Promise<AuthTokenPayload | null> {
  const payload = await requireAuth(req, res);
  if (!payload) return null;
  if (payload.role !== 'OWNER') {
    res.status(403).json({ message: 'Owner role required' });
    return null;
  }
  return payload;
}
