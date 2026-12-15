// Persisted battle setup: team size, lineup, loadouts, skins, arena, and
// modifiers survive menu re-entries via localStorage. Like history.ts,
// everything degrades to in-memory no-op when storage is missing, and
// stored data is treated as untrusted (sanitized on read and on write).

import { getRobot } from '../robots/registry';
import { ARENA_IDS, sanitizeModifiers, type ArenaId, type MatchModifiers } from '../sim/constants';
import { sanitizeLoadout, type SkillLoadout } from '../sim/skills';
import { defaultSkin, FINISHES, PAINTS, type SlotSkin } from './customize';

export interface BattleSetup {
    teamSize: number;
    lineupIds: string[];
    loadouts: SkillLoadout[];
    skins: SlotSkin[];
    arena: ArenaId;
    modifiers: MatchModifiers;
}

const STORAGE_KEY = 'robotarena.setup.v1';
const MAX_CALLSIGN_LENGTH = 24;
// Fallback roster per slot when a stored id is unknown (e.g. a session-only
// imported robot that must never be resurrected from storage).
const DEFAULT_LINEUP = ['hunter', 'orbiter', 'rusher', 'turret', 'wanderer', 'hunter'];

function storage(): Storage | null {
    try {
        if (typeof localStorage === 'undefined') return null;
        return localStorage;
    } catch {
        return null;
    }
}

/** Single skin slot: any bad field discards the whole skin (caller falls back). */
function sanitizeSkin(raw: unknown): SlotSkin | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const callsignRaw = r['callsign'];
    if (typeof callsignRaw !== 'string') return null;
    const callsign = callsignRaw.trim().slice(0, MAX_CALLSIGN_LENGTH);
    if (callsign.length === 0) return null;
    const paint = r['paint'];
    if (typeof paint !== 'number') return null;
    const paintEntry = PAINTS.find((p) => p.hex === paint);
    if (!paintEntry) return null;
    const finish = r['finish'];
    if (typeof finish !== 'string' || !(FINISHES as readonly string[]).includes(finish)) return null;
    return {
        callsign,
        paint: paintEntry.hex,
        paintCss: paintEntry.css,
        finish: finish as SlotSkin['finish'],
    };
}

/**
 * Pure sanitizer (for testability). Returns null when the shape itself is
 * unusable (bad teamSize, mismatched array lengths); per-slot problems
 * (unknown robot, bad skin) fall back instead of rejecting everything.
 */
export function sanitizeBattleSetup(raw: unknown): BattleSetup | null {
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
    const r = raw as Record<string, unknown>;
    const teamSize = r['teamSize'];
    if (typeof teamSize !== 'number' || !Number.isInteger(teamSize) || teamSize < 1 || teamSize > 3) {
        return null;
    }
    const count = teamSize * 2;
    if (!Array.isArray(r['lineupIds']) || r['lineupIds'].length !== count) return null;
    if (!Array.isArray(r['loadouts']) || r['loadouts'].length !== count) return null;
    if (!Array.isArray(r['skins']) || (r['skins'] as unknown[]).length !== count) return null;

    const storedIds = r['lineupIds'] as unknown[];
    const storedLoadouts = r['loadouts'] as unknown[];
    const storedSkins = r['skins'] as unknown[];

    // Resolve ids first: unknown/imported ids fall back to the default
    // roster, and their loadout resets with them (the stored loadout
    // belonged to the unknown robot).
    const lineupIds: string[] = [];
    const fallbackSlot: boolean[] = [];
    for (let slot = 0; slot < count; slot += 1) {
        const id = storedIds[slot];
        if (typeof id === 'string' && getRobot(id)) {
            lineupIds.push(id);
            fallbackSlot.push(false);
        } else {
            lineupIds.push(DEFAULT_LINEUP[slot] as string);
            fallbackSlot.push(true);
        }
    }

    const loadouts: SkillLoadout[] = [];
    for (let slot = 0; slot < count; slot += 1) {
        if (fallbackSlot[slot]) {
            loadouts.push({ ...(getRobot(lineupIds[slot] as string)?.loadout ?? {}) });
        } else {
            loadouts.push(sanitizeLoadout(storedLoadouts[slot]));
        }
    }

    const skins: SlotSkin[] = [];
    for (let slot = 0; slot < count; slot += 1) {
        const clean = sanitizeSkin(storedSkins[slot]);
        if (clean) {
            skins.push(clean);
        } else {
            const robotName = getRobot(lineupIds[slot] as string)?.meta.name ?? (lineupIds[slot] as string);
            skins.push(defaultSkin(robotName.toUpperCase(), slot, (slot < teamSize ? 0 : 1) as 0 | 1));
        }
    }

    const arenaRaw = r['arena'];
    const arena: ArenaId =
        typeof arenaRaw === 'string' && (ARENA_IDS as readonly string[]).includes(arenaRaw)
            ? (arenaRaw as ArenaId)
            : 'open';
    const modifiers = sanitizeModifiers(r['modifiers']);

    return { teamSize, lineupIds, loadouts, skins, arena, modifiers };
}

/** Stored setup, sanitized; null on missing/corrupt content. Never throws. */
export function loadBattleSetup(): BattleSetup | null {
    const store = storage();
    if (!store) return null;
    try {
        const raw = store.getItem(STORAGE_KEY);
        if (!raw) return null;
        const parsed = JSON.parse(raw) as unknown;
        return sanitizeBattleSetup(parsed);
    } catch {
        return null;
    }
}

/** Writes the sanitized setup; no-op when storage throws or input is invalid. */
export function saveBattleSetup(setup: BattleSetup): void {
    const store = storage();
    if (!store) return;
    try {
        const clean = sanitizeBattleSetup(setup);
        if (!clean) return;
        store.setItem(STORAGE_KEY, JSON.stringify(clean));
    } catch {
        // Quota or privacy mode: the setup just doesn't persist.
    }
}
