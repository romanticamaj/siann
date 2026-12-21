#!/usr/bin/env node
// The long recording run with a forced kill (m6b-hour-run): the one-hour 16-track
// criterion of the architecture spec, and its short runs in CI. Options, report and
// verdict: docs/schemas/long-record-report-v1.md; the maintainer's hour:
// docs/harness/runbook.md, "The M6b one-hour run". The code is in src/longrun/.
'use strict';

const { main } = require('../src/longrun/cli');

main(process.argv.slice(2)).then((code) => { process.exitCode = code; });
