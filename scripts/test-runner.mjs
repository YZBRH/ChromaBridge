#!/usr/bin/env node
/**
 * Run the test suites and report wall-clock time per suite.
 *
 * Usage:
 *   node scripts/test-runner.mjs functional  # fast run, no coverage
 *   node scripts/test-runner.mjs coverage    # extension + native coverage (enforces thresholds)
 *
 * Runtime is always printed; in GitHub Actions it is also appended to the
 * job summary so regressions in test duration are visible.
 */
import { spawnSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';

const mode = process.argv[2] === 'coverage' ? 'coverage' : 'functional';
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';

const suites =
  mode === 'coverage'
    ? [
        ['extension coverage', ['--filter', 'chromabridge-extension', 'test:coverage']],
        ['native coverage', ['--filter', 'chromabridge-bridge', 'test:coverage']],
      ]
    : [
        ['extension', ['--filter', 'chromabridge-extension', 'test']],
        ['native', ['--filter', 'chromabridge-bridge', 'test']],
      ];

const started = process.hrtime.bigint();
const rows = [];

for (const [label, args] of suites) {
  const suiteStarted = process.hrtime.bigint();
  const result = spawnSync(pnpm, args, { stdio: 'inherit', shell: false });
  const seconds = Number(process.hrtime.bigint() - suiteStarted) / 1e9;
  rows.push({ label, seconds, status: result.status ?? 1 });
  if (result.error) {
    console.error(`[test] ${label} failed to start:`, result.error.message);
  }
  if (result.status !== 0) {
    report(rows);
    process.exit(result.status ?? 1);
  }
}

function report(entries) {
  const total = Number(process.hrtime.bigint() - started) / 1e9;
  const lines = [
    '',
    'Test runtimes:',
    ...entries.map(
      (entry) =>
        `  ${entry.label.padEnd(20)} ${entry.seconds.toFixed(1).padStart(6)}s  ${
          entry.status === 0 ? 'ok' : `exit ${entry.status}`
        }`,
    ),
    `  ${'total'.padEnd(20)} ${total.toFixed(1).padStart(6)}s`,
    '',
  ];
  console.log(lines.join('\n'));

  if (process.env.GITHUB_STEP_SUMMARY) {
    const table = [
      `### Tests (${mode})`,
      '',
      '| Suite | Runtime | Result |',
      '| --- | ---: | --- |',
      ...entries.map(
        (entry) =>
          `| ${entry.label} | ${entry.seconds.toFixed(1)}s | ${
            entry.status === 0 ? 'pass' : `fail (${entry.status})`
          } |`,
      ),
      `| **total** | **${total.toFixed(1)}s** | |`,
      '',
    ].join('\n');
    try {
      appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${table}\n`);
    } catch {
      // Summary is best effort.
    }
  }
}

report(rows);
