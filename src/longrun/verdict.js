'use strict';

// The verdict of a long recording run (m6b-hour-run; docs/schemas/
// long-record-report-v1.md): a pure function of the report. The numbers are the
// criterion's ("Production-level criteria" in the architecture spec) and no option
// of the script reaches them.

const REQUIRED_TAKES = 16;
const MAX_LOST_SECONDS = 1;

function takeReason(take, stopped) {
  const name = `take ${take.takeId} (track ${take.trackId})`;
  const { capturedAtKill: captured, recovered, sampleRate } = take;
  if (![captured, recovered, sampleRate].every(Number.isFinite) || sampleRate <= 0) {
    return `${name} has no frame counts${take.error ? `: ${take.error}` : ''}`;
  }
  if (stopped) {
    return recovered === captured ? null : `${name} has clips of ${recovered} frames, recorded ${captured}`;
  }
  const lost = Math.max(0, captured - recovered);
  return lost <= MAX_LOST_SECONDS * sampleRate
    ? null
    : `${name} lost ${lost} frames (${(lost / sampleRate).toFixed(3)} s), more than ${MAX_LOST_SECONDS} s`;
}

// {pass, reasons}: every fault is a reason, and no reason is a pass.
function verdict(report) {
  const reasons = [];
  const takes = report.takes || [];
  const acknowledged = report.acknowledged || [];
  const stopped = report.mode === 'stop';

  if (report.error) reasons.push(`the run did not finish: ${report.error.code}: ${report.error.message}`);

  if (takes.length !== REQUIRED_TAKES) {
    const ended = takes.filter((take) => take.endedBy && take.endedBy !== 'stop')
      .map((take) => `${take.takeId} on ${take.trackId} ended by ${take.endedBy}`);
    reasons.push(`${takes.length} takes, not ${REQUIRED_TAKES}${ended.length ? `: ${ended.join(', ')}` : ''}`);
  } else {
    const tracks = new Set(takes.map((take) => take.trackId)).size;
    if (tracks !== REQUIRED_TAKES) reasons.push(`${tracks} tracks with a take, not ${REQUIRED_TAKES}`);
  }
  if (stopped && report.pendingTakes !== 0) {
    reasons.push(`${report.pendingTakes} takes are still pending after the recording was stopped`);
  }
  for (const take of takes) {
    const reason = takeReason(take, stopped);
    if (reason) reasons.push(reason);
    if (take.readable !== true) {
      reasons.push(`take ${take.takeId} (track ${take.trackId}) is not readable to its last frame`
        + `${take.error ? `: ${take.error}` : ''}`);
    }
  }

  if (acknowledged.length === 0) reasons.push('no acknowledged revision to check');
  for (const revision of acknowledged) {
    if (report.error && revision.found === null) continue; // the run ended before it looked
    if (revision.found !== true) reasons.push(`acknowledged revision ${revision.id} (${revision.kind}) is not in main's history`);
  }
  return { pass: reasons.length === 0, reasons };
}

module.exports = { MAX_LOST_SECONDS, REQUIRED_TAKES, verdict };
