import crypto from 'node:crypto';
import { hashPassword } from './auth/session.js';
import type { Repository, UserRecord } from './storage/repository.js';

const DEMO_USERS_SPEC: Array<{
  id: string;
  name: string;
  email: string;
  role: 'member' | 'steward';
}> = [
  {
    id: 'demo-maya-lin',
    name: 'Maya Lin (Owner)',
    email: 'maya@reclaim.demo',
    role: 'member',
  },
  {
    id: 'demo-arjun-patel',
    name: 'Arjun Patel (Finder)',
    email: 'arjun@reclaim.demo',
    role: 'member',
  },
  {
    id: 'demo-elena-vance',
    name: 'Elena Vance (Campus Steward)',
    email: 'elena@reclaim.demo',
    role: 'steward',
  },
];

export async function ensureDemoUsers(repo: Repository, enabled: boolean): Promise<void> {
  if (!enabled) return;

  const now = new Date().toISOString();
  for (const spec of DEMO_USERS_SPEC) {
    const existing = await repo.findUserById(spec.id);
    if (existing) continue;
    const user: UserRecord = {
      id: spec.id,
      name: spec.name,
      email: spec.email,
      // Random unguessable password; demo login uses explicit demo-login endpoint when enabled
      passwordHash: hashPassword(crypto.randomBytes(24).toString('hex')),
      role: spec.role,
      isDemo: true,
      createdAt: now,
    };
    await repo.createUser(user);
  }
}
