// Copyright 2026 Asif Ali Rana
// SPDX-License-Identifier: Apache-2.0

/**
 * npm run mock: a fake Deputy install with invented data on http://127.0.0.1:4010.
 * Point the server at it with DEPUTY_BASE_URL=http://127.0.0.1:4010 and the token printed below.
 */

import { NOW, TIME_ZONE, TOKEN } from '../test/fixtures/world.js';
import { startMockServer } from '../test/mock/server.js';

const port = Number(process.env.MOCK_PORT ?? 4010);
const { url } = await startMockServer(port);
console.log(`Mock Deputy on ${url}`);
console.log(`  DEPUTY_BASE_URL=${url}`);
console.log(`  DEPUTY_ACCESS_TOKEN=${TOKEN}   (a fixed test value, not a secret)`);
console.log(`  DEPUTY_TIMEZONE=${TIME_ZONE}`);
console.log(`Fixture week: Mon 14 - Sun 20 Dec 2026. The fixtures assume "now" is ${NOW.toISOString()};`);
console.log('the real clock is used here, so ask about explicit dates (e.g. 2026-12-14 to 2026-12-20).');
