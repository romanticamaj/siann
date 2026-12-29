// The LAN scope table (docs/schemas/protocol-lan-v0.md, Scopes): one row per
// method of kMethods. protocol_parity_test fails for a method without a row, and
// test/protocol-parity.test.js holds this table against the doc's, so a new
// method's scope is a choice, never a default.

#include <string>

#include "lan_internal.hpp"

namespace siann::protocol::detail {

namespace {

const std::vector<LanScopeEntry> kLanScopes = {
    // read_only: queries, replication, events, meters and peaks.
    {"session.inspect", LanRow::read_only},
    {"session.sync", LanRow::read_only},
    {"session.fetch", LanRow::read_only},
    {"engine.about", LanRow::read_only},
    {"engine.capabilities", LanRow::read_only},
    {"engine.status", LanRow::read_only},
    {"engine.devices", LanRow::read_only},
    {"engine.midi_inputs", LanRow::read_only},
    {"engine.input_meters", LanRow::read_only},
    {"command.list", LanRow::read_only},
    {"plan.status", LanRow::read_only},
    {"plan.list", LanRow::read_only},
    {"plan.preview", LanRow::read_only},
    {"job.status", LanRow::read_only},
    {"plugin.registry", LanRow::read_only},
    {"automation.arm_state", LanRow::read_only},
    {"agent.requests", LanRow::read_only},
    // operate: the remote control.
    {"transport.play", LanRow::operate},
    {"transport.stop", LanRow::operate},
    {"transport.locate", LanRow::operate},
    {"transport.set_cycle", LanRow::operate},
    {"transport.set_click", LanRow::operate},
    {"transport.set_punch", LanRow::operate},
    {"transport.set_preroll", LanRow::operate},
    {"transport.set_count_in", LanRow::operate},
    {"audition.hear", LanRow::operate},
    {"audition.take", LanRow::operate},
    {"gesture.begin", LanRow::operate},
    {"gesture.update", LanRow::operate},
    {"gesture.hold", LanRow::operate},
    {"gesture.end", LanRow::operate},
    {"gesture.cancel", LanRow::operate},
    {"plan.submit", LanRow::operate},
    {"plan.reject", LanRow::operate},
    {"plan.propose", LanRow::operate},
    {"proposal.discard", LanRow::operate},
    {"meter.reset_loudness", LanRow::operate},
    // approve: everything that decides for the session.
    {"plan.approve", LanRow::approve},
    {"plan.apply", LanRow::approve},
    {"plan.rollback", LanRow::approve},
    {"proposal.merge", LanRow::approve},
    {"audition.preview", LanRow::approve},
    {"command.execute", LanRow::approve},
    {"session.undo", LanRow::approve},
    {"session.redo", LanRow::approve},
    {"session.save", LanRow::approve},
    {"render.start", LanRow::approve},
    {"render.bounce", LanRow::approve},
    {"record.arm", LanRow::approve},
    {"transport.record", LanRow::approve},
    {"record.recover_take", LanRow::approve},
    {"plugin.instantiate", LanRow::approve},
    {"plugin.set_parameter", LanRow::approve},
    {"plugin.approve", LanRow::approve},
    {"engine.select_device", LanRow::approve},
    {"engine.select_midi_inputs", LanRow::approve},
    {"engine.set_main_output", LanRow::approve},
    {"engine.test_tone", LanRow::approve},
    {"automation.arm", LanRow::approve},
    {"agent.request", LanRow::approve},
    {"agent.cancel_request", LanRow::approve},
    {"lan.pairing_start", LanRow::approve},
    {"lan.pairing_cancel", LanRow::approve},
    {"lan.clients", LanRow::approve},
    {"lan.revoke", LanRow::approve},
    // Host-path methods: a path on the engine's machine or a window on its desktop.
    {"session.open", LanRow::host_path},
    {"session.create", LanRow::host_path},
    {"media.import", LanRow::host_path},
    {"plugin.open_editor", LanRow::host_path},
    {"plugin.close_editor", LanRow::host_path},
    {"engine.open_control_panel", LanRow::host_path},
    // The agent's side of an agent request: the MCP credential's only.
    {"agent.next_request", LanRow::mcp_only},
    {"agent.answer_request", LanRow::mcp_only},
};

int rank(LanScope scope) noexcept {
    switch (scope) {
        case LanScope::read_only: return 0;
        case LanScope::operate: return 1;
        case LanScope::approve: return 2;
    }
    return 0;
}

}  // namespace

const std::vector<LanScopeEntry>& lanScopeTable() {
    return kLanScopes;
}

std::optional<LanRow> lanRowOf(std::string_view method) {
    for (const LanScopeEntry& entry : kLanScopes) {
        if (entry.method == method) {
            return entry.row;
        }
    }
    return std::nullopt;
}

std::string_view lanRowName(LanRow row) noexcept {
    switch (row) {
        case LanRow::read_only: return "read_only";
        case LanRow::operate: return "operate";
        case LanRow::approve: return "approve";
        case LanRow::host_path: return "host_path";
        case LanRow::mcp_only: return "mcp_only";
    }
    return "approve";
}

bool lanClientMethod(std::string_view method) noexcept {
    return method == "lan.pairing_start" || method == "lan.pairing_cancel" || method == "lan.clients" ||
           method == "lan.revoke";
}

std::optional<std::string> lanScopeDenied(LanScope scope, std::string_view method, bool recording) {
    const std::string name(method);
    // A client revokes itself at any scope; lan.revoke checks the clientId.
    if (method == "lan.revoke") {
        return std::nullopt;
    }
    const std::optional<LanRow> row = lanRowOf(method);
    if (!row) {
        // No row: denied below approve (a method without a row fails
        // protocol_parity_test, so this is a safety net only).
        if (scope == LanScope::approve) {
            return std::nullopt;
        }
        return name + " needs the approve scope";
    }
    switch (*row) {
        case LanRow::host_path:
            return name + " takes a path or a window on the engine's machine: no LAN client calls it";
        case LanRow::mcp_only:
            return name + " is an agent's: the MCP credential only";
        case LanRow::read_only:
            return std::nullopt;
        case LanRow::operate:
            if (rank(scope) < rank(LanScope::operate)) {
                return name + " needs the operate scope";
            }
            // operate cannot start a recording, so it cannot end one: stop and
            // locate end a running recording and commit it (Protocol v0 item 28).
            if (scope == LanScope::operate && recording &&
                (method == "transport.stop" || method == "transport.locate")) {
                return name + " ends the running recording and needs the approve scope";
            }
            return std::nullopt;
        case LanRow::approve:
            if (rank(scope) < rank(LanScope::approve)) {
                return name + " needs the approve scope";
            }
            return std::nullopt;
    }
    return name + " needs the approve scope";
}

}  // namespace siann::protocol::detail
