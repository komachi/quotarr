import { randomUUID } from 'node:crypto';
import type { Knex } from 'knex';
import type { Role, UserPublic } from '../../shared/types.js';
import { hashPassword, isBcryptHash, verifyPassword } from '../auth/passwords.js';
import type { AppConfig } from '../config.js';
import { nowIso } from '../db/json.js';
import { AppError } from '../errors.js';

interface UserRow {
  id: string;
  username: string;
  password_hash: string | null;
  role: Role;
  source: 'local' | 'oidc';
  oidc_subject: string | null;
  email: string | null;
  display_name: string | null;
  created_at: string;
  updated_at: string;
  last_login_at: string | null;
}

export function rowToUserPublic(row: UserRow): UserPublic {
  return {
    id: row.id,
    username: row.username,
    role: row.role,
    source: row.source,
    email: row.email,
    displayName: row.display_name,
    createdAt: row.created_at,
    lastLoginAt: row.last_login_at,
  };
}

function isUniqueViolation(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  return e?.code === '23505' || /unique/i.test(e?.message ?? '');
}

export async function getUserById(knex: Knex, id: string): Promise<UserPublic | null> {
  const row = await knex('users').where({ id }).first();
  return row ? rowToUserPublic(row) : null;
}

export async function listUsers(knex: Knex): Promise<UserPublic[]> {
  const rows = await knex('users').orderBy('created_at');
  return rows.map(rowToUserPublic);
}

export async function createUser(
  knex: Knex,
  input: { username: string; password?: string; passwordHash?: string; role: Role },
): Promise<UserPublic> {
  const passwordHash =
    input.passwordHash ?? (input.password ? await hashPassword(input.password) : null);
  if (!passwordHash) throw new AppError(400, 'A password or password hash is required');
  const id = randomUUID();
  const ts = nowIso();
  try {
    await knex('users').insert({
      id,
      username: input.username,
      password_hash: passwordHash,
      role: input.role,
      source: 'local',
      oidc_subject: null,
      email: null,
      display_name: null,
      created_at: ts,
      updated_at: ts,
      last_login_at: null,
    });
  } catch (err) {
    if (isUniqueViolation(err)) throw new AppError(409, 'Username already exists');
    throw err;
  }
  const user = await getUserById(knex, id);
  if (!user) throw new AppError(500, 'Failed to create user');
  return user;
}

export async function authenticate(
  knex: Knex,
  username: string,
  password: string,
): Promise<UserPublic | null> {
  const row = await knex('users').where({ username, source: 'local' }).first();
  if (!row?.password_hash) return null;
  if (!(await verifyPassword(password, row.password_hash))) return null;
  const ts = nowIso();
  await knex('users').where({ id: row.id }).update({ last_login_at: ts });
  return rowToUserPublic({ ...row, last_login_at: ts });
}

export async function seedAdmin(knex: Knex, config: AppConfig): Promise<void> {
  const row = await knex('users').count('* as n').first();
  const count = Number(row?.n ?? 0);
  if (count > 0) return;
  if (!config.adminUsername || !config.adminPassword) {
    console.warn(
      '[quotarr] No users exist and ADMIN_USERNAME/ADMIN_PASSWORD are not set; configure an admin to log in.',
    );
    return;
  }
  await createUser(knex, {
    username: config.adminUsername,
    ...(isBcryptHash(config.adminPassword)
      ? { passwordHash: config.adminPassword }
      : { password: config.adminPassword }),
    role: 'admin',
  });
  console.log(`[quotarr] Seeded admin user "${config.adminUsername}" from environment`);
}

async function countAdmins(knex: Knex): Promise<number> {
  const row = await knex('users').where({ role: 'admin' }).count('* as n').first();
  return Number(row?.n ?? 0);
}

export async function updateUser(
  knex: Knex,
  id: string,
  patch: { role?: Role; email?: string | null; displayName?: string | null },
): Promise<UserPublic> {
  const existing = await knex('users').where({ id }).first();
  if (!existing) throw new AppError(404, 'User not found');
  if (patch.role && patch.role !== existing.role) {
    if (existing.role === 'admin' && patch.role !== 'admin' && (await countAdmins(knex)) <= 1) {
      throw new AppError(400, 'Cannot demote the last admin');
    }
  }
  const update: Record<string, unknown> = { updated_at: nowIso() };
  if (patch.role !== undefined) update.role = patch.role;
  if (patch.email !== undefined) update.email = patch.email;
  if (patch.displayName !== undefined) update.display_name = patch.displayName;
  await knex('users').where({ id }).update(update);
  const user = await getUserById(knex, id);
  if (!user) throw new AppError(500, 'Failed to update user');
  return user;
}

export async function setUserPassword(knex: Knex, id: string, password: string): Promise<void> {
  const existing = await knex('users').where({ id }).first();
  if (!existing) throw new AppError(404, 'User not found');
  if (existing.source !== 'local') throw new AppError(400, 'Cannot set a password on an OIDC user');
  await knex('users')
    .where({ id })
    .update({ password_hash: await hashPassword(password), updated_at: nowIso() });
}

export async function deleteUser(knex: Knex, id: string, currentUserId: string): Promise<void> {
  if (id === currentUserId) throw new AppError(400, 'Cannot delete your own account');
  const existing = await knex('users').where({ id }).first();
  if (!existing) throw new AppError(404, 'User not found');
  if (existing.role === 'admin' && (await countAdmins(knex)) <= 1) {
    throw new AppError(400, 'Cannot delete the last admin');
  }
  await knex('users').where({ id }).delete();
}

export async function upsertOidcUser(
  knex: Knex,
  identity: {
    subject: string;
    username: string;
    email: string | null;
    displayName: string | null;
    role: Role;
  },
): Promise<UserPublic> {
  const ts = nowIso();
  const existing = await knex('users').where({ oidc_subject: identity.subject }).first();
  if (existing) {
    await knex('users').where({ id: existing.id }).update({
      role: identity.role,
      email: identity.email,
      display_name: identity.displayName,
      last_login_at: ts,
      updated_at: ts,
    });
    const user = await getUserById(knex, existing.id);
    if (!user) throw new AppError(500, 'Failed to update OIDC user');
    return user;
  }

  let username = identity.username;
  const clash = await knex('users').where({ username }).first();
  if (clash) username = `${username}-${identity.subject.slice(0, 8)}`;

  const id = randomUUID();
  await knex('users').insert({
    id,
    username,
    password_hash: null,
    role: identity.role,
    source: 'oidc',
    oidc_subject: identity.subject,
    email: identity.email,
    display_name: identity.displayName,
    created_at: ts,
    updated_at: ts,
    last_login_at: ts,
  });
  const user = await getUserById(knex, id);
  if (!user) throw new AppError(500, 'Failed to provision OIDC user');
  return user;
}
