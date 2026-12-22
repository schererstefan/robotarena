// Workshop draft persistence tests: versioned envelope, byte cap,
// sanitize-on-read/write, and never-throw storage handling.
//
// Run with `npm run test:workshop`:
//   esbuild tools/test-workshop-store.ts --bundle --platform=node --format=esm \
//       --outfile=/tmp/robotarena-test-workshop.mjs --log-level=warning \
//   && node /tmp/robotarena-test-workshop.mjs
//
// Exits non-zero on any failure. Headless: every storage is injected.

import {
    clearWorkshopDraft,
    loadWorkshopDraft,
    sanitizeWorkshopDraft,
    saveWorkshopDraft,
    saveWorkshopDraftDetailed,
    type WorkshopStorage,
} from '../src/game/workshopStore';

const MAX = 256 * 1024;

let failures = 0;

function check(name: string, condition: boolean, detail = ''): void {
    if (condition) {
        console.log(`  ok   ${name}`);
    } else {
        failures += 1;
        console.log(`  FAIL ${name}${detail ? ` -- ${detail}` : ''}`);
    }
}

class MemoryStorage implements WorkshopStorage {
    private map = new Map<string, string>();
    getItem(key: string): string | null {
        return this.map.get(key) ?? null;
    }
    setItem(key: string, value: string): void {
        this.map.set(key, value);
    }
    removeItem(key: string): void {
        this.map.delete(key);
    }
    /** Raw stored JSON for seeding corrupt/wrong-shape cases. */
    raw(key: string): string | null {
        return this.map.get(key) ?? null;
    }
}

const KEY = 'robotarena.workshop.v1';

function byteLen(s: string): number {
    return new TextEncoder().encode(s).byteLength;
}

function main(): void {
    // ---- round-trip save -> load (including unicode and empty) -------------
    console.log('[round-trip]');
    {
        const store = new MemoryStorage();
        check('empty storage loads null', loadWorkshopDraft(store) === null);

        const simple = saveWorkshopDraft('hello', store);
        check('simple save returns true', simple === true);
        check('simple round-trip loads hello', loadWorkshopDraft(store) === 'hello');

        const unicode = 'héllo 🌍 — ボット \u{1f600}\u{1f601}';
        check('unicode save returns true', saveWorkshopDraft(unicode, store) === true);
        check('unicode round-trip', loadWorkshopDraft(store) === unicode);

        const emptySaved = saveWorkshopDraft('', store);
        check('empty-string save returns true', emptySaved === true);
        check('empty-string loads as empty (not null)', loadWorkshopDraft(store) === '');
        const storedRaw = store.raw(KEY);
        check(
            'empty draft stored as envelope',
            storedRaw !== null && JSON.parse(storedRaw ?? '').source === '',
        );

        // Exact-cap save should succeed (byte cap, not char length).
        const exact = 'a'.repeat(MAX);
        check('exact-cap save returns true', saveWorkshopDraft(exact, store) === true, `bytes=${byteLen(exact)}`);
        check('exact-cap round-trip', loadWorkshopDraft(store) === exact);
        check(
            'sanitize accepts exact-cap envelope',
            sanitizeWorkshopDraft({ v: 1, source: exact }) === exact,
        );
    }

    // ---- corrupt JSON in storage -> null -----------------------------------
    console.log('[corrupt json]');
    {
        const store = new MemoryStorage();
        store.setItem(KEY, 'not json');
        check('corrupt json loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, '{"v":1,');
        check('truncated json loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, '');
        check('empty stored string loads null', loadWorkshopDraft(store) === null);
    }

    // ---- wrong version/shape -> null ---------------------------------------
    console.log('[wrong version/shape]');
    {
        const store = new MemoryStorage();
        store.setItem(KEY, JSON.stringify({ v: 2, source: 'x' }));
        check('wrong version loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, JSON.stringify({ v: 1, source: 123 }));
        check('non-string source loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, JSON.stringify({ v: 1 }));
        check('missing source loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, JSON.stringify({ source: 'x' }));
        check('missing version loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, JSON.stringify({ v: '1', source: 'x' }));
        check('string version loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, JSON.stringify(['x']));
        check('array payload loads null', loadWorkshopDraft(store) === null);

        store.setItem(KEY, 'null');
        check('json null loads null', loadWorkshopDraft(store) === null);

        // Direct sanitize checks for malformed envelopes.
        check('sanitize rejects null', sanitizeWorkshopDraft(null) === null);
        check('sanitize rejects string', sanitizeWorkshopDraft('hello') === null);
        check('sanitize rejects wrong v', sanitizeWorkshopDraft({ v: 0, source: 'x' }) === null);
        check('sanitize accepts empty source', sanitizeWorkshopDraft({ v: 1, source: '' }) === '');
    }

    // ---- oversize save -> false and previously stored draft untouched -----
    console.log('[oversize save]');
    {
        const store = new MemoryStorage();
        check('seed save returns true', saveWorkshopDraft('keeper', store) === true);
        const before = store.raw(KEY);

        const oversize = 'x'.repeat(MAX + 1);
        check('oversize fixture exceeds cap', byteLen(oversize) > MAX, `${byteLen(oversize)}`);
        const result = saveWorkshopDraft(oversize, store);
        check('oversize save returns false', result === false);
        check('oversize save left stored draft untouched', store.raw(KEY) === before);
        check('oversize save left load untouched', loadWorkshopDraft(store) === 'keeper');

        // Oversize in UTF-8 bytes but short in chars must also be rejected.
        const multibyte = '🌍'.repeat(Math.floor(MAX / 4) + 1);
        check('multibyte oversize byte length', byteLen(multibyte) > MAX);
        const multibyteResult = saveWorkshopDraft(multibyte, store);
        check('multibyte oversize save returns false', multibyteResult === false);
        check('multibyte oversize left draft untouched', loadWorkshopDraft(store) === 'keeper');
    }

    // ---- oversize stored payload -> null on load ---------------------------
    console.log('[oversize stored payload]');
    {
        const store = new MemoryStorage();
        const oversizeSource = 'y'.repeat(MAX + 1);
        store.setItem(KEY, JSON.stringify({ v: 1, source: oversizeSource }));
        check('oversize stored payload loads null', loadWorkshopDraft(store) === null);
        check(
            'sanitize rejects oversize source',
            sanitizeWorkshopDraft({ v: 1, source: oversizeSource }) === null,
        );

        // Never truncates: sanitize of an oversize envelope must be null,
        // not a truncated prefix.
        check('sanitize never truncates oversize', sanitizeWorkshopDraft({ v: 1, source: oversizeSource }) === null);
    }

    // ---- clear -> load null ------------------------------------------------
    console.log('[clear]');
    {
        const store = new MemoryStorage();
        saveWorkshopDraft('to clear', store);
        check('load before clear', loadWorkshopDraft(store) === 'to clear');
        clearWorkshopDraft(store);
        check('load after clear is null', loadWorkshopDraft(store) === null);
        // Clearing empty storage is a no-op (no throw).
        clearWorkshopDraft(store);
        check('second clear still loads null', loadWorkshopDraft(store) === null);
    }

    // ---- throwing storage -> load null / save false / clear no-throw ------
    console.log('[throwing storage]');
    {
        const throwing: WorkshopStorage = {
            getItem() {
                throw new Error('blocked');
            },
            setItem() {
                throw new Error('quota');
            },
            removeItem() {
                throw new Error('blocked');
            },
        };
        let loadThrew = false;
        let loadResult: string | null = 'unset';
        try {
            loadResult = loadWorkshopDraft(throwing);
        } catch {
            loadThrew = true;
        }
        check('throwing storage load does not throw', !loadThrew);
        check('throwing storage load returns null', loadResult === null);

        let saveThrew = false;
        let saveResult = true;
        try {
            saveResult = saveWorkshopDraft('x', throwing);
        } catch {
            saveThrew = true;
        }
        check('throwing storage save does not throw', !saveThrew);
        check('throwing storage save returns false', saveResult === false);

        let clearThrew = false;
        try {
            clearWorkshopDraft(throwing);
        } catch {
            clearThrew = true;
        }
        check('throwing storage clear does not throw', !clearThrew);
    }

    // ---- missing storage (injected null) ----------------------------------
    console.log('[missing storage]');
    {
        // Passing explicit null simulates missing/blocked storage.
        check('null storage load is null', loadWorkshopDraft(null) === null);
        check('null storage save is false', saveWorkshopDraft('x', null) === false);
        let clearThrew = false;
        try {
            clearWorkshopDraft(null);
        } catch {
            clearThrew = true;
        }
        check('null storage clear does not throw', !clearThrew);

        // Undefined should resolve to the default (headless default is
        // missing localStorage, so it also degrades to null/false/no-throw).
        // We only assert never-throw here because the default depends on
        // whether localStorage exists in the test runtime.
        let defaultLoadThrew = false;
        try {
            loadWorkshopDraft();
        } catch {
            defaultLoadThrew = true;
        }
        check('default storage load does not throw', !defaultLoadThrew);

        let defaultSaveThrew = false;
        try {
            saveWorkshopDraft('x');
        } catch {
            defaultSaveThrew = true;
        }
        check('default storage save does not throw', !defaultSaveThrew);

        let defaultClearThrew = false;
        try {
            clearWorkshopDraft();
        } catch {
            defaultClearThrew = true;
        }
        check('default storage clear does not throw', !defaultClearThrew);
    }

    // ---- detailed save result (specific failure reasons) -----------------
    console.log('[detailed save]');
    {
        const store = new MemoryStorage();
        const okResult = saveWorkshopDraftDetailed('keeper', store);
        check('detailed success is ok', okResult.ok === true);
        check('detailed success round-trips', loadWorkshopDraft(store) === 'keeper');

        const oversizeResult = saveWorkshopDraftDetailed('x'.repeat(MAX + 1), store);
        check(
            'detailed oversize reports oversize',
            !oversizeResult.ok && oversizeResult.reason === 'oversize',
        );
        check('detailed oversize left stored draft untouched', loadWorkshopDraft(store) === 'keeper');
        check('boolean wrapper still false on oversize', saveWorkshopDraft('x'.repeat(MAX + 1), store) === false);

        const unavailableResult = saveWorkshopDraftDetailed('x', null);
        check(
            'detailed missing storage reports unavailable',
            !unavailableResult.ok && unavailableResult.reason === 'unavailable',
        );

        // Quota/blocked storage: reads still work, writes throw.
        const quotaStore: WorkshopStorage = {
            getItem: (key) => store.getItem(key),
            setItem() {
                throw new Error('quota');
            },
            removeItem: (key) => store.removeItem(key),
        };
        let errorThrew = false;
        let errorResult: ReturnType<typeof saveWorkshopDraftDetailed> | null = null;
        try {
            errorResult = saveWorkshopDraftDetailed('replacement', quotaStore);
        } catch {
            errorThrew = true;
        }
        check('detailed throwing storage does not throw', !errorThrew);
        check(
            'detailed throwing storage reports error',
            errorResult !== null && !errorResult.ok && errorResult.reason === 'error',
        );
        check('detailed error left stored draft untouched', loadWorkshopDraft(store) === 'keeper');
        check('boolean wrapper still true on success', saveWorkshopDraft('keeper', store) === true);
    }

    // ---- save envelope shape ----------------------------------------------
    console.log('[envelope shape]');
    {
        const store = new MemoryStorage();
        saveWorkshopDraft('shape', store);
        const raw = store.raw(KEY);
        const parsed = raw === null ? null : (JSON.parse(raw) as unknown);
        check(
            'stored envelope is {v:1,source}',
            typeof parsed === 'object' &&
                parsed !== null &&
                (parsed as Record<string, unknown>)['v'] === 1 &&
                (parsed as Record<string, unknown>)['source'] === 'shape',
        );
    }
}

try {
    main();
    console.log(failures === 0 ? 'ALL WORKSHOP STORE CHECKS PASSED' : `${failures} WORKSHOP STORE CHECK(S) FAILED`);
    process.exit(failures === 0 ? 0 : 1);
} catch (error: unknown) {
    console.error('test harness crashed', error);
    process.exit(1);
}
