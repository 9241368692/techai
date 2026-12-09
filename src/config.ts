// All settings come from the environment. Defaults are the safest values (INR 0, paused, staging).
export const config = {
  databaseUrl: process.env.PUBOS_DATABASE_URL ?? 'postgres://pubos@127.0.0.1:54329/postgres',
  siteDatabaseUrl: process.env.PUBOS_SITE_DATABASE_URL ?? 'postgres://pubos_site@127.0.0.1:54329/postgres',
  appEnv: process.env.APP_ENV ?? 'staging',
  sitePort: Number(process.env.PUBOS_SITE_PORT ?? 8081),
  dashboardPort: Number(process.env.PUBOS_DASHBOARD_PORT ?? 8082),
  siteOrigin: process.env.PUBOS_SITE_ORIGIN ?? 'http://127.0.0.1:8081',
  masterKeyFile: process.env.PUBOS_MASTER_KEY_FILE ?? '/tmp/pubos-master.key',
  incrementalCapInr: 0 as const,                // V2 policy: hard-coded, also enforced by CHECK(cap_inr = 0)
  sessionHours: 8,
  maxLoginAttempts: 5,
  lockMinutes: 15,
  backupDir: process.env.PUBOS_BACKUP_DIR ?? '/tmp/pubos-backups',
};
export const IST = 'Asia/Kolkata'; // reports in IST, storage in UTC
export const mediaDir = process.env.PUBOS_MEDIA_DIR ?? new URL('../media', import.meta.url).pathname;
