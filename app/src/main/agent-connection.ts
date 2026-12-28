// The MCP connection settings the Plans tab copies (m5c-ui-plans; UI redesign
// 11.1, "No agent"; architecture spec, Protocol v0 launcher: decided by the
// maintainer, 2026-12-25). The engine's ready line gives the port and the
// MCP key (mcpToken), which stay in the main process: the renderer asks for
// the settings to be put on the system clipboard and hears back only whether
// that happened (true or false), never the text. The settings are an MCP
// client configuration for the engine's streamable HTTP endpoint
// (POST /v0/mcp, docs/schemas/protocol-mcp-v0.md) with the key as a bearer
// token.

export interface ConnectionSettings {
  readonly url: string;
  readonly headers: { readonly Authorization: string };
  // The text put on the clipboard: an MCP client configuration (JSON).
  readonly text: string;
}

// The settings for an engine's {port, mcpToken}, or null without an engine.
export function connectionSettings(ready: { readonly port: number; readonly mcpToken: string } | null | undefined): ConnectionSettings | null {
  if (!ready || !Number.isInteger(ready.port) || ready.port < 1 || ready.port > 65_535 || typeof ready.mcpToken !== 'string' || ready.mcpToken === '') return null;
  const url = `http://127.0.0.1:${ready.port}/v0/mcp`;
  const headers = { Authorization: `Bearer ${ready.mcpToken}` };
  const text = JSON.stringify({ mcpServers: { siann: { type: 'http', url, headers } } }, null, 2);
  return { url, headers, text };
}

// The IPC handler of siann:agent:copy-connection: only the app's own page
// (fromApp) gets the settings written, and the answer is a boolean.
export function copyConnectionHandler(deps: {
  readonly fromApp: (event: unknown) => boolean;
  readonly current: () => { readonly port: number; readonly mcpToken: string } | null;
  readonly writeText: (text: string) => void;
}): (event: unknown) => boolean {
  return (event) => {
    if (!deps.fromApp(event)) return false;
    const settings = connectionSettings(deps.current());
    if (!settings) return false;
    try {
      deps.writeText(settings.text);
      return true;
    } catch {
      return false;
    }
  };
}
