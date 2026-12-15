#!/usr/bin/env node
// check-registry-sources: static parity check between the two hand-maintained
// robot lists (plain node, no deps).
// src/robots/registry.ts exports ROBOTS (order is append-only because replay
// codes store registry indices) and src/robots/sources.ts exports
// ROBOT_SOURCES (raw sources for the in-game export button). Nothing kept
// them in sync: adding a robot to one and forgetting the other silently
// broke export/replay for that robot.
//
// sources.ts cannot be imported under plain node/esbuild because of the
// Vite '?raw' imports, so this guard parses both files statically (like
// tools/art-qa.mjs). It does NOT scan src/robots/: btbot.ts (id bt-n1)
// lives there but is deliberately not in the registry, so directory
// scanning would false-positive. Everything is derived from registry.ts +
// sources.ts only.
// Checks:
//   1. registry ids (in order, via meta aliases -> module files -> meta.id)
//      are unique
//   2. sources keys are unique
//   3. set equality (every registry id has a sources key and vice versa)
//   4. per-id file agreement: registry module file == sources file and
//      that file's meta id equals the key/id (catches swapped/mis-wired
//      sources, not just missing ones)
//   5. both lists non-empty and counts equal
// Failures print as file:line. Exit non-zero on any failure.
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REGISTRY_TS = join(ROOT, 'src/robots/registry.ts');
const SOURCES_TS = join(ROOT, 'src/robots/sources.ts');

const failures = [];
const fail = (file, line, msg) => failures.push(`${relative(ROOT, file)}:${line}: ${msg}`);

// --- helpers ---------------------------------------------------------------
function lineAt(text, offset) {
    return text.slice(0, offset).split('\n').length;
}

// Read `export const meta ... id: '<id>'` from a robot module file. Returns
// { id, line } or null when the export or the id cannot be found.
function readMetaId(file) {
    const text = readFileSync(file, 'utf8');
    const metaIdx = text.indexOf('export const meta');
    if (metaIdx < 0) return null;
    const slice = text.slice(metaIdx);
    const m = slice.match(/\bid\s*:\s*['"]([^'"]+)['"]/);
    if (!m) return null;
    return { id: m[1], line: lineAt(text, metaIdx + m.index) };
}

// Canonicalize a module specifier relative to `fromFile` to an absolute
// .ts path (registry imports omit the extension; sources imports spell it).
function resolveModuleFile(fromFile, spec) {
    const clean = spec.split('?')[0];
    let p = resolve(dirname(fromFile), clean);
    if (!/\.[a-z0-9]+$/i.test(p)) p += '.ts';
    return p;
}

// --- registry.ts -----------------------------------------------------------
// Map each meta alias (e.g. hunterHc1Meta) to its module specifier, then
// parse the ROBOTS array entries in order.
const registryText = readFileSync(REGISTRY_TS, 'utf8');
const registryLines = registryText.split('\n');

const aliasToSpec = new Map(); // meta alias -> module specifier
registryLines.forEach((lineText, i) => {
    const im = lineText.match(/import\s+(?:type\s+)?\{([^}]+)\}\s*from\s*['"]([^'"]+)['"]/);
    if (!im) return;
    const spec = im[2];
    for (const rawPart of im[1].split(',')) {
        const part = rawPart.trim().replace(/^type\s+/, '');
        if (!part) continue;
        let imported = part;
        let alias = part;
        const asMatch = part.match(/^(\S+)\s+as\s+(\S+)$/);
        if (asMatch) {
            imported = asMatch[1];
            alias = asMatch[2];
        }
        if (imported === 'meta') aliasToSpec.set(alias, spec);
    }
});
if (aliasToSpec.size === 0) fail(REGISTRY_TS, 1, 'could not parse any `meta as ...` imports in registry.ts');

// Anchor to the ROBOTS array block rather than matching the whole file.
const robotsBlockMatch = registryText.match(/export const ROBOTS[^=]*=\s*\[([\s\S]*?)\]\s*;/);
if (!robotsBlockMatch) fail(REGISTRY_TS, 1, 'could not find the `export const ROBOTS` array block');

const registryEntries = []; // { alias, line }
if (robotsBlockMatch) {
    const blockStart = robotsBlockMatch.index + robotsBlockMatch[0].indexOf('[') + 1;
    const block = robotsBlockMatch[1];
    for (const m of block.matchAll(/\bmeta\s*:\s*([A-Za-z_$][\w$]*)/g)) {
        registryEntries.push({ alias: m[1], line: lineAt(registryText, blockStart + m.index) });
    }
}
if (registryEntries.length === 0) fail(REGISTRY_TS, 1, 'could not parse any entries (meta aliases) in the ROBOTS array');

// Resolve each entry to its robot id via the module file's meta.id.
const registryMap = new Map(); // id -> { file, line, alias }
registryEntries.forEach((entry) => {
    const spec = aliasToSpec.get(entry.alias);
    if (!spec) {
        fail(REGISTRY_TS, entry.line, `ROBOTS entry references unknown meta alias '${entry.alias}' (no matching import)`);
        return;
    }
    const file = resolveModuleFile(REGISTRY_TS, spec);
    if (!existsSync(file)) {
        fail(REGISTRY_TS, entry.line, `meta alias '${entry.alias}' resolves to missing file ${relative(ROOT, file)}`);
        return;
    }
    const meta = readMetaId(file);
    if (!meta) {
        fail(file, 1, `could not parse meta id (expected 'export const meta ... id: ...') for '${entry.alias}'`);
        return;
    }
    if (registryMap.has(meta.id)) {
        const prev = registryMap.get(meta.id);
        fail(
            REGISTRY_TS,
            entry.line,
            `duplicate registry id '${meta.id}' (also at ${relative(ROOT, REGISTRY_TS)}:${prev.line}, file ${relative(ROOT, prev.file)})`,
        );
        return;
    }
    registryMap.set(meta.id, { file, line: entry.line, alias: entry.alias });
});

// --- sources.ts ------------------------------------------------------------
// Map each '?raw' import variable to its source file, then parse the
// ROBOT_SOURCES object entries (key -> variable).
const sourcesText = readFileSync(SOURCES_TS, 'utf8');
const sourcesLines = sourcesText.split('\n');

const varToFile = new Map(); // var name -> absolute .ts path
sourcesLines.forEach((lineText, i) => {
    const m = lineText.match(/import\s+([A-Za-z_$][\w$]*)\s+from\s*['"]([^'"]+)['"]/);
    if (!m) return;
    const spec = m[2];
    if (!spec.includes('?raw')) return;
    const file = resolveModuleFile(SOURCES_TS, spec);
    varToFile.set(m[1], file);
    if (!existsSync(file)) {
        fail(SOURCES_TS, i + 1, `'?raw' import '${m[1]}' resolves to missing file ${relative(ROOT, file)}`);
    }
});
if (varToFile.size === 0) fail(SOURCES_TS, 1, "could not parse any '?raw' imports in sources.ts");

// Anchor to the ROBOT_SOURCES object block.
const sourcesBlockMatch = sourcesText.match(/export const ROBOT_SOURCES[^=]*=\s*\{([\s\S]*?)\}\s*;/);
if (!sourcesBlockMatch) fail(SOURCES_TS, 1, 'could not find the `export const ROBOT_SOURCES` object block');

const sourcesMap = new Map(); // key -> { file, line, varName }
if (sourcesBlockMatch) {
    const blockStart = sourcesBlockMatch.index + sourcesBlockMatch[0].indexOf('{') + 1;
    const block = sourcesBlockMatch[1];
    // Quoted ('hunter-hc1') or unquoted (hunter) keys; single/double quotes;
    // trailing commas tolerated (each entry ends with an optional comma).
    const entryRe = /(?:(['"])([^'"]+)\1|([A-Za-z_$][\w$]*))\s*:\s*([A-Za-z_$][\w$]*)\s*,?/g;
    for (const m of block.matchAll(entryRe)) {
        const key = m[2] ?? m[3];
        const varName = m[4];
        const line = lineAt(sourcesText, blockStart + m.index);
        if (sourcesMap.has(key)) {
            fail(SOURCES_TS, line, `duplicate ROBOT_SOURCES key '${key}' (first defined earlier)`);
            continue;
        }
        const file = varToFile.get(varName);
        if (!file) {
            fail(SOURCES_TS, line, `ROBOT_SOURCES key '${key}' references unknown import variable '${varName}'`);
            continue;
        }
        sourcesMap.set(key, { file, line, varName });
    }
}
if (sourcesMap.size === 0 && sourcesBlockMatch) fail(SOURCES_TS, 1, 'could not parse any entries in the ROBOT_SOURCES object');

// --- assertions -------------------------------------------------------------
// Per-id file/meta agreement for ids present in both lists.
for (const [id, reg] of registryMap) {
    const src = sourcesMap.get(id);
    if (!src) continue; // set-equality below names the missing key
    if (resolve(reg.file) !== resolve(src.file)) {
        fail(
            SOURCES_TS,
            src.line,
            `id '${id}': file mismatch — registry uses ${relative(ROOT, reg.file)} but sources '${id}' points at ${relative(ROOT, src.file)} via '${src.varName}'`,
        );
    }
    const meta = readMetaId(src.file);
    if (!meta) {
        fail(src.file, 1, `could not parse meta id for sources key '${id}'`);
    } else if (meta.id !== id) {
        fail(
            src.file,
            meta.line,
            `id '${id}': meta id is '${meta.id}' (sources file does not define '${id}')`,
        );
    }
}

// Set equality: every registry id has a sources key and vice versa.
for (const [id, reg] of registryMap) {
    if (!sourcesMap.has(id)) {
        fail(REGISTRY_TS, reg.line, `id '${id}': in ROBOTS but missing from ROBOT_SOURCES (no export entry for '${id}')`);
    }
}
for (const [key, src] of sourcesMap) {
    if (!registryMap.has(key)) {
        fail(SOURCES_TS, src.line, `id '${key}': in ROBOT_SOURCES but missing from ROBOTS (no registry entry for '${key}')`);
    }
}

// Count sanity (implied by set equality, but printed and enforced).
if (registryMap.size === 0) fail(REGISTRY_TS, 1, 'registry list is empty (expected a non-empty ROBOTS list)');
if (sourcesMap.size === 0) fail(SOURCES_TS, 1, 'sources list is empty (expected a non-empty ROBOT_SOURCES list)');
if (registryMap.size !== sourcesMap.size && registryMap.size > 0 && sourcesMap.size > 0) {
    fail(
        REGISTRY_TS,
        1,
        `count mismatch: ROBOTS has ${registryMap.size} entries but ROBOT_SOURCES has ${sourcesMap.size} entries`,
    );
}

// --- report -----------------------------------------------------------------
if (failures.length > 0) {
    for (const f of failures) console.error(f);
    console.error(
        `check-registry-sources: FAIL ${failures.length} issue(s) (registry: ${registryMap.size}, sources: ${sourcesMap.size})`,
    );
    process.exit(1);
}
console.log(
    `check-registry-sources: clean — ${registryMap.size} registry entries, ${sourcesMap.size} sources entries, all in sync`,
);
