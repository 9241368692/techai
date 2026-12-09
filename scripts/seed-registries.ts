// Registers the 51 seed industries and the 10 growth engines (idempotent; engines start DISABLED until the owner enables them).
import { pool } from '../src/db.ts';
import { seedIndustries } from '../src/network/industries.ts';
import { seedEngines } from '../src/engines/index.ts';
console.log("industries:", JSON.stringify(await seedIndustries()), "engines:", await seedEngines());
await pool.end();
