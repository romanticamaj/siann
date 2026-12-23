// Studio Setup's port columns (m5c-ui-io-names; UI redesign 11.1, "Names,
// pairs and levels"; UX review audio-setup/report.md, module 2,
// audio-setup-a; the mockup's setupHTML() and rowsHTML()):
//
//   div.ports
//     div.pcol × 2                 inputs, then outputs
//       div.pcol-h                 h3, the channel count, the right-hand note
//       div.plist
//         div.pgrp(.linked)        button.link[aria-pressed] when it can link,
//           div.prow × 1 or 2      span, .n, .d (the driver's name),
//                                  input.pname (the user's name), .tail
//
// An input row's tail is its .lvl (device_input:<n>, `.two` on a linked
// pair). An output pair's first row carries the main output mark (the pair
// that plays, `aria-pressed`; on the others a quiet button that sets it) and,
// beside the mark that plays, the master's .lvl.short.two; every output row
// has Test. A part whose engine feature is missing is absent and takes no
// space. A name goes to the names store when the field is left or Enter is
// pressed, never to the engine.

import { useContext, useEffect, useRef, useState, type KeyboardEvent } from 'react';

import { useT } from '../i18n/t';
import { inputLevelRefs, inputLevelsAvailable } from '../model/input-levels';
import { portGroups, type PortGroup, type PortRow, type Side } from '../model/io-names';
import type { IoView } from '../model/io-names-store';
import { mainOutputAvailable, mainPair } from '../model/main-output';
import type { EngineStatus } from '../model/engine-status';
import { CapabilitiesContext } from './Capable';
import { Icon } from './icons';
import { IoContext, useIoView, useLevelsWhile } from './io-context';
import { Level } from './Level';
import { capabilitySelector } from '../model/capabilities';

export interface PortActions {
  rename(side: Side, channel: number, name: string): void;
  link(side: Side, first: number): void;
  unlink(side: Side, first: number): void;
  main(first: number): void;
  test(params: { first: number; channels: 1 | 2 }): void;
}

// engine.test_tone's parameters for a row: two channels on a linked row, one otherwise.
export function testToneOf(channels: readonly number[]): { first: number; channels: 1 | 2 } {
  return { first: channels[0]!, channels: channels.length === 2 ? 2 : 1 };
}

export interface PortColumnsProps {
  readonly view: IoView;
  // The pair the master plays on (engine.status mainOutput.first), null without one.
  readonly mainFirst: number | null;
  // Recording or committing: Test and the main output wait.
  readonly recording: boolean;
  readonly actions: PortActions;
  // The row whose tone sounds (Test lit), by its first channel.
  readonly lit?: number | null;
}

const MAX_NAME = 64;

function NameField({ side, row, onRename }: { side: Side; row: PortRow; onRename: (channel: number, name: string) => void }) {
  const t = useT();
  // The field's own text while it is edited; the kept name whenever that changes.
  const [draft, setDraft] = useState(row.name);
  useEffect(() => setDraft(row.name), [row.name]);
  const commit = (value: string) => {
    if (value.trim() !== row.name) onRename(row.channels[0]!, value);
    else setDraft(row.name);
  };
  return (
    <input
      className="pname"
      value={draft}
      onChange={(event) => setDraft(event.currentTarget.value)}
      placeholder={row.placeholder}
      // Its whole text while the field shortens it (11.2).
      title={draft || row.placeholder}
      aria-label={t(side === 'inputs' ? 'io.nameOf' : 'io.nameOfOut', { n: row.number })}
      spellCheck={false}
      maxLength={MAX_NAME}
      data-testid={`io-name-${side === 'inputs' ? 'in' : 'out'}-${row.channels[0]}`}
      onBlur={(event) => commit(event.currentTarget.value)}
      onKeyDown={(event: KeyboardEvent<HTMLInputElement>) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          commit(event.currentTarget.value);
        } else if (event.key === 'Escape' && draft !== row.name) {
          // Escape gives the kept name back first; a second one closes Studio Setup.
          event.preventDefault();
          event.stopPropagation();
          setDraft(row.name);
        }
      }}
    />
  );
}

export function PortColumns({ view, mainFirst, recording, actions, lit = null }: PortColumnsProps) {
  const t = useT();
  const caps = useContext(CapabilitiesContext);
  const can = capabilitySelector(caps);
  const meters = inputLevelsAvailable(caps);
  const tone = can.has('engine.test_tone') && can.feature('testTone');
  const main = mainOutputAvailable(caps);
  const reason = t('io.recordingReason');
  const inputs = view.inputCount === null ? [] : portGroups('inputs', view.inputCount, view.inputNames, view.inputs, t);
  const outputs = view.outputCount === null ? [] : portGroups('outputs', view.outputCount, view.outputNames, view.outputs, t);

  const row = (side: Side, group: PortGroup, r: PortRow, index: number) => {
    const first = r.channels[0]!;
    let tail = null;
    if (side === 'inputs') {
      const refs = inputLevelRefs(first, r.channels.length);
      tail = meters ? <Level meter={refs.meter} pair={refs.pair} two={r.channels.length === 2} /> : null;
    } else {
      const marked = main && group.canLink && index === 0;
      const playing = marked && mainFirst === group.first;
      tail = (
        <>
          {marked ? (
            <button
              type="button"
              className={playing ? 'mainmark' : 'mainmark quiet'}
              aria-pressed={playing}
              data-testid={`io-main-${group.first}`}
              disabled={!playing && recording}
              {...(!playing && recording ? { title: reason } : {})}
              onClick={playing ? undefined : () => actions.main(group.first)}
            >
              {t(playing ? 'io.main' : 'io.setMain')}
            </button>
          ) : null}
          {playing ? <Level meter="master" two className="short" /> : null}
          {tone ? (
            <button
              type="button"
              className={lit === first ? 'btn0 test on' : 'btn0 test'}
              data-testid={`io-test-${first}`}
              disabled={recording}
              {...(recording ? { title: reason } : {})}
              onClick={() => actions.test(testToneOf(r.channels))}
            >
              <Icon name="play" small />
              {t('io.test')}
            </button>
          ) : null}
        </>
      );
    }
    return (
      <div className="prow" key={first}>
        <span />
        <span className="n">{r.number}</span>
        <span className="d" title={r.driver}>
          {r.driver}
        </span>
        <NameField side={side} row={r} onRename={(channel, name) => actions.rename(side, channel, name)} />
        <span className="tail">{tail}</span>
      </div>
    );
  };

  const groups = (side: Side, list: readonly PortGroup[]) =>
    list.map((group) => (
      <div className={group.linked ? 'pgrp linked' : 'pgrp'} key={group.first}>
        {group.canLink ? (
          <button
            type="button"
            className="link"
            aria-pressed={group.linked}
            data-testid={`io-link-${side === 'inputs' ? 'in' : 'out'}-${group.first}`}
            title={t(group.linked ? 'io.unlinkTitle' : 'io.linkTitle')}
            aria-label={group.linked ? t('io.unlink', { pair: `${group.first + 1}/${group.first + 2}` }) : t('io.link', { first: String(group.first + 1), second: String(group.first + 2) })}
            onClick={() => (group.linked ? actions.unlink(side, group.first) : actions.link(side, group.first))}
          >
            <Icon name={group.linked ? 'link' : 'unlink'} small />
          </button>
        ) : null}
        {group.rows.map((r, i) => row(side, group, r, i))}
      </div>
    ));

  const inputCount = view.inputCount ?? 0;
  return (
    <div className="ports" data-testid="io-ports">
      <div className="pcol">
        <div className="pcol-h">
          <h3>{t('io.inputs')}</h3>
          <span>{inputCount ? t('io.channels', { count: inputCount }) : ''}</span>
          {inputCount && meters ? <span className="r">{t('io.live')}</span> : null}
        </div>
        <div className="plist">
          {inputCount ? (
            groups('inputs', inputs)
          ) : (
            <div className="io-none">
              {t('io.noInput')}
              <br />
              {t('io.noInputHint')}
            </div>
          )}
        </div>
      </div>
      <div className="pcol">
        <div className="pcol-h">
          <h3>{t('io.outputs')}</h3>
          <span>{t('io.channels', { count: view.outputCount ?? 0 })}</span>
          <span className="r">{t('io.kept')}</span>
        </div>
        <div className="plist">{groups('outputs', outputs)}</div>
      </div>
    </div>
  );
}

// The columns in Studio Setup: the names store's view, the pair that plays,
// Test lit for the tone's length, and the levels held while inputs show.
export function IoPorts({ status, recording }: { status: EngineStatus | null; recording: boolean }) {
  const io = useContext(IoContext);
  const caps = useContext(CapabilitiesContext);
  const view = useIoView();
  const t = useT();
  const [lit, setLit] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useLevelsWhile(io !== null && view.inputCount !== null && inputLevelsAvailable(caps));
  useEffect(() => () => void (timer.current && clearTimeout(timer.current)), []);
  if (!io || view.outputCount === null) return null;
  const actions: PortActions = {
    rename: (side, channel, name) => io.names.rename(side, channel, name),
    link: (side, first) => io.names.link(side, first, t),
    unlink: (side, first) => io.names.unlink(side, first, t),
    main: (first) => void io.main.choose(first),
    test: (params) => {
      void io
        .request('engine.test_tone', params)
        .then((answer) => {
          const ms = (answer as { durationMs?: unknown } | null)?.durationMs;
          if (typeof ms !== 'number' || !(ms > 0)) return;
          setLit(params.first);
          if (timer.current) clearTimeout(timer.current);
          timer.current = setTimeout(() => setLit(null), ms);
        })
        .catch(() => undefined);
    },
  };
  return <PortColumns view={view} mainFirst={mainPair(status)} recording={recording} actions={actions} lit={lit} />;
}
