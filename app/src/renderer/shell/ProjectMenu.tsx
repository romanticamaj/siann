// The project menu (m5c-ui-start-projects; UI redesign 11.1, the project
// menu; the arrange mockup's transport-a state 3): the top bar's project name
// opens it. The shared .menu: the saved state in words as its .mh line
// (model/saved-words.ts), Save with its chord, Rename Project…, Show in File
// Manager, Export Audio Mixdown…, the .mh "Recent projects" with up to five
// projects other than the open one (never a missing one), and Close Project.
// Save As is not drawn (11.3). An item whose command cannot exist (no engine
// method, no shell) is absent; one the edit guard or a recording blocks is
// .off with its reason, as the mockup's .mi.off with its small. Picking an
// item runs its command, as the File menu's item does. ProjectMenu places it
// under the name in an Overlay (usePopupAt): the focus on its first item,
// Up and Down between the items, Escape or a press outside closes it with
// the focus back on the name. Its rules are shell.css's under .project-menu.

import { useRef, type KeyboardEvent } from 'react';

import { formatChord, chordsOf, type Platform } from '../keys/chord-label';
import type { CommandId } from '../keys/commands';
import { useT, type T } from '../i18n/t';
import type { CapabilitySelector } from '../model/capabilities';
import { exportAvailable } from '../model/export-controller';
import type { RecentProject } from '../model/project';
import { Overlay } from './Overlay';
import { listKey, usePopupAt } from './RecordCard';

export type ProjectMenuEntry =
  | { readonly kind: 'head'; readonly text: string }
  | { readonly kind: 'command'; readonly command: CommandId; readonly label: string; readonly chord?: string; readonly reason: string | null }
  | { readonly kind: 'rule' }
  | { readonly kind: 'recentHead' }
  | { readonly kind: 'recent'; readonly path: string; readonly name: string };

export interface ProjectMenuOptions {
  readonly t: T;
  readonly can: CapabilitySelector;
  // The shell's port exists (Show, Export, the recent projects and Close need it).
  readonly shell: boolean;
  readonly current: string | null;
  readonly recent: readonly RecentProject[];
  // The saved state in words.
  readonly head: string;
  // The edit guard's reason while a proposal is heard, else null.
  readonly guard: string | null;
  // Why Close Project waits (a recording), else null.
  readonly closeBlocked: string | null;
  readonly platform: Platform;
}

// The menu's recent projects at most.
const RECENT_SHOWN = 5;

export function projectMenuEntries({ t, can, shell, current, recent, head, guard, closeBlocked, platform }: ProjectMenuOptions): ProjectMenuEntry[] {
  const command = (id: CommandId, label: string, reason: string | null = null, keyed = false): ProjectMenuEntry => {
    const chord = keyed ? chordsOf(id)[0] : undefined;
    return { kind: 'command', command: id, label, ...(chord ? { chord: formatChord(chord, platform) } : {}), reason };
  };
  const files: ProjectMenuEntry[] = [];
  if (can.has('session.save')) files.push(command('project.save', t('menu.save'), null, true));
  if (can.command('session.rename')) files.push(command('project.rename', t('menu.renameProject'), guard));
  if (shell) files.push(command('project.showInFolder', platform === 'mac' ? t('menu.showInFinder') : t('command.project.showInFolder')));
  const exports: ProjectMenuEntry[] = shell && exportAvailable(can) ? [command('project.exportAudio', t('menu.exportAudio'))] : [];
  const others = shell && can.has('session.open') ? recent.filter((entry) => !entry.missing && entry.path !== current).slice(0, RECENT_SHOWN) : [];
  const recents: ProjectMenuEntry[] = others.length > 0 ? [{ kind: 'recentHead' }, ...others.map((entry): ProjectMenuEntry => ({ kind: 'recent', path: entry.path, name: entry.name }))] : [];
  const close: ProjectMenuEntry[] = shell && (can.has('session.open') || can.has('session.create')) ? [command('project.close', t('command.project.close'), closeBlocked)] : [];
  const out: ProjectMenuEntry[] = [];
  for (const block of [files, exports, recents, close]) {
    if (block.length === 0) continue;
    if (out.length > 0) out.push({ kind: 'rule' });
    out.push(...block);
  }
  return out.length === 0 ? [] : [{ kind: 'head', text: head }, ...out];
}

export interface ProjectMenuViewProps {
  readonly entries: readonly ProjectMenuEntry[];
  // The menu's accessible name: the project's name.
  readonly label: string;
  readonly onPick: (entry: ProjectMenuEntry) => void;
  readonly popup?: ReturnType<typeof usePopupAt>;
}

export function ProjectMenuView({ entries, label, onPick, popup }: ProjectMenuViewProps) {
  const t = useT();
  const items = useRef<Array<HTMLButtonElement | null>>([]);
  let recentIndex = 0;
  let itemIndex = 0;
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (popup) event.stopPropagation();
    const list = items.current.filter((el): el is HTMLButtonElement => el !== null);
    const index = list.findIndex((el) => el === document.activeElement);
    const next = listKey(event.key, Math.max(index, 0), list.length);
    if (typeof next !== 'number') return;
    event.preventDefault();
    list[next]?.focus();
  };
  const ref = (i: number) => (el: HTMLButtonElement | null) => {
    items.current[i] = el;
  };
  return (
    <div className="menu project-menu" role="menu" aria-label={label} data-testid="project-menu" tabIndex={-1} {...(popup ? { ref: popup.ref, style: popup.style } : {})} onKeyDown={onKeyDown}>
      {entries.map((entry, i) => {
        switch (entry.kind) {
          case 'head':
            return (
              <div key={i} className="mh" data-testid="project-menu-head">
                {entry.text}
              </div>
            );
          case 'rule':
            return <hr key={i} />;
          case 'recentHead':
            return (
              <div key={i} className="mh">
                {t('project.recentHead')}
              </div>
            );
          case 'recent': {
            recentIndex += 1;
            return (
              <button key={i} type="button" className="mi" role="menuitem" title={entry.path} data-testid={`project-menu-recent-${recentIndex}`} ref={ref(itemIndex++)} onClick={() => onPick(entry)}>
                {entry.name}
              </button>
            );
          }
          case 'command':
            return entry.reason !== null ? (
              <button key={i} type="button" className="mi off" role="menuitem" aria-disabled="true" title={entry.reason} data-testid={`project-menu-${entry.command}`} ref={ref(itemIndex++)}>
                {entry.label}
                <small>{entry.reason}</small>
              </button>
            ) : (
              <button key={i} type="button" className="mi" role="menuitem" data-testid={`project-menu-${entry.command}`} ref={ref(itemIndex++)} onClick={() => onPick(entry)}>
                {entry.label}
                {entry.chord ? <kbd>{entry.chord}</kbd> : null}
              </button>
            );
        }
      })}
    </div>
  );
}

// The project menu placed under the name, in the page's layer.
export function ProjectMenu({ anchor, entries, label, onClose, onPick }: { anchor: HTMLElement | null; entries: readonly ProjectMenuEntry[]; label: string; onClose: () => void; onPick: (entry: ProjectMenuEntry) => void }) {
  const popup = usePopupAt(anchor, onClose, '.mi:not(.off)');
  return (
    <Overlay>
      <ProjectMenuView entries={entries} label={label} onPick={onPick} popup={popup} />
    </Overlay>
  );
}
