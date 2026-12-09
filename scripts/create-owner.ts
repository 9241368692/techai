// Creates the single production owner login. Run ON THE SERVER only:
//   sudo -u pubos env $(cat /etc/pubos.env | xargs) node scripts/create-owner.ts you@example.com
// Prints a generated password and a 6-digit-code (TOTP) setup key to THIS terminal only. Nothing is sent anywhere.
import { randomBytes } from 'node:crypto';
import { pool, one } from '../src/db.ts';
import { createOwner } from '../src/core/auth.ts';

const email = (process.argv[2] ?? '').trim().toLowerCase();
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { console.error('usage: node scripts/create-owner.ts you@example.com'); process.exit(2); }
const existing = await one(pool, `SELECT count(*)::int AS n FROM users WHERE role='owner'`);
if (existing.n > 0) { console.error('An owner already exists. Nothing changed.'); await pool.end(); process.exit(1); }

const password = randomBytes(18).toString('base64url');
const o = await createOwner(email, password);
console.log(`
==================== OWNER LOGIN (save these now, offline) ====================
Email     : ${email}
Password  : ${password}
2FA key   : ${o.totpSecret}
  -> Google Authenticator app -> "+" -> "Enter a setup key" -> paste the 2FA key (Time based)
================================================================================
These are shown once. Do not paste them into any chat.`);
await pool.end();
