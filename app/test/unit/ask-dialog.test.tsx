// A question (m5c-ui-feedback-window; UI redesign 11.1, "What is asked"; the
// arrange report's section 12 and the mix-ai report's dialogs): asked only
// before what session.undo cannot take back. The markup is the shared
// dialog's (`dialog.dlg.ask`, h3, `.bd`, `.ft`, `.btn` with `.primary`,
// `.quiet`, `.danger`; m5c-ui-export): the title is the question, the body
// the consequence and whether it can be undone, the buttons verbs. The safe
// button is the default (it takes the focus); the button that cannot be
// undone carries data-unsafe, so Enter never presses it (dialog-keys.test.ts).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';

import { AskDialogView, safeIndex, type AskButton } from '../../src/renderer/shell/AskDialog';

const BUTTONS: AskButton[] = [
  { label: 'Remove from list', kind: 'quiet', start: true, run: () => undefined },
  { label: 'Cancel', kind: 'quiet', safe: true, run: () => undefined },
  { label: 'Replace', kind: 'danger', unsafe: true, run: () => undefined },
];

test('the question is dialog.dlg.ask: the title, the body, the hint and the verbs', () => {
  const html = renderToStaticMarkup(<AskDialogView testId="ask" title="Replace mix-1.wav?" body="The old file cannot be recovered." hint="This cannot be undone." buttons={BUTTONS} />);
  assert.match(html, /^<dialog class="dlg ask" data-testid="ask" role="alertdialog" aria-labelledby="ask-title" aria-describedby="ask-body">/);
  assert.ok(html.includes('<h3 id="ask-title">Replace mix-1.wav?</h3>'));
  assert.ok(html.includes('<div class="bd"><p id="ask-body">The old file cannot be recovered.</p><p class="hint">This cannot be undone.</p></div>'));
  assert.match(
    html,
    /<div class="ft"><button type="button" class="btn quiet" style="margin-right:auto" data-testid="ask-0">Remove from list<\/button><button type="button" class="btn quiet" data-testid="ask-1" data-default="true">Cancel<\/button><button type="button" class="btn danger" data-testid="ask-2" data-unsafe="true">Replace<\/button><\/div><\/dialog>$/,
  );
});

test('the safe button is the default: the one marked safe, else the primary one, else the first', () => {
  assert.equal(safeIndex(BUTTONS), 1);
  assert.equal(safeIndex([{ label: 'Stop and close', kind: 'plain', unsafe: true, run: () => undefined }, { label: 'Keep recording', kind: 'primary', run: () => undefined }]), 1);
  assert.equal(safeIndex([{ label: 'A', kind: 'plain', run: () => undefined }]), 0);
});

test('a body may be absent, and a body of nodes is kept', () => {
  const html = renderToStaticMarkup(<AskDialogView testId="q" title="T" body={<>Vox Lead has recorded <b className="mono">0:42</b>.</>} buttons={BUTTONS.slice(1)} />);
  assert.ok(html.includes('<p id="q-body">Vox Lead has recorded <b class="mono">0:42</b>.</p>'));
  assert.ok(!html.includes('class="hint"'));
});
