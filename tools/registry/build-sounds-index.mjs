// Managed by the shared desk kit. The project formatter preserves the index API.
import { runRegistry } from './registry.mjs';
import { main } from './registry-format.mjs';
import { safeText } from '../desk-check/lib/common.mjs';

export * from './registry-format.mjs';

if (import.meta.main) {
  try {
    await runRegistry(main);
  } catch (error) {
    console.error(`REGISTRY REJECTED: ${safeText(error.message)}`);
    process.exitCode = 1;
  }
}
