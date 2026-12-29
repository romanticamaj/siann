// The close question while recording (m5c-ui-feedback-window; UI redesign
// 11.1, "What is asked"): Keep recording is the default and Escape's answer;
// the other button stops the recording, waits for its take, then goes on.

import { useSyncExternalStore } from 'react';

import { useT } from '../i18n/t';
import { closeQuestionWords, type LeaveQuestion } from '../model/close-question';
import { AskDialog } from './AskDialog';

export function LeaveDialog({ question }: { readonly question: LeaveQuestion }) {
  const t = useT();
  const action = useSyncExternalStore(question.subscribe, question.getSnapshot, question.getSnapshot);
  if (action === null) return null;
  const words = closeQuestionWords(action, t);
  return (
    <AskDialog
      open
      testId="leave-dialog"
      title={words.title}
      body={words.body}
      buttons={[
        { label: words.stop, kind: 'plain', unsafe: true, run: () => question.answer('stop') },
        { label: words.keep, kind: 'primary', safe: true, run: () => question.answer('keep') },
      ]}
    />
  );
}
