// Offline master-key custody. The key never passes through chat, logs or the database.
//   node scripts/key-escrow.ts fingerprint            → prints SHA-256 fingerprint of the active key
//   node scripts/key-escrow.ts export /media/usb/pubos-master.key   → copies the key (mode 0400) to offline media and verifies it
//   node scripts/key-escrow.ts verify /media/usb/pubos-master.key   → confirms an offline copy matches the active key
import { readFileSync, copyFileSync, chmodSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { config } from '../src/config.ts';
const fp = (f: string) => createHash('sha256').update(readFileSync(f)).digest('hex');
const [cmd, path] = process.argv.slice(2);
if (!existsSync(config.masterKeyFile)) { console.error('no master key at', config.masterKeyFile); process.exit(2); }
if (cmd === 'fingerprint') console.log(fp(config.masterKeyFile));
else if (cmd === 'export' && path) { if (existsSync(path)) { console.error('refusing to overwrite', path); process.exit(2); } copyFileSync(config.masterKeyFile, path); chmodSync(path, 0o400); console.log(fp(path) === fp(config.masterKeyFile) ? `exported and verified; fingerprint ${fp(path)}. Store the medium offline, away from the server.` : 'MISMATCH'); }
else if (cmd === 'verify' && path) console.log(fp(path) === fp(config.masterKeyFile) ? 'MATCH' : 'MISMATCH');
else { console.error('usage: fingerprint | export <path> | verify <path>'); process.exit(1); }
