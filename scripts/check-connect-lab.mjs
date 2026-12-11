import { loadEnv } from 'vite';
import { connectLabConfigurationError } from '../src/lib/connectLabGuard.js';

const env = { ...loadEnv('production', process.cwd(), ''), ...process.env };
const error = connectLabConfigurationError(env, { build: true });
if (error) {
  process.stderr.write(`${error}\n`);
  process.exit(1);
}
