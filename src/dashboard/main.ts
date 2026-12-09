import { createDashboardServer } from './app.ts';
import { config } from '../config.ts';
const host = process.env.PUBOS_DASHBOARD_HOST ?? '127.0.0.1';      // private by default: bind to localhost, publish only behind HTTPS + auth
createDashboardServer().listen(config.dashboardPort, host, () => console.log(`dashboard on ${host}:${config.dashboardPort}`));
