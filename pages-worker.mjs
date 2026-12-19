import { Workflow, Problem, CASES } from './service.mjs';
import { D1Store } from './d1-store.mjs';

async function readJson(request) {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw new Problem('JSON required.', 415);
  if (Number(request.headers.get('content-length')) > 8192) throw new Problem('Request too large.', 413);
  const reader = request.body?.getReader();
  let bytes = 0;
  const chunks = [];
  if (reader) {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 8192) { await reader.cancel(); throw new Problem('Request too large.', 413); }
      chunks.push(value);
    }
  }
  const buffer = new Uint8Array(bytes);
  let offset = 0;
  for (const chunk of chunks) { buffer.set(chunk, offset); offset += chunk.length; }
  let input;
  try { input = JSON.parse(new TextDecoder().decode(buffer)); } catch { throw new Problem('Invalid JSON.', 400); }
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Problem('Invalid request.', 400);
  return input;
}

const VT_PROJECT = 'yar-relay';
const VT_COOKIE = 'yar_vt_id';
const VT_BOT_RE = /bot|crawl|spider|slurp|curl|wget|python|headless|lighthouse|facebookexternalhit|linkedinbot|slackbot|whatsapp|telegrambot|discordbot|preview|scanner|monitor|uptime|ahrefs|semrush|bingpreview|gptbot|claudebot|bytespider|axios|fetch|node-fetch|go-http-client/i;

function getVtCookie(req) {
  const m = new RegExp(`(?:^|;\\s*)${VT_COOKIE}=([a-f0-9-]{36})(?:;|$)`).exec(req.headers.get('cookie') || '');
  return m ? m[1] : null;
}

function cleanVtTag(raw) {
  if (!raw) return null;
  const s = decodeURIComponent(raw).replace(/[^a-zA-Z0-9._-]/g, '').slice(0, 64);
  return s || null;
}

function runBg(ctx, promise) {
  const p = promise.catch(() => {});
  if (ctx && typeof ctx.waitUntil === 'function') ctx.waitUntil(p);
}

async function logVtVisit(env, req, id, tag, path) {
  if (!env.VISITS_DB) return;
  const ua = (req.headers.get('user-agent') || '').slice(0, 300);
  const ref = (req.headers.get('referer') || '').slice(0, 400);
  const cf = req.cf || {};
  const likelyHuman = !ua || VT_BOT_RE.test(ua) ? 0 : 1;
  const device = /mobile|android|iphone|ipad/i.test(ua) ? 'mobile' : 'desktop';
  const ts = new Date().toISOString();
  await env.VISITS_DB.prepare(
    `INSERT OR IGNORE INTO visits
     (id, project, ts, tag, path, referrer, country, city, asn, as_org, device, likely_human, user_agent, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id, VT_PROJECT, ts, tag, path, ref,
    cf.country || null, cf.city || null,
    cf.asn ? String(cf.asn) : null, cf.asOrganization || null,
    device, likelyHuman, ua, ts
  ).run();
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const secureFlag = url.protocol === 'https:' ? '; Secure' : '';

    if (request.method === 'POST' && path === '/_vt') {
      const id = getVtCookie(request);
      if (!id || !env.VISITS_DB) return new Response(null, { status: 204 });
      try {
        const text = await request.text();
        if (text.length <= 4096) {
          const body = JSON.parse(text);
          const activeMs = Math.max(0, Math.min(3600000, Number(body.activeMs) || 0));
          const clicks = Math.max(0, Math.min(10000, Number(body.clicks) || 0));
          const sections = Array.isArray(body.sections) ? body.sections.slice(0, 25) : [];
          const ts = new Date().toISOString();
          runBg(ctx, env.VISITS_DB.prepare(
            `UPDATE visits
             SET active_ms = MAX(active_ms, ?),
                 clicks = MAX(clicks, ?),
                 sections_json = ?,
                 likely_human = CASE WHEN ? >= 1000 OR ? > 0 THEN 1 ELSE likely_human END,
                 updated_at = ?
             WHERE id = ?`
          ).bind(activeMs, clicks, JSON.stringify(sections), activeMs, clicks, ts, id).run());
        }
      } catch {}
      return new Response(null, { status: 204 });
    }

    if (request.method === 'GET' && path.startsWith('/r/')) {
      const tag = cleanVtTag(path.slice(3).split('/')[0]);
      const id = crypto.randomUUID();
      runBg(ctx, logVtVisit(env, request, id, tag, path));
      return new Response(null, {
        status: 302,
        headers: {
          Location: '/',
          'Cache-Control': 'no-store',
          'Set-Cookie': `${VT_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secureFlag}`,
        },
      });
    }

    if (request.method === 'GET' && path === '/llms.txt') {
      runBg(ctx, logVtVisit(env, request, crypto.randomUUID(), 'llms', path));
      return env.ASSETS.fetch(request);
    }

    if (request.method === 'GET' && (path === '/' || path === '/index.html')) {
      const existing = getVtCookie(request);
      const resp = await env.ASSETS.fetch(request);
      if (!existing && env.VISITS_DB) {
        const id = crypto.randomUUID();
        const tag = cleanVtTag(url.searchParams.get('ref') || url.searchParams.get('r'));
        runBg(ctx, logVtVisit(env, request, id, tag, path));
        const newHeaders = new Headers(resp.headers);
        newHeaders.append('Set-Cookie', `${VT_COOKIE}=${id}; Path=/; HttpOnly; SameSite=Lax; Max-Age=1800${secureFlag}`);
        return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: newHeaders });
      }
      return resp;
    }

    if (!path.startsWith('/api/')) return env.ASSETS.fetch(request);
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    const json = (status, body) => new Response(JSON.stringify(body), { status, headers });
    try {
      if (request.headers.get('origin') && request.headers.get('origin') !== url.origin) throw new Problem('Origin not allowed.', 403);
      if (!['GET','POST'].includes(request.method)) throw new Problem('Method not allowed.', 405);
      if (request.method === 'GET' && url.pathname !== '/api/state') throw new Problem('Unknown endpoint.', 404);
      if (request.method === 'POST' && !['/api/command','/api/deliver','/api/reset-all'].includes(url.pathname)) throw new Problem('Unknown endpoint.', 404);
      const input = request.method === 'POST' ? await readJson(request) : null;
      const secure = url.protocol === 'https:';
      const cookieName = secure ? '__Host-relay_session' : 'relay_pages_session';
      let session = new RegExp(`(?:^|;\\s*)${cookieName}=([a-f0-9-]{36})(?:;|$)`).exec(request.headers.get('cookie') || '')?.[1];
      if (!session) {
        session = crypto.randomUUID();
        headers.set('Set-Cookie', `${cookieName}=${session}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000${secure ? '; Secure' : ''}`);
      }
      if (!env.DB) throw new Problem('Demo storage is not connected. Please try again later.', 503);
      const store = new D1Store(env.DB.withSession('first-primary'));
      const workflow = new Workflow(store);
      const result = await store.withLease(session, async () => {
        if (request.method === 'GET') return workflow.snapshot(session);
        if (url.pathname === '/api/reset-all') {
          for (const id of Object.keys(CASES)) {
            const run = await store.getRun(session, id);
            if (!run || input.runIds?.[id] !== run.id) throw new Problem('An example was reset in another tab. Check the saved state before resetting both.');
          }
          await store.resetAll(session);
          return workflow.snapshot(session);
        }
        if (url.pathname === '/api/deliver') return workflow.deliver(session, input.messageId, input.runId);
        return workflow.command(session, input.caseId, input.action, input.runId);
      });
      return json(200, result);
    } catch (error) {
      if (!(error instanceof Problem)) console.error('Relay API failed:', error.message);
      return json(error.status || 500, { error: error instanceof Problem ? error.message : 'Could not save the action. Check the saved state before retrying.' });
    }
  },
};
