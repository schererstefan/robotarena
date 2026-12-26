// Raw robot sources for the in-game export button. Each entry lazy-loads
// its source on demand (export click only) so the ~82KB of raw text stays
// out of the entry bundle in per-robot chunks. Vite resolves the '?raw'
// dynamic imports at build time so export works in production, not just
// in dev.
//
// Append-only: keep keys in sync with src/robots/registry.ts (parity is
// enforced by tools/check-registry-sources.mjs) and never reorder or
// remove entries — tools/hillclimb/codegen.ts appends new champions here.

export const ROBOT_SOURCE_LOADERS: Record<string, () => Promise<string>> = {
    brawler: () => import('../robots/brawler.ts?raw').then((m) => m.default),
    ghost: () => import('../robots/ghost.ts?raw').then((m) => m.default),
    hunter: () => import('../robots/hunter.ts?raw').then((m) => m.default),
    orbiter: () => import('../robots/orbiter.ts?raw').then((m) => m.default),
    rusher: () => import('../robots/rusher.ts?raw').then((m) => m.default),
    sniper: () => import('../robots/sniper.ts?raw').then((m) => m.default),
    turret: () => import('../robots/turret.ts?raw').then((m) => m.default),
    wanderer: () => import('../robots/wanderer.ts?raw').then((m) => m.default),
    'hunter-hc1': () => import('../robots/hunter-hc1.ts?raw').then((m) => m.default),
    'rusher-hc1': () => import('../robots/rusher-hc1.ts?raw').then((m) => m.default),
    'orbiter-hc1': () => import('../robots/orbiter-hc1.ts?raw').then((m) => m.default),
    'turret-hc1': () => import('../robots/turret-hc1.ts?raw').then((m) => m.default),
    'wanderer-hc1': () => import('../robots/wanderer-hc1.ts?raw').then((m) => m.default),
    'sniper-hc1': () => import('../robots/sniper-hc1.ts?raw').then((m) => m.default),
    'brawler-hc1': () => import('../robots/brawler-hc1.ts?raw').then((m) => m.default),
    'ghost-hc1': () => import('../robots/ghost-hc1.ts?raw').then((m) => m.default),
    'hunter-hc2': () => import('../robots/hunter-hc2.ts?raw').then((m) => m.default),
};
