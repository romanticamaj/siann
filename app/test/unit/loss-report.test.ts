// What the disconnect banner says was lost (m5c-ui-feedback-window; UI
// redesign 11.1): built from what the window had at the loss. With nothing in
// flight every change is kept (a revision the window saw in session.changed or
// a command's result is durable, Protocol v0 item 11); an unanswered
// command.execute or an open gesture may be missing; a recording is kept up to
// the engine's last checkpoint; a running job did not finish. Never a revision
// number, in any locale.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { liveWitness, lossSentence, NOTHING_IN_FLIGHT, LossWatch, type LossWitness } from '../../src/renderer/model/loss-report';

const LOCALES = ['en', 'zh-Hant', 'zh-Hans'] as const;

test('nothing in flight: every change up to now is kept', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    assert.equal(lossSentence(NOTHING_IN_FLIGHT, t), t('banner.lost.kept'));
  }
  assert.equal(translator('en')('banner.lost.kept'), 'Every change up to now is kept; nothing is lost.');
});

test('an unanswered command.execute or an open gesture: the last change was not confirmed', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    const unconfirmed = t('banner.lost.unconfirmed');
    assert.equal(lossSentence({ ...NOTHING_IN_FLIGHT, commands: 1 }, t), unconfirmed);
    assert.equal(lossSentence({ ...NOTHING_IN_FLIGHT, gesture: true }, t), unconfirmed);
    assert.ok(!lossSentence({ ...NOTHING_IN_FLIGHT, commands: 2 }, t).includes(t('banner.lost.kept')), 'never "nothing is lost" then');
  }
});

test('recording: the take is kept to the last checkpoint and is offered when the engine is back', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    assert.equal(lossSentence({ ...NOTHING_IN_FLIGHT, recording: true }, t), t('banner.lost.recording'));
  }
  assert.match(translator('en')('banner.lost.recording'), /checkpoint/);
});

test('a running job did not finish', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    assert.equal(lossSentence({ ...NOTHING_IN_FLIGHT, jobs: 1 }, t), t('banner.lost.job'));
  }
});

test('several at once are said in one line, recording first; never a revision number', () => {
  const witness: LossWitness = { commands: 1, gesture: true, recording: true, jobs: 2 };
  for (const locale of LOCALES) {
    const t = translator(locale);
    const line = lossSentence(witness, t);
    assert.ok(line.startsWith(t('banner.lost.recording')));
    assert.ok(line.includes(t('banner.lost.unconfirmed')));
    assert.ok(line.includes(t('banner.lost.job')));
    for (const w of [witness, NOTHING_IN_FLIGHT]) assert.doesNotMatch(lossSentence(w, t), /\br\d+|\d{2,}|版本 \d|revision/i);
  }
});

test('the watch freezes what was in flight at the moment the connection was lost', () => {
  let live: LossWitness = { ...NOTHING_IN_FLIGHT, commands: 1 };
  const watch = new LossWatch(() => live);
  assert.equal(watch.atLoss(), null, 'nothing before a loss');
  watch.lost();
  live = NOTHING_IN_FLIGHT;
  assert.deepEqual(watch.atLoss(), { ...NOTHING_IN_FLIGHT, commands: 1 }, 'what the window had at the loss, not after');
  // A second notice of the same loss keeps the first witness.
  watch.lost();
  assert.equal(watch.atLoss()!.commands, 1);
  watch.back();
  assert.equal(watch.atLoss(), null);
});

// Fix round 2: the witness the window builds counts a running import as an
// unfinished job, beside a queued or running export.
test('liveWitness: an export queued or running and each file still importing are unfinished jobs', () => {
  const idle = { unanswered: 0, gestureActive: false, gestureOpenAtLoss: false, recording: false, committing: false, exportState: null, importing: 0, recovering: 0 };
  assert.deepEqual(liveWitness(idle), NOTHING_IN_FLIGHT);
  assert.equal(liveWitness({ ...idle, importing: 2 }).jobs, 2);
  assert.equal(liveWitness({ ...idle, exportState: 'running', importing: 1 }).jobs, 2);
  assert.equal(liveWitness({ ...idle, exportState: 'queued' }).jobs, 1);
  assert.equal(liveWitness({ ...idle, exportState: 'done' }).jobs, 0);
  assert.equal(liveWitness({ ...idle, unanswered: 3 }).commands, 3);
  assert.equal(liveWitness({ ...idle, gestureOpenAtLoss: true }).gesture, true);
  assert.equal(liveWitness({ ...idle, recording: true }).recording, true);
  const t = translator('en');
  assert.equal(lossSentence(liveWitness({ ...idle, importing: 1 }), t), t('banner.lost.job'));
});

// The landing: an accepted Keep of a pending take is a job until it ends
// (Protocol engine v0, "record.recover_take"), and takes being committed are
// still the recording's: an engine that dies while `committing` leaves them
// pending, offered when it is back (Protocol engine v0, "Recording").
test('liveWitness: an accepted Keep is an unfinished job; takes being committed count as the recording', () => {
  const idle = { unanswered: 0, gestureActive: false, gestureOpenAtLoss: false, recording: false, committing: false, exportState: null, importing: 0, recovering: 0 };
  assert.equal(liveWitness({ ...idle, recovering: 1 }).jobs, 1);
  assert.equal(liveWitness({ ...idle, exportState: 'running', importing: 1, recovering: 2 }).jobs, 4);
  assert.equal(liveWitness({ ...idle, committing: true }).recording, true);
  for (const locale of LOCALES) {
    const t = translator(locale);
    assert.equal(lossSentence(liveWitness({ ...idle, recovering: 1 }), t), t('banner.lost.job'));
    assert.equal(lossSentence(liveWitness({ ...idle, committing: true }), t), t('banner.lost.recording'));
  }
});
