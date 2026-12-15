import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { inspectFrame } from './ui-frame.generated.mjs';

const require = createRequire(import.meta.url);
process.env.ELPIS_PLAYWRIGHT_PACKAGE ||= require.resolve('playwright-core');
if (existsSync('/usr/bin/google-chrome')) process.env.ELPIS_CHROMIUM ||= '/usr/bin/google-chrome';
const { fixture } = require('../tests/parity-fixture.cts');
const { page, close, errors } = await fixture({ desktop: false });
try {
  await inspectFrame(page, { required: ['.thread-row .thread-link'] });
  if (errors.length) throw Error(errors.join('\n'));
} finally {
  await close();
}
