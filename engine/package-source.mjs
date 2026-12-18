// U1 Plate Slicer source packaging, AGPL-3.0-only.
// Work in the engine tree. Do not traverse or package the parent checkout.
import { execFileSync } from 'node:child_process';
execFileSync('python3', ['-I', 'BUILD-SOURCES.py', ...process.argv.slice(2)], {
  cwd: import.meta.dirname,
  stdio: 'inherit',
});
