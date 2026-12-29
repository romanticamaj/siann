// The close question while recording (m5c-ui-feedback-window; UI redesign
// 11.1, "What is asked"), as the arrange mockup's dialogs draw it: the body
// names the track that records and, in b.mono, how long it has recorded;
// Keep recording, the primary button, comes first and is the default and
// Escape's answer; the other button stops the recording, waits for its take,
// then goes on.

import { useSyncExternalStore } from 'react';

import { useT } from '../i18n/t';
import { closeQuestionWords, type LeaveQuestion, type Recorded } from '../model/close-question';
import { AskDialog } from './AskDialog';

// What records now (model/close-question.ts RecordedWatch).
export interface RecordedSource {
  getSnapshot(): Recorded | null;
  subscribe(listener: () => void): () => void;
}

const NOTHING_NAMED: RecordedSource = { getSnapshot: () => null, subscribe: () => () => undefined };

export function LeaveDialog({ question, recorded = NOTHING_NAMED }: { readonly question: LeaveQuestion; readonly recorded?: RecordedSource }) {
  const t = useT();
  const action = useSyncExternalStore(question.subscribe, question.getSnapshot, question.getSnapshot);
  const now = useSyncExternalStore(recorded.subscribe, recorded.getSnapshot, recorded.getSnapshot);
  if (action === null) return null;
  const words = closeQuestionWords(action, t, now);
  return (
    <AskDialog
      open
      testId="leave-dialog"
      title={words.title}
      body={
        words.time ? (
          <>
            {words.time.before}
            <b className="mono">{words.time.value}</b>
            {words.time.after}
          </>
        ) : (
          words.body
        )
      }
      buttons={[
        { id: 'keep', label: words.keep, kind: 'primary', safe: true, run: () => question.answer('keep') },
        { id: 'stop', label: words.stop, kind: 'plain', unsafe: true, run: () => question.answer('stop') },
      ]}
    />
  );
}
