#!/usr/bin/env node
// check: local mirror of the CI gates in .github/workflows/ci.yml, run
// fail-fast in EXACT ci.yml order. Stop at the first failing step and
// exit with that step's exit code (or 1), so `npm run check` is the same
// verdict CI would give on the current tree.
//
// Excluded by design:
//   - `npm ci` — install is a prerequisite; run it first (`npm ci`).
//   - `npm audit --audit-level=high` — stays CI-only: it depends on the
//     network/registry and is not part of `npm run check`.
//
// Baseline-diff semantics (same as ci.yml): green means the known
// failures are unchanged, not zero failures. The raw `npm run test:sim`
// and raw `npm run verify:manifests` exit 1 on clean main because main
// carries baselined failures (4 soak FAIL lines in
// .github/nightly-expected-soak.txt; 11 MISMATCH lines in
// .github/nightly-expected-manifests.txt). The diff against those
// baselines is the verdict, never the raw exit code.
//
// Steps (ci.yml order): typecheck, typecheck (tools), build, test:bt,
// test:import, test:workshop, test:sim:fast, full-soak baseline-diff
// (esbuild tools/soak.ts to /tmp/robotarena-soak.mjs, then
// tools/soak-fast.mjs in arg form), art:qa, check:registry,
// verify-manifests baseline-diff (reimplemented in JS below: the raw
// exit code is ignored, the sorted `  MISMATCH ` line set plus the
// featured-codes pin is the verdict).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const NPM = process.platform === 'win32' ? 'npm.cmd' : 'npm';
const NPX = process.platform === 'win32' ? 'npx.cmd' : 'npx';
const EXPECTED_MANIFESTS = join(ROOT, '.github/nightly-expected-manifests.txt');
const EXPECTED_MANIFESTS_DISPLAY = '.github/nightly-expected-manifests.txt';

const byteOrder = (a, b) => Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));

// Run one gate with live (inherited) stdio and return its exit code.
// Returns 1 when the spawn itself fails or the child dies by signal.
function runInherited(cmd, args) {
    const run = spawnSync(cmd, args, { cwd: ROOT, stdio: 'inherit' });
    if (run.error) {
        console.error(`check: failed to spawn ${cmd} ${args.join(' ')}: ${run.error.message}`);
        return 1;
    }
    if (run.status === null) {
        console.error(`check: ${cmd} ${args.join(' ')} terminated by signal ${run.signal}`);
        return 1;
    }
    return run.status;
}

// verify-manifests baseline-diff (mirrors the ci.yml step "Verify
// manifests (baseline-diff)"). Pure in-memory: no ci-manifests*.txt
// litter in the repo root, no shell grep/sort/diff. Returns 0 when the
// MISMATCH set and the featured-codes pin match the baseline, else 1.
function runVerifyManifests() {
    const run = spawnSync(NPM, ['run', 'verify:manifests'], {
        cwd: ROOT,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
    });
    if (run.error) {
        console.error(`check: failed to spawn npm run verify:manifests: ${run.error.message}`);
        return 1;
    }
    const output = `${run.stdout ?? ''}${run.stderr ?? ''}`;
    process.stdout.write(output);
    if (output.length > 0 && !output.endsWith('\n')) process.stdout.write('\n');
    // The raw exit code is ignored: verify:manifests exits 1 on clean
    // main due to the 11 baselined mismatches. The diff plus the
    // featured-codes pin below are the verdict. If the command crashes
    // without producing the showcase line, the pin check fails.

    const mismatchLines = (text) =>
        text
            .split('\n')
            .map((line) => (line.endsWith('\r') ? line.slice(0, -1) : line))
            .filter((line) => line.startsWith('  MISMATCH '));

    let expectedText;
    try {
        expectedText = readFileSync(EXPECTED_MANIFESTS, 'utf8');
    } catch (err) {
        console.error(`check: cannot read baseline ${EXPECTED_MANIFESTS_DISPLAY}: ${err.message}`);
        return 1;
    }

    const actual = mismatchLines(output).sort(byteOrder);
    const expected = mismatchLines(expectedText).sort(byteOrder);

    if (actual.length === expected.length && actual.every((line, i) => line === expected[i])) {
        console.log(`baseline unchanged: verify:manifests mismatches match ${EXPECTED_MANIFESTS_DISPLAY}`);
    } else {
        console.log(`baseline changed: verify:manifests mismatches differ from ${EXPECTED_MANIFESTS_DISPLAY}`);
        // Multiset diff (multiplicity matters: identical lines are not
        // de-duplicated), expected-only `-`, actual-only `+`.
        const remaining = new Map();
        for (const line of expected) remaining.set(line, (remaining.get(line) ?? 0) + 1);
        const actualOnly = [];
        for (const line of actual) {
            const n = remaining.get(line) ?? 0;
            if (n > 0) remaining.set(line, n - 1);
            else actualOnly.push(line);
        }
        const expectedOnly = [];
        for (const line of expected) {
            const n = remaining.get(line) ?? 0;
            if (n > 0) {
                expectedOnly.push(line);
                remaining.set(line, n - 1);
            }
        }
        if (expectedOnly.length > 0 || actualOnly.length > 0) {
            console.log(`--- expected (${EXPECTED_MANIFESTS_DISPLAY})`);
            for (const line of expectedOnly) console.log(`-${line}`);
            console.log(`+++ actual (verify:manifests run)`);
            for (const line of actualOnly) console.log(`+${line}`);
        }
        console.log("In the diff above, '-' lines are expected-only (disappeared or changed) and '+' lines are actual-only (new or changed).");
        console.log(`If this change is intentional, update ${EXPECTED_MANIFESTS_DISPLAY} in the same PR and explain it there.`);
        return 1;
    }

    const pinMatch = expectedText.match(/^#\s*EXPECTED FEATURED CODES:\s*(\d+)\s*$/m);
    if (!pinMatch) {
        console.error(`FEATURED CODES check failed: missing '# EXPECTED FEATURED CODES:' pin in ${EXPECTED_MANIFESTS_DISPLAY}`);
        return 1;
    }
    const pinnedCodes = pinMatch[1];
    const showcaseMatch = output.match(/showcase schema ok, (\d+) featured codes checked/);
    if (!showcaseMatch) {
        console.error(`FEATURED CODES check failed: missing showcase line in verify:manifests output (expected ${pinnedCodes} featured codes, actual: <none>)`);
        return 1;
    }
    const actualCodes = showcaseMatch[1];
    if (actualCodes !== pinnedCodes) {
        console.error(`FEATURED CODES check failed: expected ${pinnedCodes}, actual ${actualCodes}`);
        return 1;
    }
    console.log(`FEATURED CODES check passed: ${actualCodes} featured codes (pinned ${pinnedCodes})`);

    // Coverage guard: a vanished/broken board must go red even when the
    // MISMATCH set matches. verify-manifest.ts prints
    // "board schema ok, N/M showcase codes re-sim"; presence is required,
    // counts are intentionally not pinned.
    const boardMatch = output.match(/board schema ok, \d+\/\d+ showcase codes re-sim/);
    if (!boardMatch) {
        console.error(`BOARD check failed: missing board schema-ok line in verify:manifests output (expected 'board schema ok, N/M showcase codes re-sim', actual: <none>)`);
        return 1;
    }
    console.log(`BOARD check passed: board schema-ok line present (${boardMatch[0]})`);
    return 0;
}

const steps = [
    { label: 'npx tsc --noEmit', run: () => runInherited(NPX, ['tsc', '--noEmit']) },
    {
        label: 'npx tsc -p tsconfig.tools.json --noEmit',
        run: () => runInherited(NPX, ['tsc', '-p', 'tsconfig.tools.json', '--noEmit']),
    },
    { label: 'npm run build', run: () => runInherited(NPM, ['run', 'build']) },
    { label: 'npm run test:bt', run: () => runInherited(NPM, ['run', 'test:bt']) },
    { label: 'npm run test:import', run: () => runInherited(NPM, ['run', 'test:import']) },
    { label: 'npm run test:workshop', run: () => runInherited(NPM, ['run', 'test:workshop']) },
    { label: 'npm run test:sim:fast', run: () => runInherited(NPM, ['run', 'test:sim:fast']) },
    {
        label: 'full-soak baseline-diff (test:sim)',
        run: () => {
            // tools/soak-fast.mjs reads the bundle at the fixed path
            // below, so bundle first exactly as ci.yml does.
            const bundle = runInherited(NPX, [
                'esbuild',
                'tools/soak.ts',
                '--bundle',
                '--platform=node',
                '--format=esm',
                '--outfile=/tmp/robotarena-soak.mjs',
                '--log-level=warning',
            ]);
            if (bundle !== 0) return bundle;
            return runInherited(process.execPath, [
                join(ROOT, 'tools/soak-fast.mjs'),
                '--sections=',
                '--expected-file=.github/nightly-expected-soak.txt',
                '--label=test:sim',
            ]);
        },
    },
    { label: 'npm run art:qa', run: () => runInherited(NPM, ['run', 'art:qa']) },
    { label: 'npm run check:registry', run: () => runInherited(NPM, ['run', 'check:registry']) },
    { label: 'verify-manifests baseline-diff', run: runVerifyManifests },
];

const TOTAL = steps.length;
const started = performance.now();
for (let i = 0; i < steps.length; i += 1) {
    console.log(`==> [${i + 1}/${TOTAL}] ${steps[i].label}`);
    const status = steps[i].run();
    if (status !== 0) {
        const elapsed = ((performance.now() - started) / 1000).toFixed(2);
        console.log(`check: FAILED at step ${i + 1}/${TOTAL} (${steps[i].label}) in ${elapsed}s`);
        process.exit(typeof status === 'number' && status !== 0 ? status : 1);
    }
}
const elapsed = ((performance.now() - started) / 1000).toFixed(2);
console.log(`check: all ${TOTAL} steps passed in ${elapsed}s`);
