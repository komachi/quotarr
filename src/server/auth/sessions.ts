import { randomBytes } from 'node:crypto';
import type { FastifyReply, FastifyRequest } from 'fastify';
import fp from 'fastify-plugin';
import type { Knex } from 'knex';
import type { Role } from '../../shared/types.js';
import { nowIso, readJson, writeJson } from '../db/json.js';

export interface SessionUser {
  id: string;
  username: string;
  role: Role;
}

export interface SessionData {
  user?: SessionUser;
  oidc?: { state: string; nonce: string; codeVerifier: string };
}

declare module 'fastify' {
  interface FastifyRequest {
    sessionId: string | null;
    sessionData: SessionData | null;
  }
}

export const SESSION_COOKIE = 'quotarr_sid';

export interface SessionPluginOptions {
  knex: Knex;
  ttlHours: number;
  secure: boolean;
}

async function sessions(app: import('fastify').FastifyInstance, opts: SessionPluginOptions) {
  app.decorateRequest('sessionId', null);
  app.decorateRequest('sessionData', null);

  app.addHook('onRequest', async (request) => {
    const sid = request.cookies[SESSION_COOKIE];
    if (!sid) return;
    const row = await opts.knex('sessions').where({ sid }).first();
    if (!row) return;
    if (row.expires <= nowIso()) {
      await opts.knex('sessions').where({ sid }).delete();
      return;
    }
    request.sessionId = sid;
    request.sessionData = readJson<SessionData>(row.sess) ?? {};
    const expires = new Date(Date.now() + opts.ttlHours * 3600_000).toISOString();
    await opts.knex('sessions').where({ sid }).update({ expires });
  });
}

export const sessionsPlugin = fp(sessions, { name: 'quotarr-sessions' });

export async function createSession(
  knex: Knex,
  reply: FastifyReply,
  data: SessionData,
  ttlHours: number,
  secure: boolean,
): Promise<string> {
  const sid = randomBytes(32).toString('hex');
  const expires = new Date(Date.now() + ttlHours * 3600_000).toISOString();
  await knex('sessions').insert({ sid, sess: writeJson(data), expires });
  reply.setCookie(SESSION_COOKIE, sid, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure,
    maxAge: Math.floor(ttlHours * 3600),
  });
  return sid;
}

export async function saveSession(
  knex: Knex,
  request: FastifyRequest,
  data: SessionData,
): Promise<void> {
  if (!request.sessionId) return;
  await knex('sessions')
    .where({ sid: request.sessionId })
    .update({ sess: writeJson(data) });
  request.sessionData = data;
}

export async function destroySession(
  knex: Knex,
  request: FastifyRequest,
  reply: FastifyReply,
): Promise<void> {
  if (request.sessionId) {
    await knex('sessions').where({ sid: request.sessionId }).delete();
  }
  request.sessionId = null;
  request.sessionData = null;
  reply.clearCookie(SESSION_COOKIE, { path: '/' });
}
