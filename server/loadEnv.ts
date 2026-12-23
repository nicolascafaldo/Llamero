import dotenv from 'dotenv';
import fs from 'node:fs';
import { resolveAppPath } from './appRoot.ts';

// Always load .env from the Llamero install root (e.g. ~/llamero/.env) so
// launching Llamero from $HOME or another working directory still loads the right env.
const appEnvPath = resolveAppPath('.env');
if (fs.existsSync(appEnvPath)) {
  dotenv.config({ path: appEnvPath });
} else {
  dotenv.config();
}
