// A LAN client's scope (m7-lan-mode; architecture spec, siann-protocol, M7
// amendments (m7-lan-mode), item 7; docs/schemas/protocol-lan-v0.md, Scopes):
// engine.capabilities on a LAN connection answers lan {clientId, scope}
// beside its other fields, and the renderer hides what that scope denies as
// it does for a reduced capabilities fixture: scopedCapabilities drops from
// `methods` every method the scope does not grant, so every gate that reads
// them renders nothing for it. The server's check is what holds; this only
// hides. The table is the engine's kLanScopes (lan_scopes.cpp), row by row:
// test/protocol-parity.test.js fails until the two agree. The dynamic rule
// (operate's transport.stop and transport.locate while a recording runs) is
// the server's alone: operate keeps both, and a refused one says why.

import type { Capabilities } from './capabilities';

export type LanScope = 'read_only' | 'operate' | 'approve';
export type LanRow = LanScope | 'host_path' | 'mcp_only';

export const LAN_SCOPE_ROWS: readonly (readonly [string, LanRow])[] = [
  ['session.inspect', 'read_only'],
  ['session.sync', 'read_only'],
  ['session.fetch', 'read_only'],
  ['engine.about', 'read_only'],
  ['engine.capabilities', 'read_only'],
  ['engine.status', 'read_only'],
  ['engine.devices', 'read_only'],
  ['engine.midi_inputs', 'read_only'],
  ['engine.input_meters', 'read_only'],
  ['command.list', 'read_only'],
  ['plan.status', 'read_only'],
  ['plan.list', 'read_only'],
  ['plan.preview', 'read_only'],
  ['job.status', 'read_only'],
  ['plugin.registry', 'read_only'],
  ['automation.arm_state', 'read_only'],
  ['agent.requests', 'read_only'],
  ['transport.play', 'operate'],
  ['transport.stop', 'operate'],
  ['transport.locate', 'operate'],
  ['transport.set_cycle', 'operate'],
  ['transport.set_click', 'operate'],
  ['transport.set_punch', 'operate'],
  ['transport.set_preroll', 'operate'],
  ['transport.set_count_in', 'operate'],
  ['audition.hear', 'operate'],
  ['audition.take', 'operate'],
  ['gesture.begin', 'operate'],
  ['gesture.update', 'operate'],
  ['gesture.hold', 'operate'],
  ['gesture.end', 'operate'],
  ['gesture.cancel', 'operate'],
  ['plan.submit', 'operate'],
  ['plan.reject', 'operate'],
  ['plan.propose', 'operate'],
  ['proposal.discard', 'operate'],
  ['meter.reset_loudness', 'operate'],
  ['plan.approve', 'approve'],
  ['plan.apply', 'approve'],
  ['plan.rollback', 'approve'],
  ['proposal.merge', 'approve'],
  ['audition.preview', 'approve'],
  ['command.execute', 'approve'],
  ['session.undo', 'approve'],
  ['session.redo', 'approve'],
  ['session.save', 'approve'],
  ['render.start', 'approve'],
  ['render.bounce', 'approve'],
  ['record.arm', 'approve'],
  ['transport.record', 'approve'],
  ['record.recover_take', 'approve'],
  ['plugin.instantiate', 'approve'],
  ['plugin.set_parameter', 'approve'],
  ['plugin.approve', 'approve'],
  ['engine.select_device', 'approve'],
  ['engine.select_midi_inputs', 'approve'],
  ['engine.set_main_output', 'approve'],
  ['engine.test_tone', 'approve'],
  ['automation.arm', 'approve'],
  ['agent.request', 'approve'],
  ['agent.cancel_request', 'approve'],
  ['lan.pairing_start', 'approve'],
  ['lan.pairing_cancel', 'approve'],
  ['lan.clients', 'approve'],
  ['lan.revoke', 'approve'],
  ['session.open', 'host_path'],
  ['session.create', 'host_path'],
  ['media.import', 'host_path'],
  ['plugin.open_editor', 'host_path'],
  ['plugin.close_editor', 'host_path'],
  ['engine.open_control_panel', 'host_path'],
  ['agent.next_request', 'mcp_only'],
  ['agent.answer_request', 'mcp_only'],
];

const ROWS = new Map<string, LanRow>(LAN_SCOPE_ROWS);
const RANK: Readonly<Record<LanScope, number>> = { read_only: 0, operate: 1, approve: 2 };

export function isLanScope(value: unknown): value is LanScope {
  return value === 'read_only' || value === 'operate' || value === 'approve';
}

// Whether a LAN credential of this scope may call the method, as
// lanScopeDenied (lan_scopes.cpp) answers it outside a recording.
export function lanScopeAllows(scope: LanScope, method: string): boolean {
  // A client revokes itself at any scope.
  if (method === 'lan.revoke') return true;
  const row = ROWS.get(method);
  // No row: denied below approve.
  if (row === undefined) return scope === 'approve';
  if (row === 'host_path' || row === 'mcp_only') return false;
  return RANK[scope] >= RANK[row];
}

// The capabilities with what a LAN connection's scope denies left out; a
// connection without lan (the loopback UI token) is unchanged, and a scope
// this renderer does not know grants nothing.
export function scopedCapabilities(capabilities: Capabilities): Capabilities {
  const lan = capabilities.lan as { scope?: unknown } | undefined;
  if (lan === undefined || lan === null || typeof lan !== 'object') return capabilities;
  const scope = lan.scope;
  const methods = Array.isArray(capabilities.methods) ? capabilities.methods : [];
  return { ...capabilities, methods: isLanScope(scope) ? methods.filter((method) => lanScopeAllows(scope, method)) : [] };
}
