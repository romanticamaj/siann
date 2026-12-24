// The start view's new project form (m5c-ui-start-projects; UI redesign 11.1,
// the form; architecture spec, "Frontend"): the name the shell checked (its
// target: the path it made, whether something exists there, the first free
// name, or the reason a folder cannot carry the name), the tempo in
// parseTempo's range shown as 120.00, when Create is enabled, the words of a
// refusal, and the requests a create sends: session.create {path, name};
// then, only when the tempo is not 120 and the engine lists the command, one
// command.execute of session.set_tempo on the create's revision; then
// session.save.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { translator } from '../../src/renderer/i18n/t';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import { createRefusal, createRequest, formCheck, formatFormTempo, reasonLine, SAVE_REQUEST, tempoRequest, type NewTarget } from '../../src/renderer/model/new-project';
import { ProtocolError } from '../../src/renderer/model/session-client';

const FREE: NewTarget = { folder: '/music', path: '/music/Song.siann', exists: false, free: 'Song', reason: null };
const TAKEN: NewTarget = { folder: '/music', path: '/music/Song.siann', exists: true, free: 'Song 2', reason: null };
const BAD: NewTarget = { folder: '/music', path: null, exists: false, free: null, reason: 'character' };
const WITH_TEMPO = capabilitySelector({ methods: ['session.create', 'command.execute', 'session.save'], commands: ['session.set_tempo'] });
const NO_TEMPO = capabilitySelector({ methods: ['session.create', 'command.execute', 'session.save'], commands: [] });

test('the tempo field reads 120.00 and takes parseTempo\'s range', () => {
  assert.equal(formatFormTempo(120_000), '120.00');
  assert.equal(formatFormTempo(96_500), '96.50');
  const check = (tempoText: string) => formCheck({ name: 'Song', tempoText, target: FREE, withTempo: true });
  assert.equal(check('120.00').milliBpm, 120_000);
  assert.equal(check(' 96 ').milliBpm, 96_000);
  assert.equal(check('999.99').milliBpm, 999_990);
  for (const bad of ['', '0.5', '1000', 'fast', '12.345']) {
    assert.equal(check(bad).tempoBad, true, bad);
    assert.equal(check(bad).create, false, bad);
  }
  // Without the command the field is absent: the tempo is 120 and never bad.
  const absent = formCheck({ name: 'Song', tempoText: 'fast', target: FREE, withTempo: false });
  assert.deepEqual([absent.milliBpm, absent.tempoBad, absent.create], [120_000, false, true]);
});

test('Create is enabled for a free name the shell checked, and not for a clash, a refused name or an unchecked one', () => {
  assert.deepEqual(formCheck({ name: 'Song', tempoText: '120.00', target: FREE, withTempo: true }), { create: true, clash: null, reason: null, milliBpm: 120_000, tempoBad: false });
  // An existing name: the clash line names the shell's free name, and Create is disabled.
  assert.deepEqual(formCheck({ name: 'Song', tempoText: '120.00', target: TAKEN, withTempo: true }), { create: false, clash: 'Song 2', reason: null, milliBpm: 120_000, tempoBad: false });
  assert.deepEqual(formCheck({ name: 'a/b', tempoText: '120.00', target: BAD, withTempo: true }), { create: false, clash: null, reason: 'character', milliBpm: 120_000, tempoBad: false });
  // No answer from the shell for this name yet.
  assert.equal(formCheck({ name: 'Song', tempoText: '120.00', target: null, withTempo: true }).create, false);
  // While a create runs.
  assert.equal(formCheck({ name: 'Song', tempoText: '120.00', target: FREE, withTempo: true, busy: true }).create, false);
});

test('each refused name has its reason in words in the three catalogs', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    for (const reason of ['empty', 'long', 'control', 'character', 'trailing', 'device'] as const) {
      assert.equal(reasonLine(t, reason), t(`start.reason.${reason}`), `${locale} ${reason}`);
      assert.ok(reasonLine(t, reason).length > 0);
    }
  }
  assert.equal(reasonLine(translator('en'), 'character'), 'A folder name cannot contain < > : " / \\ | ? *');
});

test('the requests of a create: session.create {path, name}; set_tempo only when not 120 and listed, on the create\'s revision; then session.save', () => {
  assert.deepEqual(createRequest('/music/Song.siann', 'Song'), { method: 'session.create', params: { path: '/music/Song.siann', name: 'Song' } });
  assert.deepEqual(tempoRequest(96_000, 'r1', WITH_TEMPO), {
    method: 'command.execute',
    params: { commands: [{ op: 'session.set_tempo', tempo: [{ ticks: '0', milliBpm: 96_000 }] }] },
    expectedRevision: 'r1',
  });
  assert.equal(tempoRequest(120_000, 'r1', WITH_TEMPO), null, '120 is the new session\'s tempo');
  assert.equal(tempoRequest(96_000, 'r1', NO_TEMPO), null, 'the engine does not list the command');
  assert.deepEqual(SAVE_REQUEST, { method: 'session.save', params: {} });
});

test('a refusal of the engine is said by its catalog sentence without the code; another code keeps the engine\'s line', () => {
  for (const locale of ['en', 'zh-Hant', 'zh-Hans'] as const) {
    const t = translator(locale);
    for (const code of ['already_exists', 'not_found', 'session_locked', 'invalid_name'] as const) {
      const line = createRefusal(new ProtocolError(code, 'engine text'), locale);
      assert.equal(line, t(`start.refused.${code}`), `${locale} ${code}`);
      assert.ok(!line.includes(code) && !line.includes('engine text'), line);
    }
    assert.ok(createRefusal(new ProtocolError('io_error', 'disk full'), locale).startsWith('io_error'), locale);
  }
});
