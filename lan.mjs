// Who may use the dashboard. By default only this Mac's browser (loopback address and a loopback Host, so DNS
// rebinding is refused). With --lan the server also listens on your network, and a phone or tablet gets in with a
// token: opening /?token=… once sets a cookie, which every later request must carry. A rebinding page has no such
// cookie for its own host name, and the dashboard's POSTs still need the x-factory header.
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const COOKIE = 'factory_token';
export const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** The LAN token, kept in <home>/lan-token (chmod 600) so a link saved on a phone keeps working across restarts. */
export function lanToken(home) {
  const file = path.join(home, 'lan-token');
  let token = '';
  try {
    token = fs.readFileSync(file, 'utf8').trim();
  } catch {}
  if (/^[0-9a-f]{64}$/.test(token)) {
    fs.chmodSync(file, 0o600);
    return token;
  }
  // A fresh file, so the token is never in a file someone else can read (writeFileSync keeps an old file's mode).
  token = crypto.randomBytes(32).toString('hex');
  fs.rmSync(file, { force: true });
  fs.writeFileSync(file, `${token}\n`, { mode: 0o600, flag: 'wx' });
  return token;
}

/** This Mac's IPv4 addresses on its networks (Wi-Fi, Ethernet); self-assigned 169.254.x.x ones aren't reachable. */
export function lanAddresses() {
  return Object.values(os.networkInterfaces())
    .flat()
    .filter((a) => a && a.family === 'IPv4' && !a.internal && !a.address.startsWith('169.254.'))
    .map((a) => a.address);
}

/**
 * A check for each request: null lets it through, otherwise the response to send instead.
 * token null = loopback only (no --lan).
 */
export function createGate({ port, token }) {
  const localHosts = [`127.0.0.1:${port}`, `localhost:${port}`];
  const digest = (s) => crypto.createHash('sha256').update(String(s)).digest();
  const tokenDigest = token && digest(token);
  const matches = (s) => s != null && crypto.timingSafeEqual(digest(s), tokenDigest);
  const forbidden = (body = '') => ({ status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' }, body });

  return (req, url) => {
    if (LOOPBACK.has(req.socket.remoteAddress) && localHosts.includes(req.headers.host)) return null;
    if (!token) return forbidden();
    if (matches(cookie(req.headers.cookie, COOKIE))) return null;
    if (req.method === 'GET' && matches(url.searchParams.get('token'))) {
      url.searchParams.delete('token');
      return {
        status: 303,
        headers: {
          location: url.pathname.replace(/^\/+/, '/') + url.search, // never //host: that would leave this server
          'set-cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000`,
          'cache-control': 'no-store',
        },
        body: '',
      };
    }
    return forbidden('Open the factory link that /factory start --lan gives you on this device first.\n');
  };
}

function cookie(header, name) {
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return null;
}
