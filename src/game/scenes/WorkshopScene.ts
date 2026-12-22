// Robot workshop scene: an in-browser starter editor with static sanity
// checks. User code is NEVER executed here — it is analyzed as text and
// downloaded as a .ts file. Editing uses a DOM textarea (real text input),
// styled to match the replay dialog.

import { Scene } from 'phaser';
import { playClick, unlockAudio } from '../audio';
import {
    checkDetailSuffix,
    COMMON,
    WORKSHOP,
    workshopDownloaded,
    workshopSummary,
} from '../strings';
import { COLORS, FONT_STACKS, FONTS } from '../theme';
import { copyText, downloadText } from '../ui';
import { checkRobotSource, suggestFilename, WORKSHOP_TEMPLATE, workshopPassed } from '../workshop';
import { clearWorkshopDraft, loadWorkshopDraft, saveWorkshopDraftDetailed } from '../workshopStore';

// How long an armed RESET confirmation waits before it disarms itself, so
// a forgotten first click cannot turn a later click into a discard.
const RESET_ARM_TIMEOUT_MS = 5000;

export class WorkshopScene extends Scene {
    private overlay: HTMLDivElement | null = null;
    private area: HTMLTextAreaElement | null = null;
    private checksBox: HTMLDivElement | null = null;
    private summary: HTMLDivElement | null = null;
    private status: HTMLDivElement | null = null;
    private resetButton: HTMLButtonElement | null = null;
    private undoButton: HTMLButtonElement | null = null;
    private saveTimer: ReturnType<typeof setTimeout> | null = null;
    private resetArmTimer: ReturnType<typeof setTimeout> | null = null;
    // True when the textarea holds edits a successful save has not stored
    // yet; a failed save keeps it set so hide/close retries the write.
    private dirty = false;
    // First RESET click only arms the confirmation; the second discards.
    private resetArmed = false;
    // Draft captured just before a confirmed reset, for the UNDO button.
    // Memory only: it dies with the scene and never touches the clipboard.
    private undoSnapshot: string | null = null;
    private lifecycleAttached = false;

    constructor() {
        super('Workshop');
    }

    create(): void {
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (this.resetArmTimer !== null) {
            clearTimeout(this.resetArmTimer);
            this.resetArmTimer = null;
        }
        this.overlay = null;
        this.area = null;
        this.checksBox = null;
        this.summary = null;
        this.status = null;
        this.resetButton = null;
        this.undoButton = null;
        this.dirty = false;
        this.resetArmed = false;
        this.undoSnapshot = null;
        this.add.text(512, 44, WORKSHOP.title, FONTS.title).setOrigin(0.5);
        this.add
            .text(512, 86, WORKSHOP.subtitle, FONTS.small)
            .setOrigin(0.5);
        this.buildOverlay();
        this.input.keyboard?.on('keydown-ESC', this.onEscapeKey);
        this.events.once('shutdown', () => {
            this.input.keyboard?.off('keydown-ESC', this.onEscapeKey);
            this.closeOverlay();
        });
    }

    private onEscapeKey = (): void => {
        this.scene.start('Menu');
    };

    // Closing or hiding the tab inside the debounce window must not lose
    // the last edits: flush the pending write before the page goes away.
    // localStorage writes are synchronous, so this completes inline.
    private onPageHide = (): void => {
        this.flushPendingSave();
    };

    private onVisibilityChange = (): void => {
        if (document.hidden) this.flushPendingSave();
    };

    private addLifecycleListeners(): void {
        // Guarded so re-entering the scene never double-registers.
        if (this.lifecycleAttached) return;
        this.lifecycleAttached = true;
        window.addEventListener('pagehide', this.onPageHide);
        document.addEventListener('visibilitychange', this.onVisibilityChange);
    }

    private removeLifecycleListeners(): void {
        if (!this.lifecycleAttached) return;
        this.lifecycleAttached = false;
        window.removeEventListener('pagehide', this.onPageHide);
        document.removeEventListener('visibilitychange', this.onVisibilityChange);
    }

    private buildOverlay(): void {
        const overlay = document.createElement('div');
        overlay.style.cssText =
            'position:fixed;inset:0;display:flex;align-items:center;justify-content:center;' +
            'background:rgba(6,8,11,0.92);z-index:1000;';
        const panel = document.createElement('div');
        panel.style.cssText =
            'background:#141a21;border:2px solid #2b3542;padding:20px 24px;width:880px;max-width:94vw;' +
            `max-height:92vh;overflow-y:auto;font-family:${FONT_STACKS.body};line-height:1.3;`;
        overlay.appendChild(panel);
        document.body.appendChild(overlay);
        this.overlay = overlay;

        const title = document.createElement('div');
        title.style.cssText = 'color:#e8edf2;font-size:20px;margin-bottom:4px;';
        title.textContent = WORKSHOP.title;
        panel.appendChild(title);
        const sub = document.createElement('div');
        sub.style.cssText = 'color:#9aa7b4;font-size:18px;margin-bottom:10px;';
        sub.textContent = WORKSHOP.panelSub;
        panel.appendChild(sub);

        const restoredDraft = loadWorkshopDraft();
        const area = document.createElement('textarea');
        area.value = restoredDraft ?? WORKSHOP_TEMPLATE;
        area.spellcheck = false;
        area.className = 'workshop-editor';
        area.setAttribute('aria-label', WORKSHOP.editorLabel);
        area.style.cssText =
            'width:100%;box-sizing:border-box;height:300px;background:#0b0e12;border:1px solid #2b3542;' +
            `color:#e8edf2;padding:12px;font-family:${FONT_STACKS.body};font-size:18px;line-height:1.4;` +
            'white-space:pre;tab-size:4;resize:vertical;';
        // Keep keystrokes (including ESC) inside the editor.
        area.addEventListener('keydown', (event) => event.stopPropagation());
        area.addEventListener('input', () => {
            // Typing is a change of mind: a pending reset confirmation
            // must not survive it.
            this.disarmReset();
            this.dirty = true;
            this.refresh();
            this.scheduleSave();
        });
        panel.appendChild(area);
        this.area = area;

        const summary = document.createElement('div');
        summary.style.cssText = 'font-size:18px;margin:10px 0 6px;';
        panel.appendChild(summary);
        this.summary = summary;

        const checksBox = document.createElement('div');
        checksBox.style.cssText = 'font-size:18px;margin-bottom:10px;';
        panel.appendChild(checksBox);
        this.checksBox = checksBox;

        const status = document.createElement('div');
        status.setAttribute('role', 'status');
        status.setAttribute('aria-live', 'polite');
        status.style.cssText = 'color:#9aa7b4;font-size:18px;min-height:24px;margin-bottom:8px;';
        panel.appendChild(status);
        this.status = status;
        if (restoredDraft !== null) {
            this.setStatus(WORKSHOP.draftRestored);
        }

        const row = document.createElement('div');
        row.style.cssText = 'display:flex;gap:8px;';
        panel.appendChild(row);
        this.domButton(row, WORKSHOP.download, true, WORKSHOP.downloadLabel, () => {
            const source = this.area?.value ?? '';
            downloadText(suggestFilename(source), source);
            this.setStatus(workshopDownloaded(suggestFilename(source)));
        });
        this.domButton(row, WORKSHOP.copy, false, WORKSHOP.copyLabel, () => {
            const source = this.area?.value ?? '';
            void copyText(source).then((ok) => this.setStatus(ok ? WORKSHOP.copied : WORKSHOP.copyFailed));
        });
        this.resetButton = this.domButton(row, WORKSHOP.reset, false, WORKSHOP.resetLabel, () => {
            this.onResetClick();
        });
        this.undoButton = this.domButton(row, WORKSHOP.undo, false, WORKSHOP.undoLabel, () => {
            this.onUndoClick();
        });
        this.updateUndoButton();
        this.domButton(row, COMMON.menu, false, WORKSHOP.menuLabel, () => this.scene.start('Menu'));

        this.addLifecycleListeners();
        this.refresh();
        // Keyboard-first: land focus in the editor so typing starts at once.
        area.focus();
    }

    private domButton(
        parent: HTMLElement,
        label: string,
        accent: boolean,
        ariaLabel: string,
        onClick: () => void,
    ): HTMLButtonElement {
        const button = document.createElement('button');
        button.textContent = label;
        button.className = 'workshop-button';
        button.setAttribute('aria-label', ariaLabel);
        button.style.cssText =
            `flex:1;background:${accent ? COLORS.panelHoverCss : COLORS.panelCss};` +
            `border:2px solid ${accent ? '#ffb340' : '#2b3542'};color:#e8edf2;padding:12px;` +
            'font-family:inherit;font-size:18px;cursor:pointer;';
        button.addEventListener('click', () => {
            unlockAudio();
            playClick();
            onClick();
        });
        parent.appendChild(button);
        return button;
    }

    private onResetClick(): void {
        if (!this.area) return;
        // Nothing to lose at the untouched template: say so, no confirm.
        if (this.area.value === WORKSHOP_TEMPLATE) {
            this.disarmReset();
            this.setStatus(WORKSHOP.resetNoop);
            return;
        }
        if (!this.resetArmed) {
            this.armReset();
            return;
        }
        this.performReset();
    }

    private armReset(): void {
        this.resetArmed = true;
        if (this.resetButton) {
            this.resetButton.textContent = WORKSHOP.confirmReset;
            this.resetButton.setAttribute('aria-label', WORKSHOP.confirmResetLabel);
        }
        this.setStatus(WORKSHOP.resetConfirmHint);
        if (this.resetArmTimer !== null) {
            clearTimeout(this.resetArmTimer);
        }
        this.resetArmTimer = setTimeout(() => {
            this.resetArmTimer = null;
            this.disarmReset();
        }, RESET_ARM_TIMEOUT_MS);
    }

    private disarmReset(): void {
        if (this.resetArmTimer !== null) {
            clearTimeout(this.resetArmTimer);
            this.resetArmTimer = null;
        }
        this.resetArmed = false;
        if (this.resetButton) {
            this.resetButton.textContent = WORKSHOP.reset;
            this.resetButton.setAttribute('aria-label', WORKSHOP.resetLabel);
        }
    }

    private performReset(): void {
        if (!this.area) return;
        // Keep the discarded draft in memory so UNDO can bring it back.
        this.undoSnapshot = this.area.value;
        this.disarmReset();
        // Cancel the pending autosave and clear dirty state first, so a
        // late flush cannot resurrect the draft this reset clears.
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        this.dirty = false;
        clearWorkshopDraft();
        this.area.value = WORKSHOP_TEMPLATE;
        this.updateUndoButton();
        this.setStatus(WORKSHOP.resetDone);
        this.refresh();
    }

    private onUndoClick(): void {
        if (!this.area || this.undoSnapshot === null) return;
        const snapshot = this.undoSnapshot;
        this.undoSnapshot = null;
        this.disarmReset();
        this.area.value = snapshot;
        this.updateUndoButton();
        this.refresh();
        // Save the restored draft right away; on failure doSave leaves the
        // specific reason in the status line (and dirty set for a retry),
        // which matters more than the undo confirmation.
        this.dirty = true;
        if (this.doSave()) {
            this.setStatus(WORKSHOP.undoRestored);
        }
    }

    private updateUndoButton(): void {
        if (!this.undoButton) return;
        const hasSnapshot = this.undoSnapshot !== null;
        this.undoButton.disabled = !hasSnapshot;
        this.undoButton.style.opacity = hasSnapshot ? '1' : '0.45';
        this.undoButton.style.cursor = hasSnapshot ? 'pointer' : 'not-allowed';
    }

    private setStatus(text: string): void {
        if (this.status) this.status.textContent = text;
    }

    private scheduleSave(): void {
        this.dirty = true;
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
        }
        this.saveTimer = setTimeout(() => {
            this.saveTimer = null;
            this.doSave();
        }, 400);
    }

    private doSave(): boolean {
        const source = this.area?.value;
        if (source === undefined) return false;
        const result = saveWorkshopDraftDetailed(source);
        if (result.ok) {
            this.dirty = false;
            this.setStatus(WORKSHOP.draftSaved);
            return true;
        }
        // Keep dirty set so the next hide/close retries, and name the
        // reason with its remedy instead of a bare "not saved".
        this.dirty = true;
        if (result.reason === 'oversize') {
            this.setStatus(WORKSHOP.draftOversize);
        } else if (result.reason === 'unavailable') {
            this.setStatus(WORKSHOP.draftUnavailable);
        } else {
            this.setStatus(WORKSHOP.draftSaveError);
        }
        return false;
    }

    private flushPendingSave(): void {
        // Save when a debounce is pending OR a previous save failed and
        // the draft is still dirty, so hide/close retries the write.
        if (this.saveTimer === null && !this.dirty) return;
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        this.doSave();
    }

    private refresh(): void {
        if (!this.area || !this.checksBox || !this.summary) return;
        const source = this.area.value;
        const checks = checkRobotSource(source);
        const passed = checks.filter((check) => check.pass).length;
        const ok = workshopPassed(checks);
        this.summary.textContent = workshopSummary(suggestFilename(source), passed, checks.length);
        this.summary.style.color = ok ? COLORS.accentCss : COLORS.goldCss;
        this.checksBox.replaceChildren();
        for (const check of checks) {
            const row = document.createElement('div');
            row.style.cssText = 'margin:2px 0;';
            const tag = document.createElement('span');
            tag.textContent = check.pass ? WORKSHOP.passTag : WORKSHOP.failTag;
            tag.style.color = check.pass ? '#7de08a' : '#ff5d5d';
            row.appendChild(tag);
            const label = document.createElement('span');
            label.textContent = check.label;
            label.style.color = '#e8edf2';
            row.appendChild(label);
            if (check.detail !== '') {
                const detail = document.createElement('span');
                detail.textContent = checkDetailSuffix(check.detail);
                detail.style.color = '#9aa7b4';
                row.appendChild(detail);
            }
            this.checksBox.appendChild(row);
        }
    }

    private closeOverlay(): void {
        // Flush before teardown so shutdown keeps the last edits; every
        // step below is safe to repeat, keeping this idempotent.
        this.flushPendingSave();
        this.removeLifecycleListeners();
        if (this.saveTimer !== null) {
            clearTimeout(this.saveTimer);
            this.saveTimer = null;
        }
        if (this.resetArmTimer !== null) {
            clearTimeout(this.resetArmTimer);
            this.resetArmTimer = null;
        }
        this.dirty = false;
        this.resetArmed = false;
        this.undoSnapshot = null;
        this.overlay?.remove();
        this.overlay = null;
        this.area = null;
        this.checksBox = null;
        this.summary = null;
        this.status = null;
        this.resetButton = null;
        this.undoButton = null;
    }
}
