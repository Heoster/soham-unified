/**
 * Test entry point: `npm test` builds and runs this file.
 *
 * The order is the order a failure should be read in — text primitives first,
 * because everything else is built on them.
 */

import { runAll } from './harness';
import './text.test';
import './evidence.test';
import './phases.test';
import './flow.test';
import './backend.test';

void runAll();
