// What About's Copy diagnostics puts on the clipboard (m5c-ui-feedback-window;
// UI redesign 11.1, "The status bar and About"; the mix-ai dialogs mockup):
// the rows the panel shows, a label and its value per line, then the engine's
// last lines. No token is ever part of it: the rows hold none, and anything
// in the last lines that looks like one (a bearer, a token field or argument)
// is taken out, here for what the panel draws and copies, and in the shell
// for the running engine's own token and MCP key (main/diagnostics-copy.ts).
// Framework-free.

export interface DiagnosticRow {
  readonly label: string;
  readonly value: string;
}

export const REDACTED = '[redacted]';

const BEARER = /(\bBearer\s+)[A-Za-z0-9._~+/=-]+/gi;
// A name that ends in "token" (a field, an argument, a query), then = or :, then the value.
const TOKEN_FIELD = /(token"?\s*[:=]\s*"?)[A-Za-z0-9._~+/=-]{8,}/gi;

export function scrubSecrets(text: string): string {
  return text.replace(BEARER, `$1${REDACTED}`).replace(TOKEN_FIELD, `$1${REDACTED}`);
}

// The rows that have a value, one per line, then the last lines after an empty line.
export function diagnosticsText(rows: readonly DiagnosticRow[], lastLines: string | null): string {
  const lines = rows.filter((row) => row.value !== '').map((row) => `${row.label}: ${row.value}`);
  const tail = lastLines ? `\n${lastLines.replace(/\s+$/, '')}\n` : '';
  return scrubSecrets(`${lines.join('\n')}\n${tail}`);
}
