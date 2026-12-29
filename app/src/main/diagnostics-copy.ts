// About's Copy diagnostics (m5c-ui-feedback-window; UI redesign 11.1, "The
// status bar and About"). The renderer's permission handlers refuse the
// clipboard (main.ts), so the window asks the shell, as it does for the MCP
// connection settings (agent-connection.ts): only the app's own page
// (fromApp) is answered, with true or false. The text is what the About panel
// shows; whatever it holds, the running engine's token and MCP key are taken
// out before the clipboard gets it.

export const DIAGNOSTICS_MAX = 64 * 1024;
const REDACTED = '[redacted]';

export function copyDiagnosticsHandler(deps: {
  readonly fromApp: (event: unknown) => boolean;
  readonly current: () => { readonly token: string; readonly mcpToken: string } | null;
  readonly writeText: (text: string) => void;
}): (event: unknown, text: unknown) => boolean {
  return (event, text) => {
    if (!deps.fromApp(event)) return false;
    if (typeof text !== 'string' || text === '' || text.length > DIAGNOSTICS_MAX) return false;
    const ready = deps.current();
    let clean = text;
    for (const secret of ready ? [ready.token, ready.mcpToken] : []) {
      if (typeof secret === 'string' && secret !== '') clean = clean.split(secret).join(REDACTED);
    }
    try {
      deps.writeText(clean);
      return true;
    } catch {
      return false;
    }
  };
}
