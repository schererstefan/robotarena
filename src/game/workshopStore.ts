// Persisted workshop draft: the in-progress robot source survives scene
// re-entries via localStorage. Like setupStore.ts, everything degrades
// to in-memory no-op when storage is missing, and stored data is treated
// as untrusted (sanitized on read and on write).

export interface WorkshopStorage {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
}

const STORAGE_KEY = 'robotarena.workshop.v1';
const MAX_DRAFT_BYTES = 256 * 1024;

function storage(): WorkshopStorage | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage;
    } catch {
        return null;
    }
}

function resolveStore(injected: WorkshopStorage | null | undefined): WorkshopStorage | null {
    if (injected === undefined) return storage();
    if (injected === null) return null;
    return injected;
}

/**
 * Pure sanitizer (for testability). Returns the source only for a
 * well-formed v1 envelope whose source is a string within the byte cap
 * (empty string is a valid draft); null otherwise. Never truncates.
 */
export function sanitizeWorkshopDraft(raw: unknown): string | null {
    try {
        if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
        const r = raw as Record<string, unknown>;
        if (r['v'] !== 1) return null;
        const source = r['source'];
        if (typeof source !== 'string') return null;
        if (new TextEncoder().encode(source).byteLength > MAX_DRAFT_BYTES) return null;
        return source;
    } catch {
        return null;
    }
}

/** Stored draft, sanitized; null on missing/corrupt/oversize content. Never throws. */
export function loadWorkshopDraft(injected?: WorkshopStorage | null): string | null {
    try {
        const store = resolveStore(injected);
        if (!store) return null;
        let raw: string | null;
        try {
            raw = store.getItem(STORAGE_KEY);
        } catch {
            return null;
        }
        if (!raw) return null;
        let parsed: unknown;
        try {
            parsed = JSON.parse(raw) as unknown;
        } catch {
            return null;
        }
        return sanitizeWorkshopDraft(parsed);
    } catch {
        return null;
    }
}

/**
 * Detailed save outcome so the scene can name the failure and its remedy:
 * 'oversize' is over the byte cap, 'unavailable' is missing storage, and
 * 'error' is a write that threw (quota exceeded, privacy mode, ...).
 */
export type SaveWorkshopDraftResult =
    | { ok: true }
    | { ok: false; reason: 'oversize' | 'unavailable' | 'error' };

/**
 * Writes the draft envelope with a specific failure reason. Never
 * overwrites an existing draft on failure. Never throws.
 */
export function saveWorkshopDraftDetailed(
    source: string,
    injected?: WorkshopStorage | null,
): SaveWorkshopDraftResult {
    try {
        if (typeof source !== 'string') return { ok: false, reason: 'error' };
        if (new TextEncoder().encode(source).byteLength > MAX_DRAFT_BYTES) {
            return { ok: false, reason: 'oversize' };
        }
        const store = resolveStore(injected);
        if (!store) return { ok: false, reason: 'unavailable' };
        try {
            store.setItem(STORAGE_KEY, JSON.stringify({ v: 1, source }));
            return { ok: true };
        } catch {
            return { ok: false, reason: 'error' };
        }
    } catch {
        return { ok: false, reason: 'error' };
    }
}

/**
 * Writes the draft envelope; false when oversize/invalid/storage failure.
 * Never overwrites an existing draft when returning false. Never throws.
 */
export function saveWorkshopDraft(source: string, injected?: WorkshopStorage | null): boolean {
    return saveWorkshopDraftDetailed(source, injected).ok;
}

/** Removes the stored draft; no-op when storage is missing/throws. Never throws. */
export function clearWorkshopDraft(injected?: WorkshopStorage | null): void {
    try {
        const store = resolveStore(injected);
        if (!store) return;
        try {
            store.removeItem(STORAGE_KEY);
        } catch {
            // Quota or privacy mode: the draft just doesn't persist.
        }
    } catch {
        // Never throw.
    }
}
