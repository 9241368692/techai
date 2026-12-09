import { createSiteServer } from './app.ts';
import { config } from '../config.ts';
const s = createSiteServer().listen(config.sitePort, '0.0.0.0', () => console.log(`public site on :${config.sitePort} (${config.appEnv})`));
process.on('SIGTERM', () => s.close());
