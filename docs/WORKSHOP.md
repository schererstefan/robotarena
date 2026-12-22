# Robot Workshop

The in-game workshop (menu: WORKSHOP) is a starter editor for writing your own
robot. It gives you a template, runs static sanity checks as you type, and
produces a downloadable `.ts` file.

## What it does

1. **Template** — the one-file robot shape from `docs/ROBOT_API.md` (meta +
   default loadout + `create()` factory with an aim-and-chase stub), ready to
   edit in the browser.
2. **Static checks** — every keystroke re-runs plain string analysis:
   - structure: exported `meta` (id, name, author, version, description),
     lowercase meta id (letters, digits, dashes), exported `loadout`
     (default build), exported `create()` factory, and known Intent fields
     only — every Intent field is optional, so a partial return like
     `{ fire: true }` passes; an unknown key in an Intent-shaped return
     fails (see `docs/ROBOT_API.md` for the full field list);
   - loadout: a statically readable build must fit the 6-point budget and use
     known skill ids (dynamic loadouts are skipped, not failed);
   - safety: imports limited to `../sim/*`, `./common`, and `./comms`; no random/time APIs
     (use `sense.rand()`), no network/storage APIs, no DOM or code-escape APIs.
   - Mentions inside comments and string literals don't count — only real code
     is scanned.
3. **Download** — one click downloads your draft as `<meta-id>.ts` (or
   `my-robot.ts` when the id isn't usable yet). Copy-to-clipboard is one
   click too. Template reset is two-step: the first click arms
   `CONFIRM RESET?`, the second discards the draft — and `UNDO` then brings
   the discarded draft back for the rest of that workshop visit.

## Draft persistence

Your draft autosaves to this browser's `localStorage` as you type (debounced,
and flushed when the tab is hidden or closed), and it is restored when you
return to the workshop. The cap is 256 KB. If a save fails — draft too
large, or browser storage unavailable/full — the status line says which and
the older saved draft is left untouched; download or copy is the durable
path for keeping your work. Autosave is per browser, and with the workshop
open in two tabs the last write wins.

## What it doesn't do

The workshop **never executes your code** — not in an iframe, not in a worker,
not via dynamic import. The checks are guidance, not a sandbox: the guarantee
is the absence of execution. Test your robot locally (`npm run test:sim`, plus
your own matchups in a scratch script) and submit it via pull request as
described in `CONTRIBUTING.md`.

The import denylist is gap-closure, not a sandbox. A denylist can narrow the
obvious bare-word globals (e.g. `addEventListener`, `Image`, `open`,
`EventSource`), but the self-decoy + bracket-access hole (`workshop.ts:366-396`)
remains by construction of a denylist: a file can declare a local `self`
binding while still reaching the global, and dynamically constructed member
access can evade a token scan. The Worker sandbox (PR #2) is the real fix for
imported-robot execution — a decision for Stefan, not part of this change.
