// Rename Project (m5c-ui-export; UI redesign 11.1): one command.execute
// [session.rename] on the head, a refusal explained in the dialog, nothing
// sent while a proposal is heard (the edit guard, 4.5 C5), and the dialog in
// the accepted design's chrome.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import type { Locale } from '../../src/renderer/i18n/locale';
import { translator } from '../../src/renderer/i18n/t';
import { CommandRegistry } from '../../src/renderer/keys/commands';
import { capabilitySelector } from '../../src/renderer/model/capabilities';
import { RenameController, type RenameView } from '../../src/renderer/model/rename';
import { ProtocolError } from '../../src/renderer/model/session-client';
import { RenameDialogView } from '../../src/renderer/shell/RenameDialog';
import { sampleSnapshot } from './support/timeline';

const t = translator('en');

function setUp(refusal?: Error) {
  const sent: Array<{ commands: readonly unknown[]; expectedRevision: string | undefined }> = [];
  let heard = false;
  const controller = new RenameController({
    execute: async (commands, expectedRevision) => {
      sent.push({ commands, expectedRevision });
      if (refusal) throw refusal;
      return {};
    },
    snapshot: () => sampleSnapshot(),
    blocked: () => heard,
    projectOpen: () => true,
  });
  return { controller, sent, hear: () => (heard = true) };
}

function rendered(view: RenameView, locale: Locale, guard: string | null = null): string {
  const nothing = () => undefined;
  return renderToStaticMarkup(<RenameDialogView view={view} guard={guard} locale={locale} t={translator(locale)} onName={nothing} onConfirm={nothing} onCancel={nothing} />);
}

test('it opens on the session\'s name and sends one session.rename on the head', async () => {
  const { controller, sent } = setUp();
  controller.open();
  assert.equal(controller.getSnapshot().name, 'Song');
  controller.setName('  夜車  ');
  await controller.confirm();
  assert.deepEqual(sent, [{ commands: [{ op: 'session.rename', name: '夜車' }], expectedRevision: 'r7' }]);
  assert.equal(controller.getSnapshot().open, false);
});

test('the same name closes and sends nothing; an empty one does neither', async () => {
  const { controller, sent } = setUp();
  controller.open();
  controller.setName('   ');
  await controller.confirm();
  assert.equal(controller.getSnapshot().open, true);
  controller.setName('Song');
  await controller.confirm();
  assert.equal(controller.getSnapshot().open, false);
  assert.deepEqual(sent, []);
});

test('a refusal keeps the dialog open with the engine\'s code', async () => {
  const { controller } = setUp(new ProtocolError('invalid_name', 'a name cannot hold a control character'));
  controller.open();
  controller.setName('Night\u202e');
  await controller.confirm();
  const view = controller.getSnapshot();
  assert.equal(view.open, true);
  assert.deepEqual(view.error, { code: 'invalid_name', message: 'a name cannot hold a control character' });
  assert.ok(rendered(view, 'en').includes('invalid_name: a name cannot hold a control character'));
  assert.ok(rendered(view, 'zh-Hant').includes(translator('zh-Hant')('error.invalid_name')));
  controller.setName('Night');
  assert.equal(controller.getSnapshot().error, null);
});

test('while a proposal is heard nothing is sent and the dialog gives the guard\'s reason', async () => {
  const { controller, sent, hear } = setUp();
  controller.open();
  controller.setName('Night');
  hear();
  await controller.confirm();
  assert.deepEqual(sent, []);
  const html = rendered(controller.getSnapshot(), 'en', t('guard.structural'));
  assert.ok(html.includes(t('guard.structural')));
  assert.match(html, /<button[^>]*class="btn primary"[^>]*disabled=""/);
});

test('the Enter that confirms Chinese text does not rename, and the Escape that cancels it does not close', () => {
  const did: string[] = [];
  const nothing = () => undefined;
  const element = RenameDialogView({ view: { open: true, name: '夜車', busy: false, error: null }, guard: null, locale: 'zh-Hant', t: translator('zh-Hant'), onName: nothing, onConfirm: () => did.push('confirm'), onCancel: () => did.push('cancel') });
  const press = (key: string, isComposing: boolean) => element.props.onKeyDown({ key, target: { tagName: 'INPUT' }, nativeEvent: { isComposing }, stopPropagation: nothing, preventDefault: nothing });
  press('Enter', true);
  press('Escape', true);
  assert.deepEqual(did, []);
  press('Enter', false);
  press('Escape', false);
  assert.deepEqual(did, ['confirm', 'cancel']);
});

test('the command needs session.rename, a project and no heard proposal', () => {
  const { controller, hear } = setUp();
  const commands = new CommandRegistry();
  let list = ['session.rename'];
  controller.bind(commands, () => capabilitySelector({ methods: ['command.execute'], commands: list }));
  assert.equal(commands.run('window', 'project.rename'), true);
  assert.equal(controller.getSnapshot().open, true);
  controller.cancel();
  assert.equal(controller.getSnapshot().open, false);
  list = [];
  assert.equal(commands.run('window', 'project.rename'), false);
  list = ['session.rename'];
  hear();
  assert.equal(commands.run('window', 'project.rename'), false);
});
