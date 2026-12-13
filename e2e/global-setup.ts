import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const DEMO_PDF = join(here, 'fixtures', 'papyrus-demo.pdf');
export const SUBSTITUTION_PDF = join(here, 'fixtures', 'papyrus-substitution.pdf');

/** Runs a generator script unless its fixture is already on disk. */
function generate(script: string, out: string) {
  if (existsSync(out)) return;

  mkdirSync(dirname(out), { recursive: true });
  execFileSync(process.execPath, [join(here, '..', 'scripts', script), out], {
    stdio: 'inherit',
  });
}

/**
 * Builds the PDFs the viewer fixtures serve.
 *
 * Generated rather than committed: they are binaries, and regenerating them from
 * the `scripts/make-*-pdf.mjs` generators keeps each fixture and its script from
 * drifting apart. The Rust integration test uses the same pattern.
 *
 * Two fixtures, because they exercise different code in PDF.js: the demo PDF's
 * Helvetica is a base-14 font, while the substitution PDF's font is not
 * embedded at all, so PDF.js has to substitute one and correct the text layer
 * for whatever it substituted.
 */
export default function globalSetup() {
  generate('make-demo-pdf.mjs', DEMO_PDF);
  generate('make-substitution-pdf.mjs', SUBSTITUTION_PDF);
}
