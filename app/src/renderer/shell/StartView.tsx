// The start view (m5b-ui-project; UI redesign UR-4): over the zones when the
// shell has no bundle to start on (none recorded, or the last one gone) and
// launched the engine on its scratch bundle. New Project and Open (the
// shell's dialogs) and the recent list, each row the bundle's name over its
// path; it goes once New or Open succeeds. Everything here needs the shell,
// so without its port (a plain browser tab) the view is absent (spec 3.0),
// and each control needs its method too: New session.create, Open and the
// rows session.open. The mockup has no start view: its markup is the app's,
// styled in shell.css from existing tokens.
//
// The audio row (m5c-ui-status-first-run; UI redesign 11.1; the audio-setup
// mockup's `first-run`): the output and the input in use, by name (or None),
// and a Studio Setup button. Without a kept choice, when the computer lists an
// ASIO driver while another kind runs, a line names it and its Use it opens
// Studio Setup and hands it that one choice: nothing is switched by itself. On macOS,
// while the first input waits for the first record enable, the row names it
// and says the system will ask for the microphone then.

import { useSyncExternalStore } from 'react';

import { localeStore, translator, useT } from '../i18n/t';
import { deviceKinds, deviceName, firstOfKind, type AudioDevice, type DeviceSelection } from '../model/device-groups';
import type { DeviceListSource } from '../model/device-list';
import type { EngineStatus, EngineStatusSource } from '../model/engine-status';
import type { ProjectController } from '../model/project';
import { studioSetupAvailable } from '../model/studio-setup';
import { useCapabilities } from './Capable';
import { Icon } from './icons';
import { ISOLATE } from '../plans/isolate';

export interface StartAudioProps {
  readonly status: EngineStatus | null;
  readonly devices: readonly AudioDevice[] | null;
  // Whether a choice of the user is kept; null until known.
  readonly kept: boolean | null;
  // The selection that waits for the first record enable (macOS), or null.
  readonly waiting: DeviceSelection | null;
  readonly platform: 'mac' | 'other';
  readonly onStudioSetup: () => void;
  // Studio Setup opens and makes the choice (chooseInSetup).
  readonly onUse: (choice: DeviceSelection) => void;
}

// A pure row, without hooks: StartView reads the stores and re-renders it.
export function StartAudioRow({ status, devices, kept, waiting, platform, onStudioSetup, onUse }: StartAudioProps) {
  const t = translator(localeStore().getSnapshot());
  const list = devices ?? [];
  const device = status?.device ?? null;
  const output = device ? deviceName(device.id, list) : t('start.audio.none');
  const inputId = device?.input?.id ?? waiting?.input ?? null;
  const input = inputId !== null ? deviceName(inputId, list) : t('start.audio.none');
  const runsType = device ? (list.find((d) => d.id === device.id)?.type ?? device.id.slice(0, Math.max(0, device.id.indexOf('/')))) : null;
  const asio = kept === false && runsType !== 'ASIO' ? (deviceKinds(list).find((kind) => kind.joint) ?? null) : null;
  const asioChoice = asio ? firstOfKind(asio) : null;
  const macWaits = platform === 'mac' && waiting !== null && waiting.input !== null;
  return (
    <div className="audio-row" data-testid="start-audio">
      <Icon name="phones" />
      <div className="what">
        <div data-testid="start-audio-output">
          <span className="lab">{t('start.audio.output')}</span>
          {output}
        </div>
        <div data-testid="start-audio-input">
          <span className="lab">{t('start.audio.input')}</span>
          {input}
        </div>
      </div>
      <button type="button" data-testid="start-audio-setup" onClick={onStudioSetup}>
        {t('setup.title')}
      </button>
      {asio && asioChoice ? (
        <div className="tipline" data-testid="start-asio">
          <span className="dot warn" />
          {t('start.audio.asio', { device: deviceName(asioChoice.output, list) })}
          <button type="button" data-testid="start-asio-use" onClick={() => onUse(asioChoice)}>
            {t('start.audio.useIt')}
          </button>
        </div>
      ) : macWaits ? (
        <div className="tipline" data-testid="start-mac">
          <span className="dot off" />
          {t('start.audio.mac')}
        </div>
      ) : null}
    </div>
  );
}

// What the audio row reads: engine.status, the device list, the device at connect, and the way to Studio Setup.
export interface StartAudioSources {
  readonly engineStatus: EngineStatusSource;
  readonly devices: DeviceListSource;
  readonly choice: { kept(): boolean | null; waiting(): DeviceSelection | null; subscribe(listener: () => void): () => void } | null;
  readonly platform: 'mac' | 'other';
  readonly onStudioSetup: () => void;
  readonly onUse: (choice: DeviceSelection) => void;
}

const NO_CHOICE = { kept: () => null, waiting: () => null, subscribe: () => () => undefined };

function StartAudio({ audio }: { readonly audio: StartAudioSources }) {
  useT();
  const status = useSyncExternalStore(audio.engineStatus.subscribe.bind(audio.engineStatus), () => audio.engineStatus.getSnapshot());
  const list = useSyncExternalStore(audio.devices.subscribe, audio.devices.getSnapshot);
  const choice = audio.choice ?? NO_CHOICE;
  const waiting = useSyncExternalStore(choice.subscribe.bind(choice), () => choice.waiting());
  return <StartAudioRow status={status} devices={list.devices} kept={choice.kept()} waiting={waiting} platform={audio.platform} onStudioSetup={audio.onStudioSetup} onUse={audio.onUse} />;
}

export function StartView({ project, audio }: { readonly project: ProjectController; readonly audio?: StartAudioSources | null }) {
  const t = useT();
  const can = useCapabilities();
  const view = useSyncExternalStore(project.subscribe, project.getSnapshot, project.getSnapshot);
  if (!view.shell || !view.startView) return null;
  const canOpen = can.has('session.open');
  return (
    <div className="start-view" data-region="start-view" data-testid="start-view" role="region" aria-label={t('start.label')}>
      <div className="start-panel">
        <h2>{t('start.title')}</h2>
        <div className="start-actions">
          {can.has('session.create') ? (
            <button type="button" className="start-primary" data-testid="start-new" disabled={view.busy} onClick={() => void project.newProject()}>
              {t('menu.newProject')}
            </button>
          ) : null}
          {canOpen ? (
            <button type="button" data-testid="start-open" disabled={view.busy} onClick={() => void project.open()}>
              {t('menu.open')}
            </button>
          ) : null}
        </div>
        {canOpen ? (
          <>
            <h3>{t('start.recent')}</h3>
            {view.recent.length > 0 ? (
              <ul className="start-recent">
                {view.recent.map((entry, i) => (
                  <li key={entry.path}>
                    <button type="button" data-testid={`start-recent-${i + 1}`} title={entry.path} disabled={view.busy} onClick={() => void project.openPath(entry.path)}>
                      <b {...ISOLATE}>{entry.name}</b>
                      <span className="start-path" {...ISOLATE}>{entry.path}</span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="start-empty">{t('start.noRecent')}</p>
            )}
          </>
        ) : null}
        {audio && studioSetupAvailable(can) ? <StartAudio audio={audio} /> : null}
        {view.error !== null ? (
          <p className="start-error" data-testid="start-error" role="alert">
            {view.error}
          </p>
        ) : null}
      </div>
    </div>
  );
}
