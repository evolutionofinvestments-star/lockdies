#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { audit, demo, renderMd, renderSvg, renderText } from '../src/lockdies.mjs';

const args = process.argv.slice(2);
if (args.includes('--help') || args.includes('-h')) {
  console.log(`lockdies — Green locally. Dies at npm ci.

Usage: lockdies [path] [--demo] [--json] [--md] [--svg <file>] [--strict]

Audits package.json (root + workspaces) against its lockfile across
npm / pnpm / Yarn / Bun, plus the git-index state of both files:
the staged-manifest / unstaged-lock trap a frozen install cannot
see locally because your disk already has the fix.

  --demo     run against a built-in repo in the exact failure state
  --json     machine-readable result
  --md       PR-comment markdown
  --svg f    write a shareable verdict card
  --strict   exit 1 on warnings too (default: exit 1 on errors)

Zero dependencies. Local only. No network, no account.`);
  process.exit(0);
}
const svgIdx = args.indexOf('--svg');
const svgPath = svgIdx >= 0 ? args[svgIdx + 1] : null;
const positional = args.filter((a, i) => !a.startsWith('--') && !(svgIdx >= 0 && i === svgIdx + 1));
const result = args.includes('--demo') ? demo() : audit(positional[0] || process.cwd());
if (svgPath) writeFileSync(svgPath, renderSvg(result));
if (args.includes('--json')) console.log(JSON.stringify(result, null, 2));
else if (args.includes('--md')) console.log(renderMd(result));
else console.log(renderText(result));
process.exit(result.errors > 0 || (args.includes('--strict') && result.warnings > 0) ? 1 : 0);
