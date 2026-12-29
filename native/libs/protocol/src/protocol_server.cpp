#include "siann/protocol/protocol_server.hpp"

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <limits>
#include <condition_variable>
#include <cstdint>
#include <ctime>
#include <deque>
#include <exception>
#include <filesystem>
#include <initializer_list>
#include <iostream>
#include <map>
#include <mutex>
#include <optional>
#include <string_view>
#include <random>
#include <set>
#include <thread>
#include <type_traits>
#include <unordered_map>
#include <utility>
#include <vector>

#include "agent_registry.hpp"
#include "agent_requests.hpp"
#include "jobs.hpp"
#include "lan_internal.hpp"
#include "mcp_adapter.hpp"
#include "request_inbox.hpp"
#include "siann/protocol/about.hpp"
#include "siann/protocol/read_model.hpp"
#include "siann/command/automation_pass.hpp"
#include "siann/command/command.hpp"
#include "siann/command/plan.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/merkle.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/host/precision.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/media/peaks.hpp"
#include "siann/model/display_text.hpp"
#include "siann/session/journal.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/takes.hpp"

namespace siann::protocol {

namespace {

using json::Array;
using json::decimal;
using json::Object;
using json::Value;

// WebSocket close code 1008: policy violation (RFC 6455, section 7.4.1).
constexpr int kClosePolicy = 1008;

std::string randomHex(std::size_t bytes) {
    static constexpr char kDigits[] = "0123456789abcdef";
    std::random_device device;
    std::uniform_int_distribution<unsigned> byte(0, 255);
    std::string out;
    out.reserve(bytes * 2);
    for (std::size_t i = 0; i < bytes; ++i) {
        const unsigned b = byte(device);
        out.push_back(kDigits[b >> 4]);
        out.push_back(kDigits[b & 0xF]);
    }
    return out;
}

// A second 32-byte secret that differs from `other`.
std::string distinctHex(const std::string& other) {
    std::string out = randomHex(32);
    while (out == other) {
        out = randomHex(32);
    }
    return out;
}

// Compares secrets without an early exit on the first differing byte.
bool sameSecret(std::string_view a, std::string_view b) noexcept {
    if (a.size() != b.size()) {
        return false;
    }
    unsigned char diff = 0;
    for (std::size_t i = 0; i < a.size(); ++i) {
        diff = static_cast<unsigned char>(diff | (static_cast<unsigned char>(a[i]) ^ static_cast<unsigned char>(b[i])));
    }
    return diff == 0;
}

std::string nowUtc() {
    const std::time_t t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
    std::tm tm{};
#if defined(_WIN32)
    gmtime_s(&tm, &t);
#else
    gmtime_r(&t, &tm);
#endif
    char buffer[32];
    std::strftime(buffer, sizeof(buffer), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buffer;
}

const Value* stringMember(const Value& object, std::string_view key) {
    const Value* member = object.find(key);
    return member != nullptr && member->kind() == Value::Kind::string ? member : nullptr;
}

// Length of the well-formed UTF-8 sequence at text[pos] (RFC 3629: no
// overlong forms, no surrogates, nothing above U+10FFFF), or 0.
std::size_t utf8Length(std::string_view text, std::size_t pos) noexcept {
    const auto byte = [&](std::size_t i) { return static_cast<unsigned char>(text[pos + i]); };
    const unsigned char first = byte(0);
    if (first < 0x80) {
        return 1;
    }
    std::size_t length = 0;
    unsigned char low = 0x80;
    unsigned char high = 0xBF;
    if (first >= 0xC2 && first <= 0xDF) {
        length = 2;
    } else if (first >= 0xE0 && first <= 0xEF) {
        length = 3;
        low = first == 0xE0 ? 0xA0 : 0x80;
        high = first == 0xED ? 0x9F : 0xBF;
    } else if (first >= 0xF0 && first <= 0xF4) {
        length = 4;
        low = first == 0xF0 ? 0x90 : 0x80;
        high = first == 0xF4 ? 0x8F : 0xBF;
    } else {
        return 0;
    }
    if (pos + length > text.size() || byte(1) < low || byte(1) > high) {
        return 0;
    }
    for (std::size_t i = 2; i < length; ++i) {
        if (byte(i) < 0x80 || byte(i) > 0xBF) {
            return 0;
        }
    }
    return length;
}

// Messages can carry bytes that are not UTF-8 (an exception's what() with a
// Windows path in the ANSI code page); canonical JSON would throw on them.
// Each offending byte becomes U+FFFD.
std::string validUtf8(std::string_view text) {
    std::string out;
    out.reserve(text.size());
    std::size_t pos = 0;
    while (pos < text.size()) {
        const std::size_t length = utf8Length(text, pos);
        if (length == 0) {
            out += "\xEF\xBF\xBD";
            ++pos;
        } else {
            out.append(text.substr(pos, length));
            pos += length;
        }
    }
    return out;
}

// {code, message, step?, data?}; data carries the structured details of
// plan_stale, rollback_conflict, branch_conflict, audition_budget_exceeded and
// audition_step_dependency.
Value errorValue(const std::string& code, const std::string& message, std::optional<std::size_t> step = {},
                 std::optional<Value> data = {}) {
    Object error{{"code", Value(validUtf8(code))}, {"message", Value(validUtf8(message))}};
    if (step) {
        error.emplace_back("step", Value(static_cast<double>(*step)));
    }
    if (data) {
        error.emplace_back("data", std::move(*data));
    }
    return Value(std::move(error));
}

std::string failure(Value requestId, const std::string& code, const std::string& message,
                    std::optional<std::size_t> step = {}, std::optional<Value> data = {}) {
    return jcs::canonicalize(Value(Object{{"requestId", std::move(requestId)},
                                          {"ok", Value(false)},
                                          {"error", errorValue(code, message, step, std::move(data))}}));
}

std::string success(const std::string& requestId, Value result) {
    return jcs::canonicalize(
        Value(Object{{"requestId", Value(requestId)}, {"ok", Value(true)}, {"result", std::move(result)}}));
}

Value revisionJson(const command::Revision& revision) {
    Array diff;
    for (const auto& entry : revision.diff) {
        diff.push_back(Value(std::string(model::entityTypeName(entry.entity.type)) + ":" + entry.entity.id));
    }
    Object out = session::envelopeToJson(revision.envelope).asObject();
    out.emplace_back("diff", Value(std::move(diff)));
    if (revision.target) {
        out.emplace_back("target", Value(*revision.target));
    }
    return Value(std::move(out));
}

HttpResponse jsonResponse(int status, std::string body) {
    return HttpResponse{status, "application/json", std::move(body), {}};
}

std::string httpError(const std::string& code, const std::string& message) {
    return jcs::canonicalize(Value(Object{{"ok", Value(false)}, {"error", errorValue(code, message)}}));
}

// A LAN connection's credential, from its auth frame (m7-lan-mode): the paired
// client, its paired name and its scope. Never read from a request.
struct LanCredential {
    std::string clientId;
    std::string name;
    LanScope scope = LanScope::read_only;
};

struct Pending {
    ConnectionId connection = 0;
    std::string requestId;
    std::string sessionId;  // the session the request named
    std::string method;
    Value params;
    std::optional<std::string> expectedRevision;  // checked against the head before the method runs
    // MCP: receives the response text instead of a connection.
    std::function<void(const std::string&)> done;
    // MCP: the scope of the credential the request came with (mcpToken
    // carries ServerOptions::mcpScope). Empty: the UI (token), unscoped.
    std::optional<McpScope> scope;
    // Not a request: the connection closed. The command thread ends its
    // gestures after the requests it queued before the close.
    bool closed = false;
    // m5b-engine-plan-metadata, set by the server, never from the request: the
    // client's sanitised name (the UI's auth frame client.name, the MCP
    // session's clientInfo.name) for the actor of a plan it submits, and for an
    // MCP tool call its agent and the tool's name (the agent's lastAction).
    std::string clientName{};
    std::string agentId{};
    std::string tool{};
    // m7-lan-mode: set for a request on a LAN connection (the credential it
    // authenticated with); the scope table checks it.
    std::optional<LanCredential> lan{};
};

// The idempotency cache's key (Protocol v0 item 5, m7-lan-mode): the credential,
// then the requestId. Another credential repeating a requestId is a new request.
std::string cacheKey(const Pending& request) {
    if (request.lan) {
        return "lan:" + request.lan->clientId + "\n" + request.requestId;
    }
    return std::string(request.scope ? "mcp" : "ui") + "\n" + request.requestId;
}

// An open fader gesture (Protocol v0 item 24): who holds it and since when it
// was last renewed. Command thread only.
struct Lease {
    ConnectionId owner = 0;
    GestureTarget target;
    double startValue = 0.0;
    std::chrono::steady_clock::time_point renewed{};
};

std::string leaseKey(const GestureTarget& target) {
    return target.ref() + "/" + target.param;
}

Value targetJson(const GestureTarget& target) {
    return Value(Object{{"ref", Value(target.ref())}, {"param", Value(target.param)}});
}

// {target: {ref: "track:<id>", param}}, {target: {ref: "master:master",
// param: "gain"}} (m5b-engine-master), {target: {ref: "bus:<id>", param:
// "gain"}} or {target: {ref: "send:<id>", param: "level"}}
// (m5b-engine-buses-sends). Throws ProtocolError invalid_params.
GestureTarget requireTarget(const Value& params, std::string_view method) {
    const Value* target = params.find("target");
    if (target == nullptr || target->kind() != Value::Kind::object) {
        throw ProtocolError("invalid_params", std::string(method) + " needs a target object {ref, param}");
    }
    const Value* ref = stringMember(*target, "ref");
    const std::optional<model::EntityRef> parsed = ref != nullptr ? parseRef(ref->asString()) : std::nullopt;
    const bool isMaster = parsed && parsed->type == model::EntityType::master && parsed->id == model::kMasterId;
    const bool isMix = parsed && (parsed->type == model::EntityType::bus || parsed->type == model::EntityType::send) &&
                       hash::isValidEntityId(parsed->id);
    if (!parsed || (parsed->type != model::EntityType::track && !isMaster && !isMix)) {
        throw ProtocolError("invalid_params", std::string(method) +
                                                  ": target.ref must be \"track:<id>\", \"master:master\", "
                                                  "\"bus:<id>\" or \"send:<id>\"");
    }
    const Value* param = stringMember(*target, "param");
    if (isMaster) {
        if (param == nullptr || param->asString() != "gain") {
            throw ProtocolError("invalid_params", std::string(method) + ": the master target's param is gain");
        }
        return GestureTarget::masterGain();
    }
    if (parsed->type == model::EntityType::bus) {
        // m6a-write-passes: a bus's pan too (bus.set_pan).
        if (param == nullptr || (param->asString() != "gain" && param->asString() != "pan")) {
            throw ProtocolError("invalid_params", std::string(method) + ": a bus target's param is gain or pan");
        }
        return param->asString() == "pan" ? GestureTarget::busPan(parsed->id) : GestureTarget::busGain(parsed->id);
    }
    if (parsed->type == model::EntityType::send) {
        if (param == nullptr || param->asString() != "level") {
            throw ProtocolError("invalid_params", std::string(method) + ": a send target's param is level");
        }
        return GestureTarget::sendLevel(parsed->id);
    }
    if (param == nullptr ||
        (param->asString() != "gain" && param->asString() != "pan" && param->asString() != "mute")) {
        throw ProtocolError("invalid_params", std::string(method) + ": target.param must be gain, pan or mute");
    }
    return GestureTarget::track(parsed->id, param->asString());
}

// The value in the entity's units: a number, and 0 or 1 for mute.
std::optional<double> gestureValue(const Value& params, std::string_view method, const GestureTarget& target,
                                   bool required) {
    const Value* value = params.find("value");
    if (value == nullptr && !required) {
        return std::nullopt;
    }
    if (value == nullptr || value->kind() != Value::Kind::number) {
        throw ProtocolError("invalid_params", std::string(method) + " needs a number value");
    }
    const double number = value->asNumber();
    if (target.param == "mute" && number != 0.0 && number != 1.0) {
        throw ProtocolError("invalid_params", std::string(method) + ": a mute value is 0 or 1");
    }
    return number;
}

// Methods that are never cached: running one again changes nothing (latest wins).
bool uncachedMethod(std::string_view method) noexcept {
    return method == "gesture.update" || method == "gesture.hold";
}

struct Connection {
    bool authenticated = false;
    bool realtime = false;  // opened on kRealtimePath: binary frames only
    std::string clientName{};  // the auth frame's client.name, sanitised
    bool lan = false;  // opened on the LAN listener (m7-lan-mode)
    std::optional<LanCredential> lanClient{};  // once authenticated there
    // A LAN connection: since when it is unauthenticated (its opening, or its
    // client's revocation). It has LanOptions::authDeadline from then.
    std::chrono::steady_clock::time_point unauthenticatedSince{};
    // Its deadline passed and its close was asked for: no frame of it is read
    // any more, and it counts for nothing until the close completes.
    bool expired = false;
};

// m7-lan-mode: a LAN connection's id carries this bit, so the two listeners'
// ids never meet in the server's tables.
constexpr ConnectionId kLanBit = ConnectionId{1} << 62;

bool lanConnection(ConnectionId connection) noexcept {
    return (connection & kLanBit) != 0;
}

// Both listeners behind one Transport, for the event stream, the realtime
// channel and every reply: a call goes to the transport that owns the id.
class ListenerMux final : public Transport {
public:
    ListenerMux(Transport& loopback, Transport* lan) : loopback_(loopback), lan_(lan) {}

    void setHandlers(TransportHandlers) override {}
    Listening listen(const std::string&, std::uint16_t) override {
        throw std::logic_error("the protocol server listens on each transport itself");
    }
    void stop() override {}
    void send(ConnectionId connection, const std::string& text) override {
        if (Transport* owner = route(connection)) {
            owner->send(local(connection), text);
        }
    }
    void sendBinary(ConnectionId connection, const std::string& bytes) override {
        if (Transport* owner = route(connection)) {
            owner->sendBinary(local(connection), bytes);
        }
    }
    std::size_t bufferedAmount(ConnectionId connection) const override {
        const Transport* owner = route(connection);
        return owner != nullptr ? owner->bufferedAmount(local(connection)) : 0;
    }
    void close(ConnectionId connection, int code, const std::string& reason) override {
        if (Transport* owner = route(connection)) {
            owner->close(local(connection), code, reason);
        }
    }
    void authenticated(ConnectionId connection) override {
        if (Transport* owner = route(connection)) {
            owner->authenticated(local(connection));
        }
    }

private:
    Transport* route(ConnectionId connection) const { return lanConnection(connection) ? lan_ : &loopback_; }
    static ConnectionId local(ConnectionId connection) { return connection & ~kLanBit; }

    Transport& loopback_;
    Transport* lan_;
};

// plan.submit's params (spec, "Plans", decisions of 2026-11-15): anything else,
// an actor above all, is invalid_params. `request` links the plan to an agent
// request (m5b-engine-agent-requests); it is not part of the plan.
constexpr std::string_view kPlanSubmitParams[] = {"steps", "readSet", "baseRevision", "title", "intent", "request"};

// Protocol v0 item 32 (Scopes v0, credential-bound methods): the user's side of
// an agent request is the UI credential's, the agent's side the MCP credential's.
bool uiOnlyMethod(std::string_view method) noexcept {
    return method == "agent.request" || method == "agent.cancel_request" || method == "agent.requests";
}

bool mcpOnlyMethod(std::string_view method) noexcept {
    return method == "agent.next_request" || method == "agent.answer_request";
}

// Refuses any param not in `allowed` (invalid_params).
void onlyParams(const Value& params, std::initializer_list<std::string_view> allowed, std::string_view method) {
    for (const auto& member : params.asObject()) {
        if (std::find(allowed.begin(), allowed.end(), member.first) == allowed.end()) {
            throw ProtocolError("invalid_params", std::string(method) + ": unknown param " + member.first);
        }
    }
}

// agent.request's selection: {tracks?: [id], clips?: [id]}, each id of the ID
// shape, at most detail::kSelectionMaxIds per list; both lists, empty when absent.
Value selectionJson(const Value& params, std::string_view method) {
    Array tracks;
    Array clips;
    if (const Value* given = params.find("selection")) {
        if (given->kind() != Value::Kind::object) {
            throw ProtocolError("invalid_params", std::string(method) + ": selection must be {tracks?, clips?}");
        }
        for (const auto& [key, list] : given->asObject()) {
            if (key != "tracks" && key != "clips") {
                throw ProtocolError("invalid_params", std::string(method) + ": unknown selection member " + key);
            }
            if (list.kind() != Value::Kind::array || list.asArray().size() > detail::kSelectionMaxIds) {
                throw ProtocolError("invalid_params",
                                    std::string(method) + ": selection." + key + " is an array of at most 256 ids");
            }
            for (const Value& id : list.asArray()) {
                if (id.kind() != Value::Kind::string || !hash::isValidEntityId(id.asString())) {
                    throw ProtocolError("invalid_params", std::string(method) + ": selection ids are [A-Za-z0-9_-]{1,64}");
                }
            }
            (key == "tracks" ? tracks : clips) = list.asArray();
        }
    }
    return Value(Object{{"tracks", Value(std::move(tracks))}, {"clips", Value(std::move(clips))}});
}

// The title or intent param: absent, or a string (invalid_plan_metadata otherwise;
// the limits are command::checkPlanMetadata's).
std::optional<std::string> planMetadataString(const Value& params, std::string_view key) {
    const Value* value = params.find(key);
    if (value == nullptr) {
        return std::nullopt;
    }
    if (value->kind() != Value::Kind::string) {
        throw command::CommandError("invalid_plan_metadata", "plan.submit: " + std::string(key) + " must be a string");
    }
    return value->asString();
}

// The methods engine.capabilities lists, in this order.
const std::vector<std::string_view> kMethods = {
    "session.inspect", "session.sync",    "session.fetch",   "session.undo",      "session.redo",
    "session.save",    "session.open",    "command.execute", "command.list",      "engine.about",
    "engine.capabilities", "plan.submit", "plan.status",     "plan.approve",      "plan.reject",
    "plan.apply",      "plan.rollback",   "plan.propose",    "proposal.merge",    "proposal.discard",
    "audition.hear",   "audition.preview", "audition.take", "render.start",   "job.status",      "transport.play",    "transport.stop",
    "transport.locate", "engine.status", "plugin.instantiate", "plugin.open_editor", "plugin.close_editor",
    "plugin.set_parameter", "plugin.registry", "plugin.approve", "engine.devices", "engine.select_device",
    "engine.midi_inputs", "engine.select_midi_inputs", "engine.open_control_panel",
    "gesture.begin",   "gesture.update",  "gesture.hold",    "gesture.end",       "gesture.cancel",
    "plan.list",       "plan.preview",    "transport.set_cycle", "transport.set_click",
    "transport.set_punch", "transport.set_preroll", "transport.set_count_in",
    "record.arm",      "transport.record", "record.recover_take",
    "session.create",  "media.import",    "meter.reset_loudness",
    "agent.request",   "agent.cancel_request", "agent.requests", "agent.next_request", "agent.answer_request",
    "automation.arm",  "automation.arm_state",
    "engine.set_main_output", "engine.test_tone", "engine.input_meters",
    "render.bounce",
    "lan.pairing_start", "lan.pairing_cancel", "lan.clients", "lan.revoke",
};

// m6c-bounce: the methods that would take the transport, the device or the heard
// graph from a running bounce answer bounce_active (spec, "Graph ownership", Bounce).
bool waitsForBounce(std::string_view method) noexcept {
    for (const std::string_view blocked :
         {"render.bounce", "transport.play", "transport.locate", "transport.record", "audition.hear",
          "audition.preview", "engine.select_device", "engine.open_control_panel"}) {
        if (method == blocked) {
            return true;
        }
    }
    return false;
}

// The media name of a bounce output: <name> for the mix, <name> - <channel name>
// for a stem, cut at a code point boundary to the media name limit.
std::string bounceOutputName(const std::string& name, const std::string& channel) {
    std::string out = channel.empty() ? name : name + " - " + channel;
    if (out.size() > model::kMaxMediaNameBytes) {
        std::size_t cut = model::kMaxMediaNameBytes;
        while (cut > 0 && (static_cast<unsigned char>(out[cut]) & 0xC0) == 0x80) {
            --cut;
        }
        out.resize(cut);
    }
    return out;
}

// ---- automation write passes (m6a-write-passes, Protocol v0 item 37) ----------

std::string_view armModeName(ArmMode mode) noexcept {
    switch (mode) {
        case ArmMode::write: return "write";
        case ArmMode::touch: return "touch";
        case ArmMode::latch: return "latch";
        case ArmMode::off: break;
    }
    return "off";
}

Value automationTargetJson(const AutomationTarget& target) {
    return Value(Object{{"ref", Value(target.ref)}, {"param", Value(target.param)}});
}

// {armed: [{target, mode, trim}, ...]}, in the port's order (by ref, then param).
Object armedJson(const std::vector<ArmedTarget>& armed) {
    Array list;
    for (const ArmedTarget& entry : armed) {
        list.push_back(Value(Object{{"target", automationTargetJson(entry.target)},
                                    {"mode", Value(std::string(armModeName(entry.mode)))},
                                    {"trim", Value(entry.trim)}}));
    }
    return Object{{"armed", Value(std::move(list))}};
}

// PluginHost's capability flags, in the order engine.capabilities lists them.
const std::vector<std::string_view> kPluginFlags = {
    "sampleAccurateParameters", "midiInput", "midiOutput", "sidechain", "variableLatency", "editor",
};

std::string_view changeName(model::DiffEntry::Change change) noexcept {
    switch (change) {
        case model::DiffEntry::Change::added: return "added";
        case model::DiffEntry::Change::removed: return "removed";
        case model::DiffEntry::Change::modified: return "modified";
    }
    return "modified";
}

std::string utf8(const std::filesystem::path& path) {
    const std::u8string text = path.u8string();
    return std::string(text.begin(), text.end());
}

std::filesystem::path fromUtf8(const std::string& text) {
    return std::filesystem::path(std::u8string(text.begin(), text.end()));
}

Value stringArray(const std::vector<std::string>& items) {
    Array out;
    for (const std::string& item : items) {
        out.push_back(Value(item));
    }
    return Value(std::move(out));
}

Value commandNamesJson() {
    return stringArray(command::commandNames());
}

// command.list's cascades (m5b-engine-buses-sends): command name -> the sorted
// entity types it may remove or change besides its target.
Value commandCascadesJson() {
    Object out;
    for (const auto& [name, types] : command::commandCascades()) {
        out.emplace_back(name, stringArray(types));
    }
    return Value(std::move(out));
}

// Params. Each throws ProtocolError invalid_params.
const std::string& requireString(const Value& params, std::string_view key, std::string_view method) {
    const Value* member = stringMember(params, key);
    if (member == nullptr) {
        throw ProtocolError("invalid_params", std::string(method) + " needs a string " + std::string(key));
    }
    return member->asString();
}

std::optional<std::string> optionalString(const Value& params, std::string_view key, std::string_view method) {
    const Value* member = params.find(key);
    if (member == nullptr) {
        return std::nullopt;
    }
    if (member->kind() != Value::Kind::string) {
        throw ProtocolError("invalid_params", std::string(method) + ": " + std::string(key) + " must be a string");
    }
    return member->asString();
}

// engine.select_midi_inputs' ids (Protocol v0 item 42).
std::vector<std::string> midiInputIds(const Value& params, std::string_view method) {
    const auto refuse = [method]() -> ProtocolError {
        return {"invalid_params", std::string(method) + " needs an array ids of at most " +
                                      std::to_string(kMaxMidiInputs) + " distinct strings"};
    };
    const Value* list = params.find("ids");
    if (list == nullptr || list->kind() != Value::Kind::array || list->asArray().size() > kMaxMidiInputs) {
        throw refuse();
    }
    std::vector<std::string> ids;
    for (const Value& id : list->asArray()) {
        if (id.kind() != Value::Kind::string || std::find(ids.begin(), ids.end(), id.asString()) != ids.end()) {
            throw refuse();
        }
        ids.push_back(id.asString());
    }
    return ids;
}

// A non-negative decimal integer in a string (sample positions are strings).
std::optional<std::int64_t> optionalCount(const Value& params, std::string_view key, std::string_view method) {
    const std::optional<std::string> text = optionalString(params, key, method);
    if (!text) {
        return std::nullopt;
    }
    const bool digits = !text->empty() && text->size() <= 18 &&
                        std::all_of(text->begin(), text->end(), [](char c) { return c >= '0' && c <= '9'; });
    if (!digits) {
        throw ProtocolError("invalid_params",
                            std::string(method) + ": " + std::string(key) + " must be a decimal integer string");
    }
    return std::stoll(*text);
}

std::int64_t requireCount(const Value& params, std::string_view key, std::string_view method) {
    const std::optional<std::int64_t> count = optionalCount(params, key, method);
    if (!count) {
        throw ProtocolError("invalid_params",
                            std::string(method) + " needs a decimal integer string " + std::string(key));
    }
    return *count;
}

std::vector<command::Command> commandList(const Value& params, std::string_view key, std::string_view method) {
    const Value* list = params.find(key);
    if (list == nullptr || list->kind() != Value::Kind::array || list->asArray().empty()) {
        throw ProtocolError("invalid_params", std::string(method) + " needs a non-empty " + std::string(key) + " array");
    }
    std::vector<command::Command> commands;
    const auto& items = list->asArray();
    for (std::size_t i = 0; i < items.size(); ++i) {
        try {
            commands.push_back(command::Command::fromJson(items[i]));
        } catch (const command::CommandError& e) {
            throw command::CommandError(e.code(), e.what(), i);
        }
    }
    return commands;
}

Value clickJson(const ClickState& click) {
    return Value(Object{{"enabled", Value(click.enabled)}, {"gainMilliDb", Value(click.gainMilliDb)}});
}

Value punchJson(const PunchState& punch) {
    return Value(Object{{"in", Value(punch.in)}, {"out", Value(punch.out)}});
}

Value barsJson(const BarsState& state) {
    return Value(Object{{"enabled", Value(state.enabled)}, {"bars", Value(state.bars)}});
}

Value transportStateJson(const TransportState& state) {
    return Value(Object{{"playing", Value(state.playing)},
                        {"position", decimal(state.position)},
                        {"cycle", Value(state.cycle)},
                        {"click", clickJson(state.click)},
                        {"recording", Value(state.recording)},
                        {"armed", stringArray(state.armed)},
                        {"punch", punchJson(state.punch)},
                        {"preroll", barsJson(state.preroll)},
                        {"countIn", barsJson(state.countIn)}});
}

bool requireBool(const Value& params, std::string_view key, std::string_view method) {
    const Value* value = params.find(key);
    if (value == nullptr || value->kind() != Value::Kind::boolean) {
        throw ProtocolError("invalid_params", std::string(method) + " needs a boolean " + std::string(key));
    }
    return value->asBool();
}

// transport.set_click's optional gainMilliDb: an integer in the click's range.
std::optional<std::int32_t> optionalClickGain(const Value& params) {
    const Value* value = params.find("gainMilliDb");
    if (value == nullptr) {
        return std::nullopt;
    }
    if (value->kind() != Value::Kind::number || std::floor(value->asNumber()) != value->asNumber() ||
        value->asNumber() < ClickState::kMinGainMilliDb || value->asNumber() > ClickState::kMaxGainMilliDb) {
        throw ProtocolError("invalid_params", "transport.set_click: gainMilliDb must be an integer in [-60000, 0]");
    }
    return static_cast<std::int32_t>(value->asNumber());
}

// transport.set_preroll's and set_count_in's optional bars (Protocol v0 item 34):
// an integer in [1, 8].
std::optional<std::int32_t> optionalBars(const Value& params, std::string_view method) {
    const Value* value = params.find("bars");
    if (value == nullptr) {
        return std::nullopt;
    }
    if (value->kind() != Value::Kind::number || std::floor(value->asNumber()) != value->asNumber() ||
        value->asNumber() < BarsState::kMinBars || value->asNumber() > BarsState::kMaxBars) {
        throw ProtocolError("invalid_params", std::string(method) + ": bars must be an integer in [1, 8]");
    }
    return static_cast<std::int32_t>(value->asNumber());
}

// engine.select_device's sampleRate and bufferFrames (Protocol v0 item 44): absent,
// or a positive integer that fits a 32-bit int.
template <typename T>
std::optional<T> optionalPositive(const Value& params, std::string_view key, std::string_view method) {
    const Value* value = params.find(key);
    if (value == nullptr) {
        return std::nullopt;
    }
    if (value->kind() != Value::Kind::number || std::floor(value->asNumber()) != value->asNumber() ||
        value->asNumber() < 1 || value->asNumber() > std::numeric_limits<std::int32_t>::max()) {
        throw ProtocolError("invalid_params", std::string(method) + ": " + std::string(key) + " must be a positive integer");
    }
    return static_cast<T>(value->asNumber());
}

Value mainOutputJson(const MainOutput& main) {
    return Value(Object{{"first", Value(main.first)}, {"wanted", Value(main.wanted)}});
}

// engine.set_main_output's and engine.test_tone's `first` (Protocol v0 item 46): an
// integer from 0 to kMaxOutputFirst. The number is compared as a double before any
// conversion, so nothing above the limit (or not finite) becomes an int.
int requireFirstChannel(const Value& params, std::string_view method) {
    const Value* value = params.find("first");
    if (value == nullptr || value->kind() != Value::Kind::number || std::floor(value->asNumber()) != value->asNumber() ||
        value->asNumber() < 0 || value->asNumber() > kMaxOutputFirst) {
        throw ProtocolError("invalid_params", std::string(method) + " needs an integer first from 0 to " +
                                                  std::to_string(kMaxOutputFirst));
    }
    return static_cast<int>(value->asNumber());
}

Value deviceJson(const std::optional<DeviceInfo>& device) {
    if (!device) {
        return Value(nullptr);
    }
    Value input(nullptr);
    if (device->input) {
        input = Value(Object{{"id", Value(device->input->id)},
                             {"channels", Value(device->input->channels)},
                             {"latencyFrames", Value(device->input->latencyFrames)}});
    }
    return Value(Object{{"id", Value(device->id)},
                        {"sampleRate", Value(static_cast<double>(device->sampleRate))},
                        {"bufferFrames", Value(device->bufferFrames)},
                        {"inputLatencyFrames", Value(device->inputLatencyFrames)},
                        {"outputLatencyFrames", Value(device->outputLatencyFrames)},
                        {"input", std::move(input)},
                        // Protocol v0 item 46 (m5c-engine-io).
                        {"outputChannels", Value(device->outputChannels)},
                        {"mainOutput", mainOutputJson(device->mainOutput)}});
}

Value countOrNull(const std::optional<int>& count) {
    return count ? Value(*count) : Value(nullptr);
}

// null for a list the port does not give.
template <typename T>
Value listOrNull(const std::optional<std::vector<T>>& list) {
    if (!list) {
        return Value(nullptr);
    }
    Array out;
    for (const T& one : *list) {
        if constexpr (std::is_arithmetic_v<T>) {
            out.push_back(Value(static_cast<double>(one)));
        } else {
            out.push_back(Value(one));
        }
    }
    return Value(std::move(out));
}

Value devicesJson(const std::vector<DeviceDescription>& devices) {
    Array out;
    for (const DeviceDescription& device : devices) {
        out.push_back(Value(Object{{"id", Value(device.id)},
                                   {"type", Value(device.type)},
                                   {"name", Value(device.name)},
                                   {"isDefault", Value(device.isDefault)},
                                   {"current", Value(device.current)},
                                   {"inputChannels", countOrNull(device.inputChannels)},
                                   {"outputChannels", countOrNull(device.outputChannels)},
                                   // Protocol v0 item 39.
                                   {"isDefaultInput", Value(device.isDefaultInput)},
                                   {"sampleRates", listOrNull(device.sampleRates)},
                                   {"bufferSizes", listOrNull(device.bufferSizes)},
                                   {"inputChannelNames", listOrNull(device.inputChannelNames)},
                                   {"outputChannelNames", listOrNull(device.outputChannelNames)},
                                   {"hasControlPanel", device.hasControlPanel ? Value(*device.hasControlPanel)
                                                                              : Value(nullptr)},
                                   // Protocol v0 item 44.
                                   {"separateInputOutput", Value(device.separateInputOutput)}}));
    }
    return Value(Object{{"devices", Value(std::move(out))}});
}

// engine.midi_inputs (Protocol v0 item 42).
Value midiInputsJson(const std::vector<MidiInputDescription>& inputs) {
    Array out;
    for (const MidiInputDescription& input : inputs) {
        out.push_back(Value(Object{{"id", Value(input.id)},
                                   {"name", Value(input.name)},
                                   {"open", Value(input.port.has_value())},
                                   {"port", countOrNull(input.port)}}));
    }
    return Value(Object{{"inputs", Value(std::move(out))}});
}

Value midiInputStatusJson(const std::vector<MidiInputStatus>& inputs) {
    Array out;
    for (const MidiInputStatus& input : inputs) {
        out.push_back(Value(Object{{"id", Value(input.id)},
                                   {"name", Value(input.name)},
                                   {"port", Value(input.port)},
                                   {"midiInboxDrops", decimal(input.midiInboxDrops)},
                                   {"midiLateEvents", decimal(input.midiLateEvents)}}));
    }
    return Value(std::move(out));
}

Value engineStatusJson(const EngineStatus& status) {
    Object out{{"device", deviceJson(status.device)},
               {"playing", Value(status.playing)},
               {"cycle", Value(status.cycle)},
               {"click", clickJson(status.click)},
               {"recording", Value(status.recording)},
               {"armed", stringArray(status.armed)},
               {"punch", punchJson(status.punch)},
               {"preroll", barsJson(status.preroll)},
               {"countIn", barsJson(status.countIn)},
               {"xruns", decimal(status.xruns)},
               {"maxCallbackMicros", Value(status.maxCallbackMicros)},
               {"unmeasuredCallbacks", decimal(status.unmeasuredCallbacks)},
               {"underruns", decimal(status.underruns)},
               {"srcUnderruns", decimal(status.srcUnderruns)},
               {"midiEventsDropped", decimal(status.midiEventsDropped)},
               {"midiInputs", midiInputStatusJson(status.midiInputs)},
               {"monitorRoundTripFrames", status.monitorRoundTripFrames
                                              ? Value(static_cast<double>(*status.monitorRoundTripFrames))
                                              : Value(nullptr)},
               // Protocol v0 item 31: fractions of the device period, JSON numbers.
               {"load", Value(Object{{"average", Value(status.load.average)}, {"peak", Value(status.load.peak)}})}};
    if (status.deviceError) {
        out.emplace_back("deviceError", errorValue(status.deviceError->code, status.deviceError->message));
    }
    return Value(std::move(out));
}

Value capabilityJson(const PluginCapabilityFlags& flags) {
    return Value(Object{{"sampleAccurateParameters", Value(flags.sampleAccurateParameters)},
                        {"midiInput", Value(flags.midiInput)},
                        {"midiOutput", Value(flags.midiOutput)},
                        {"sidechain", Value(flags.sidechain)},
                        {"variableLatency", Value(flags.variableLatency)},
                        {"editor", Value(flags.editor)}});
}

template <typename T>
Value decimalOrNull(const std::optional<T>& value) {
    return value ? decimal(static_cast<std::uint64_t>(*value)) : Value(nullptr);
}

Value pluginStatusJson(const PluginStatus& plugin) {
    Object out{{"slotId", Value(plugin.slotId)},
               {"format", Value(plugin.format)},
               {"uid", Value(plugin.uid)},
               {"state", Value(plugin.running ? "running" : "missing")},
               {"capabilities", plugin.capabilities ? capabilityJson(*plugin.capabilities) : Value(nullptr)},
               {"latencyFrames", plugin.latencyFrames ? Value(*plugin.latencyFrames) : Value(nullptr)},
               {"tailFrames", plugin.tailFrames ? Value(*plugin.tailFrames) : Value(nullptr)},
               {"callbacks", decimalOrNull(plugin.callbacks)},
               {"xruns", decimalOrNull(plugin.xruns)},
               {"maxCallbackMicros", plugin.maxCallbackMicros ? Value(*plugin.maxCallbackMicros) : Value(nullptr)},
               {"unmeasuredCallbacks", decimalOrNull(plugin.unmeasuredCallbacks)},
               {"midiOutputOverflows", decimalOrNull(plugin.midiOutputOverflows)},
               {"midiOutputSysex", decimalOrNull(plugin.midiOutputSysex)}};
    // The owner: trackId for a track's slot, busId for a bus's (m5b-engine-buses-sends),
    // master: true for the master's (m6c-engine-master-channel).
    if (plugin.master) {
        out.emplace_back("master", Value(true));
    } else if (!plugin.busId.empty()) {
        out.emplace_back("busId", Value(plugin.busId));
    } else {
        out.emplace_back("trackId", Value(plugin.trackId));
    }
    // m6c-sidechain: the slot's key source, {trackId} or {busId}, only when set.
    if (plugin.sidechain) {
        out.emplace_back("sidechain", plugin.sidechain->trackId.empty()
                                          ? Value(Object{{"busId", Value(plugin.sidechain->busId)}})
                                          : Value(Object{{"trackId", Value(plugin.sidechain->trackId)}}));
    }
    if (plugin.error) {
        out.emplace_back("error", errorValue(plugin.error->first, plugin.error->second));
    }
    return Value(std::move(out));
}

Value editorJson(const PluginEditorState& editor) {
    return Value(Object{{"slotId", Value(editor.slotId)},
                        {"editorOpen", Value(editor.editorOpen)},
                        {"nativeHandle", Value(std::to_string(editor.nativeHandle))}});
}

Value descriptorJson(const PluginDescriptorInfo& descriptor) {
    return Value(Object{{"format", Value(descriptor.format)},
                        {"uid", Value(descriptor.uid)},
                        {"name", Value(descriptor.name)},
                        {"path", Value(descriptor.path)}});
}

// The slt_<n> above every slt_<n> any revision of the history holds, so an id
// a plugin.remove or an undo freed is never handed out again (Jobs v0,
// plugins): the live instance table may still pin it for a retiring graph.
std::string nextSlotId(const command::History& history) {
    std::uint64_t highest = 0;
    for (const command::Revision& revision : history.revisions()) {
        for (const model::PluginSlot* slot : revision.document.allPluginSlots()) {
            const std::string& id = slot->id;
            if (id.size() <= 4 || id.compare(0, 4, "slt_") != 0 || id.size() > 4 + 19) {
                continue;
            }
            const bool digits = std::all_of(id.begin() + 4, id.end(), [](char c) { return c >= '0' && c <= '9'; });
            if (digits) {
                highest = std::max<std::uint64_t>(highest, std::stoull(id.substr(4)));
            }
        }
    }
    return "slt_" + std::to_string(highest + 1);
}

// med_<n> above every med_<n> any revision of the history holds (Jobs v0,
// import), as nextSlotId does for slots.
std::string nextMediaId(const command::History& history) {
    std::uint64_t highest = 0;
    for (const command::Revision& revision : history.revisions()) {
        for (const model::Media* entity : revision.document.allMedia()) {
            const std::string& id = entity->id;
            if (id.size() <= 4 || id.compare(0, 4, "med_") != 0 || id.size() > 4 + 19) {
                continue;
            }
            const bool digits = std::all_of(id.begin() + 4, id.end(), [](char c) { return c >= '0' && c <= '9'; });
            if (digits) {
                highest = std::max<std::uint64_t>(highest, std::stoull(id.substr(4)));
            }
        }
    }
    return "med_" + std::to_string(highest + 1);
}

// A path the engine reads or writes on the user's disk (session.create,
// media.import): absolute, and not UNC (\\server\share, \\?\UNC\..., //server).
std::filesystem::path localAbsolutePath(const std::string& text, std::string_view method) {
    const bool unc = text.size() >= 2 && (text[0] == '\\' || text[0] == '/') && (text[1] == '\\' || text[1] == '/');
    const std::filesystem::path path(std::u8string(text.begin(), text.end()));
    if (unc || !path.is_absolute()) {
        throw ProtocolError("invalid_params", std::string(method) + ": path must be an absolute local path, not UNC");
    }
    return path;
}

// ^[A-Za-z0-9._-]{1,64}$ and not "." or "..": a file name, never a path.
// GET /v0/peaks/<sha256 hex> (Protocol v0 item 23).
constexpr std::string_view kPeaksPrefix = "/v0/peaks/";

bool isLowerHex64(std::string_view text) noexcept {
    return text.size() == 64 && std::all_of(text.begin(), text.end(), [](char c) {
               return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
           });
}

// The head's media table as the protocol thread reads it: content hash (hex)
// to the stored file's hash and format, and the bundle that holds them.
struct MediaTable {
    const session::Session* session = nullptr;
    std::string revision;
    std::filesystem::path bundle;
    std::map<std::string, std::pair<hash::Digest, model::MediaFormat>, std::less<>> files;
};

bool validRenderName(const std::string& name) {
    if (name.empty() || name.size() > 64 || name == "." || name == "..") {
        return false;
    }
    return std::all_of(name.begin(), name.end(), [](char c) {
        return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' ||
               c == '-';
    });
}

}  // namespace

struct ProtocolServer::Impl {
    Impl(Transport& t, session::Session& s, ServerOptions o)
        : loopback(t),
          mux(t, o.lan ? o.lan->transport : nullptr),
          transport(mux),
          session(&s),
          options(std::move(o)),
          token(randomHex(32)),
          mcpToken(distinctHex(token)),
          sessionId("ses_" + randomHex(16)),
          inbox(options.inboxCapacity),
          events(mux, sessionId,
                 StreamPosition{0, s.history().head().envelope.id,
                                hash::formatHash(s.history().head().envelope.documentHash), json::Value()},
                 options.events),
          readModel(options.syncChunkEntities),
          realtime(mux, options.realtime),
          jobs(options.jobs.workerThread, [this] { inbox.wake(); }),
          agents(options.agentsRetained, [this] { return steadyNow(); }, [this] { inbox.wake(); }),
          mcp(
              [this](std::string requestId, std::string method, Value params, detail::McpCaller caller,
                     std::function<void(const std::string&)> done) {
                  return submitMcp(std::move(requestId), std::move(method), std::move(params), std::move(caller),
                                   std::move(done));
              },
              agents),
          agentRequests(options.agentRequestsPerAgent) {
        if (!options.clock) {
            options.clock = nowUtc;
        }
        if (options.lan) {
            setUpLan();
        }
    }

    // LAN mode (docs/schemas/protocol-lan-v0.md), when ServerOptions::lan is set.
    struct LanMode {
        LanMode(LanOptions o, detail::WallClock wall, detail::SteadyClock steady, RandomSource random)
            : options(std::move(o)),
              wallClock(wall),
              pairing(std::move(steady), random),
              clients(options.stateDir / std::string(detail::kClientsFile), wall, random, options.writeState) {}
        LanOptions options;
        detail::WallClock wallClock;
        detail::LanPairing pairing;
        detail::LanClients clients;
        LanNames names;
        LanCertificate certificate;
        std::mutex mutex;  // guards origins and port, written once start() bound
        std::vector<std::string> origins;
        std::uint16_t port = 0;
        // One POST /v0/pair from match to use, and a revocation with the voiding
        // of the revoked client's code. Never taken under `Impl::mutex` or with it.
        std::mutex pairMutex;
        // Command thread: when clients.json was last tried while it was behind
        // (kLanStateRetry).
        std::optional<std::chrono::steady_clock::time_point> stateTried;
    };
    std::unique_ptr<LanMode> lan;

    void setUpLan() {
        LanOptions given = *options.lan;
        if (given.transport == nullptr) {
            throw std::invalid_argument("ServerOptions::lan needs a transport");
        }
        prepareLanStateDir(given.stateDir);
        detail::WallClock wall = given.wallClock ? given.wallClock : [] { return std::chrono::system_clock::now(); };
        RandomSource random = given.random ? given.random : psaRandomSource();
        lan = std::make_unique<LanMode>(given, wall, [this] { return steadyNow(); }, random);
        lan->clients.load();
        if (given.forgetClients) {
            lan->clients.forgetAll();
        }
        const LanIdentity identity = given.identity ? given.identity() : systemLanIdentity();
        const bool everywhere = given.host == "0.0.0.0" || given.host == "::";
        const std::vector<std::string> addresses = everywhere ? identity.addresses : std::vector<std::string>{given.host};
        lan->names = lanNames(identity.hostName, addresses, isLoopbackAddress(given.host));
        lan->certificate = loadOrCreateLanCertificate(given.stateDir, lan->names, wall());
    }

    Transport& loopback;  // the loopback listener's transport
    ListenerMux mux;      // both listeners, by connection id
    Transport& transport;
    session::Session* session;  // command thread; session.open replaces it
    ServerOptions options;
    const std::string token;     // the UI: WebSocket, realtime, plain HTTP
    const std::string mcpToken;  // MCP clients: /v0/mcp only, under options.mcpScope
    std::string sessionId;  // written on the command thread under `mutex`
    std::uint16_t port = 0;
    detail::RequestInbox<Pending> inbox;
    EventStream events;
    ReadModel readModel;
    RealtimeChannel realtime;
    detail::JobRunner jobs;
    detail::AgentRegistry agents;  // Protocol v0 item 29; its own mutex
    detail::McpAdapter mcp;
    // Protocol v0 item 32: the requests from the user to the agents. Command
    // thread only, under pumpMutex.
    detail::AgentRequestStore agentRequests;

    std::mutex mutex;                              // guards connections and sessionId
    std::map<ConnectionId, Connection> connections;

    // Peaks (Protocol v0 item 23): the head's media table, written by the
    // command thread and read by transport threads, and the job queued for
    // each hash whose pyramid is being computed. Both under peaksMutex.
    std::mutex peaksMutex;
    MediaTable mediaTable;
    std::map<std::string, std::string, std::less<>> peaksJobs;  // hex -> jobId

    std::mutex pumpMutex;                          // one consumer at a time
    std::unordered_map<std::string, std::string> cache;  // cacheKey(request) -> response text
    std::deque<std::string> cacheOrder;
    // Open gestures by leaseKey(target); command thread, under pumpMutex.
    std::map<std::string, Lease> leases;
    // engine.input_meters (Protocol v0 item 46): the connections asking; the port is
    // on while it is not empty. session.open keeps it.
    std::set<ConnectionId> inputMeterAskers_;
    // Closes the inbox could not take (it was full), under `mutex`.
    std::vector<ConnectionId> closedOverflow;
    // media.import's clientImportId -> jobId for the served session; command thread.
    std::map<std::string, std::string, std::less<>> importIds;
    // record.recover_take {accept: true}: takeId to its last job, for the served
    // session.
    std::map<std::string, std::string, std::less<>> recoverJobs;
    // m6c-bounce: the bounce job holding the live graph, until finishBounces()
    // gave it back; command thread.
    std::optional<std::string> bounceJob_;
    // Each bounce job's name and targets, for its outputs' names; command thread.
    std::map<std::string, std::pair<std::string, std::vector<std::string>>> bounceTargets_;

    bool started = false;
    std::atomic<bool> running{false};
    std::thread pumpThread;

    std::string currentSessionId() {
        std::lock_guard lock(mutex);
        return sessionId;
    }

    std::optional<HttpResponse> checkOrigin(const HttpRequest& request) const {
        auto origin = request.headers.find("origin");
        if (origin == request.headers.end()) {
            return std::nullopt;
        }
        const auto& allowed = options.allowedOrigins;
        if (std::find(allowed.begin(), allowed.end(), origin->second) != allowed.end()) {
            return std::nullopt;
        }
        // The header bytes are not echoed: they come unchecked from the client
        // and need not be valid UTF-8, which canonical JSON requires.
        return jsonResponse(403, httpError("origin_not_allowed", "this Origin is not allowed"));
    }

    std::optional<HttpResponse> onUpgrade(const HttpRequest& request) const { return checkOrigin(request); }

    // `secret` is token for plain HTTP and mcpToken for /v0/mcp: neither
    // credential opens the other's routes.
    static bool authorized(const HttpRequest& request, const std::string& secret) {
        auto authorization = request.headers.find("authorization");
        return authorization != request.headers.end() && sameSecret(authorization->second, "Bearer " + secret);
    }

    static HttpResponse unauthenticated() {
        return jsonResponse(401, httpError("unauthenticated", "Authorization: Bearer <token> is required"));
    }

    // Any thread: one POST /v0/mcp without blocking.
    void handleMcp(const HttpRequest& request, const std::function<void(HttpResponse)>& complete) {
        if (!authorized(request, mcpToken)) {
            complete(unauthenticated());
            return;
        }
        if (auto rejection = checkOrigin(request)) {
            complete(*rejection);
            return;
        }
        if (request.method == "DELETE") {
            mcp.end(request, complete);
            return;
        }
        if (request.method != "POST") {
            complete(jsonResponse(405, httpError("method_not_allowed",
                                                 "POST and DELETE /v0/mcp only; no SSE stream in v0")));
            return;
        }
        mcp.handle(request, complete);
    }

    // A transport thread: waits for the command thread's answer, bounded by
    // mcpRequestTimeout (the protocol -> command edge of the thread table).
    HttpResponse waitMcp(const HttpRequest& request) {
        struct Slot {
            std::mutex mutex;
            std::condition_variable ready;
            std::optional<HttpResponse> response;
        };
        auto slot = std::make_shared<Slot>();
        handleMcp(request, [slot](HttpResponse response) {
            {
                std::lock_guard lock(slot->mutex);
                slot->response = std::move(response);
            }
            slot->ready.notify_all();
        });
        std::unique_lock lock(slot->mutex);
        if (slot->ready.wait_for(lock, options.mcpRequestTimeout, [&] { return slot->response.has_value(); })) {
            return *slot->response;
        }
        Value id(nullptr);
        try {
            const Value body = json::parse(request.body);
            if (const Value* given = body.find("id")) {
                if (given->kind() == Value::Kind::string || given->kind() == Value::Kind::number) {
                    id = *given;
                }
            }
        } catch (const json::ParseError&) {
        }
        return jsonResponse(
            200, jcs::canonicalize(Value(Object{
                     {"jsonrpc", Value("2.0")},
                     {"id", id},
                     {"error", Value(Object{{"code", Value(-32000)},
                                            {"message", Value("the command thread did not answer in time; retry "
                                                              "with the same id")},
                                            {"data", Value(Object{{"code", Value("request_timeout")}})}})}})));
    }

    // Command thread: copies the head's media table for the peaks route when
    // the served revision or session changed since the last copy.
    void refreshMediaTable() {
        const command::Revision& head = session->history().head();
        {
            std::lock_guard lock(peaksMutex);
            if (mediaTable.session == session && mediaTable.revision == head.envelope.id) {
                return;
            }
        }
        MediaTable next;
        next.session = session;
        next.revision = head.envelope.id;
        next.bundle = session->bundlePath();
        for (const model::Media* entity : head.document.allMedia()) {
            next.files.emplace(hash::toHex(entity->contentHash), std::pair{entity->contentHash, entity->format});
        }
        std::lock_guard lock(peaksMutex);
        if (mediaTable.bundle != next.bundle) {
            peaksJobs.clear();
        }
        mediaTable = std::move(next);
    }

    // The cached pyramid's bytes when the file parses.
    static std::optional<std::string> cachedPeaks(const std::filesystem::path& file) {
        std::error_code ec;
        if (!std::filesystem::is_regular_file(file, ec)) {
            return std::nullopt;
        }
        try {
            std::string bytes = io::readFile(file);
            media::decodePeaks(bytes);
            return bytes;
        } catch (const std::exception&) {
            return std::nullopt;  // regenerable: rebuilt below
        }
    }

    // A transport thread: GET (and the CORS preflight of) /v0/peaks/<hex>,
    // answered from the cache file or by queueing its computation, never
    // through the command thread.
    // `onLan`: the LAN listener, which has checked Host and Origin already and
    // takes a paired client's token (m7-lan-mode).
    HttpResponse onPeaks(const HttpRequest& request, bool onLan = false) {
        auto origin = request.headers.find("origin");
        const bool hasOrigin = origin != request.headers.end();
        const bool originAllowed =
            onLan || !hasOrigin ||
            std::find(options.allowedOrigins.begin(), options.allowedOrigins.end(), origin->second) !=
                options.allowedOrigins.end();
        const auto cors = [&](HttpResponse response) {
            if (hasOrigin && originAllowed) {
                response.headers["Access-Control-Allow-Origin"] = origin->second;
                response.headers["Vary"] = "Origin";
            }
            return response;
        };
        if (request.method == "OPTIONS") {
            if (!hasOrigin || !originAllowed) {
                return jsonResponse(403, httpError("origin_not_allowed", "this Origin is not allowed"));
            }
            HttpResponse preflight = cors(HttpResponse{204, "text/plain", {}, {}});
            preflight.headers["Access-Control-Allow-Methods"] = "GET";
            preflight.headers["Access-Control-Allow-Headers"] = "authorization";
            preflight.headers["Access-Control-Max-Age"] = "600";
            return preflight;
        }
        if (onLan ? !lanBearer(request) : !authorized(request, token)) {
            return cors(unauthenticated());
        }
        if (!originAllowed) {
            return jsonResponse(403, httpError("origin_not_allowed", "this Origin is not allowed"));
        }
        const std::string_view hex = std::string_view(request.path).substr(kPeaksPrefix.size());
        if (request.method != "GET" || !isLowerHex64(hex)) {
            return cors(jsonResponse(404, httpError("not_found", "no route for this method and path")));
        }
        // The hash names a file only once the served document holds it.
        std::filesystem::path bundle;
        hash::Digest contentHash{};
        model::MediaFormat format = model::MediaFormat::wav;
        {
            std::lock_guard lock(peaksMutex);
            auto entry = mediaTable.files.find(hex);
            if (entry == mediaTable.files.end()) {
                return cors(jsonResponse(404, httpError("not_found", "no media of the served document has this hash")));
            }
            bundle = mediaTable.bundle;
            contentHash = entry->second.first;
            format = entry->second.second;
        }
        std::error_code ec;
        if (!std::filesystem::exists(session::mediaPath(bundle, contentHash, format), ec)) {
            return cors(jsonResponse(404, httpError("media_missing", "the media file of this hash is missing")));
        }
        const std::filesystem::path file = media::peaksPath(bundle, hex);
        const auto served = [&](std::string bytes) {
            return cors(HttpResponse{200, "application/octet-stream", std::move(bytes), {}});
        };
        if (auto bytes = cachedPeaks(file)) {
            return served(std::move(*bytes));
        }
        std::lock_guard lock(peaksMutex);
        auto job = peaksJobs.find(hex);
        if (job != peaksJobs.end()) {
            const std::optional<detail::JobState> state = jobs.state(job->second);
            if (state == detail::JobState::queued || state == detail::JobState::running) {
                return cors(jsonResponse(202, httpError("peaks_pending", "the peak pyramid is being computed; retry")));
            }
            const auto failed = jobs.failure(job->second);
            peaksJobs.erase(job);
            if (failed) {
                return cors(jsonResponse(500, httpError(failed->first, failed->second)));
            }
            // Done since the cache was read above.
            if (auto bytes = cachedPeaks(file)) {
                return served(std::move(*bytes));
            }
        }
        peaksJobs.emplace(std::string(hex), jobs.startPeaks(detail::PeaksRequest{bundle, contentHash, format}));
        return cors(jsonResponse(202, httpError("peaks_pending", "the peak pyramid is being computed; retry")));
    }

    HttpResponse onHttp(const HttpRequest& request) {
        if (request.path == kMcpPath) {
            return waitMcp(request);
        }
        if (request.path.rfind(kPeaksPrefix, 0) == 0) {
            return onPeaks(request);
        }
        if (!authorized(request, token)) {
            return unauthenticated();
        }
        if (request.method == "GET" && request.path == "/v0/health") {
            return jsonResponse(200, R"({"ok":true})");
        }
        // Method and path are not echoed, for the same reason as the Origin.
        return jsonResponse(404, httpError("not_found", "no route for this method and path"));
    }

    // ---- LAN mode (docs/schemas/protocol-lan-v0.md) -----------------------

    static Value lanClientJson(const LanCredential& client) {
        return Value(Object{{"clientId", Value(client.clientId)},
                            {"scope", Value(std::string(lanScopeName(client.scope)))}});
    }

    // A transport thread: the paired client of a WebSocket auth frame's token.
    std::optional<LanCredential> lanSocketCredential(const std::string& presented) {
        std::optional<LanCredential> client = lanCredential(presented);
        if (client && lan->options.authenticated) {
            lan->options.authenticated();
        }
        return client;
    }

    // Any thread: the paired client of a presented token.
    std::optional<LanCredential> lanCredential(const std::string& presented) {
        if (!lan) {
            return std::nullopt;
        }
        const std::optional<detail::LanClient> client = lan->clients.authenticate(presented);
        if (!client) {
            return std::nullopt;
        }
        return LanCredential{client->clientId, client->name, client->scope};
    }

    bool lanBearer(const HttpRequest& request) {
        auto authorization = request.headers.find("authorization");
        constexpr std::string_view prefix = "Bearer ";
        if (authorization == request.headers.end() || authorization->second.rfind(prefix, 0) != 0) {
            return false;
        }
        return lanCredential(authorization->second.substr(prefix.size())).has_value();
    }

    // The origins and the port the LAN listener is bound to.
    struct LanBound {
        std::vector<std::string> origins;
        std::uint16_t port = 0;
    };
    LanBound lanBound() {
        std::lock_guard lock(lan->mutex);
        return LanBound{lan->origins, lan->port};
    }

    // The request's Host when it names one of the origins with the listener's
    // port (compared case-insensitively; on port 443 also without the port, as
    // a browser writes it), else nullopt: 421 (DNS rebinding).
    std::optional<std::string> lanHost(const HttpRequest& request) {
        auto host = request.headers.find("host");
        if (host == request.headers.end()) {
            return std::nullopt;
        }
        std::string given = detail::lowercase(host->second);
        const LanBound bound = lanBound();
        if (!lanHostAllowed(bound.origins, bound.port, given)) {
            return std::nullopt;
        }
        return given;
    }

    // An Origin header, when present, is one of the origins (on port 443 also
    // without the port).
    bool lanOriginPermitted(const HttpRequest& request) {
        auto origin = request.headers.find("origin");
        if (origin == request.headers.end()) {
            return true;
        }
        const LanBound bound = lanBound();
        return lanOriginAllowed(bound.origins, bound.port, detail::lowercase(origin->second));
    }

    static HttpResponse misdirected() { return HttpResponse{421, "text/plain", {}, {}}; }

    std::optional<HttpResponse> lanUpgrade(const HttpRequest& request) {
        if (!lanHost(request)) {
            return misdirected();
        }
        if (!lanOriginPermitted(request)) {
            return jsonResponse(403, httpError("origin_not_allowed", "this Origin is not allowed"));
        }
        return std::nullopt;
    }

    // A transport thread of the LAN listener: every plain HTTP request.
    HttpResponse lanHttp(const HttpRequest& request) {
        const std::optional<std::string> host = lanHost(request);
        HttpResponse response = !host ? misdirected() : lanRoute(request);
        for (auto& [name, value] : detail::lanSecurityHeaders(host.value_or(""))) {
            response.headers[name] = value;
        }
        return response;
    }

    HttpResponse lanRoute(const HttpRequest& request) {
        if (!lanOriginPermitted(request)) {
            return jsonResponse(403, httpError("origin_not_allowed", "this Origin is not allowed"));
        }
        if (request.path == "/v0/pair") {
            return lanPair(request);
        }
        if (request.path == kMcpPath) {
            // /v0/mcp does not exist on the LAN listener.
            return jsonResponse(404, httpError("not_found", "no route for this method and path"));
        }
        if (request.path.rfind(kPeaksPrefix, 0) == 0) {
            return onPeaks(request, true);
        }
        if (request.path == "/v0/health") {
            if (request.method != "GET") {
                return jsonResponse(405, httpError("method_not_allowed", "GET /v0/health only"));
            }
            if (!lanBearer(request)) {
                return unauthenticated();
            }
            return jsonResponse(200, R"({"ok":true})");
        }
        return detail::serveStatic(lan->options.uiDir, request);
    }

    // The LAN listener's certificate and limits: the pairing body is the one
    // body it reads, and no request may declare a longer one.
    TlsListenOptions lanListenOptions() const {
        TlsListenOptions out{lan->certificate.certificatePem, lan->certificate.privateKeyPem};
        out.maxBodyBytes = detail::kPairBodyLimit;
        out.bodyPath = "/v0/pair";
        return out;
    }

    // POST /v0/pair (protocol-lan-v0.md, Pairing). A transport thread.
    HttpResponse lanPair(const HttpRequest& request) {
        std::chrono::seconds retryAfter{0};
        if (!lan->pairing.admit(retryAfter)) {
            HttpResponse limited =
                jsonResponse(429, httpError("rate_limited", "too many pairing requests; retry later"));
            limited.headers["Retry-After"] = std::to_string(retryAfter.count());
            return limited;
        }
        if (request.method != "POST") {
            return jsonResponse(405, httpError("method_not_allowed", "POST /v0/pair only"));
        }
        const std::optional<detail::PairBody> body = detail::parsePairBody(request.body);
        if (!body) {
            return jsonResponse(400, httpError("bad_request", "the body is {\"code\": \"XXXX-XXXX\", \"name\"?: string}"));
        }
        std::lock_guard lock(lan->pairMutex);
        const std::optional<detail::LanPairing::Code> code = lan->pairing.attempt(body->code);
        // A code does not outlive the LAN client that made it: revoked (voided
        // with the removal, under pairMutex) or expired since.
        const bool orphaned = code && !code->madeBy.empty() && !lan->clients.find(code->madeBy);
        if (orphaned) {
            lan->pairing.cancel();
        }
        if (!code || orphaned) {
            // The peer's address and never the code.
            std::cerr << "siann-engine: lan: failed pairing attempt from "
                      << (request.remoteAddress.empty() ? std::string("an unknown peer") : request.remoteAddress)
                      << "\n";
            return jsonResponse(403, httpError("pairing_failed", "pairing failed"));
        }
        if (lan->clients.size() >= detail::kMaxLanClients) {
            return jsonResponse(403, httpError("lan_client_limit", "16 clients are paired; revoke one first"));
        }
        std::string name;
        if (code->name) {
            name = *code->name;
        } else {
            const Value given = body->name ? Value(*body->name) : Value(nullptr);
            name = detail::sanitizeClientName(&given, "LAN client");
        }
        std::optional<detail::LanClients::Paired> paired;
        try {
            paired = lan->clients.add(code->scope, name);
        } catch (const detail::LanStateError&) {
            // Nobody was paired and the code is not used up.
            return jsonResponse(500, httpError("lan_state_unusable", "the paired clients could not be stored"));
        }
        if (!paired) {
            return jsonResponse(403, httpError("lan_client_limit", "16 clients are paired; revoke one first"));
        }
        lan->pairing.consume();
        return jsonResponse(200, jcs::canonicalize(Value(Object{
                                     {"ok", Value(true)},
                                     {"clientId", Value(paired->client.clientId)},
                                     {"token", Value(paired->token)},
                                     {"scope", Value(std::string(lanScopeName(code->scope)))},
                                     {"name", Value(paired->client.name)}})));
    }

    // Command thread: the sockets of the clients revoked or expired since the
    // last call are closed.
    void closeRemovedLanClients() {
        if (!lan) {
            return;
        }
        const std::vector<std::string> removed = lan->clients.takeRemoved();
        if (removed.empty()) {
            return;
        }
        {
            // A code does not outlive its maker (an expired one: lan.revoke voided
            // a revoked one's with the removal).
            std::lock_guard lock(lan->pairMutex);
            for (const std::string& clientId : removed) {
                lan->pairing.cancelMadeBy(clientId);
            }
        }
        std::vector<ConnectionId> doomed;
        {
            std::lock_guard lock(mutex);
            for (auto& [id, connection] : connections) {
                if (connection.lanClient &&
                    std::find(removed.begin(), removed.end(), connection.lanClient->clientId) != removed.end()) {
                    // The close below only starts: until it completes the socket is
                    // no longer the client's. A frame it still sends is
                    // unauthenticated, and no event or realtime frame goes to it.
                    connection.authenticated = false;
                    connection.lanClient.reset();
                    connection.unauthenticatedSince = steadyNow();
                    events.unsubscribe(id);
                    realtime.remove(id);
                    doomed.push_back(id);
                }
            }
        }
        for (const ConnectionId id : doomed) {
            transport.close(id, kClosePolicy, "invalid_token");
        }
    }

    bool lanClientConnected(const std::string& clientId) {
        std::lock_guard lock(mutex);
        for (const auto& [id, connection] : connections) {
            (void)id;
            if (connection.lanClient && connection.lanClient->clientId == clientId) {
                return true;
            }
        }
        return false;
    }

    // The lan.* client methods (protocol-lan-v0.md, Client methods). Command thread.
    std::string lanMethod(const Pending& request) {
        const std::string& method = request.method;
        if (!lan) {
            throw ProtocolError("not_supported", method + ": the engine was started without --lan");
        }
        if (method == "lan.pairing_start") {
            onlyParams(request.params, {"scope", "name"}, method);
            const std::optional<LanScope> scope = parseLanScope(requireString(request.params, "scope", method));
            if (!scope) {
                throw ProtocolError("invalid_params", "lan.pairing_start: scope is read_only, operate or approve");
            }
            std::optional<std::string> name;
            if (const Value* given = request.params.find("name")) {
                if (given->kind() != Value::Kind::string) {
                    throw ProtocolError("invalid_params", "lan.pairing_start: name must be a string");
                }
                std::string clean = detail::sanitizeClientName(given, "");
                if (clean.empty()) {
                    throw ProtocolError("invalid_params", "lan.pairing_start: name is 1 to 64 characters");
                }
                name = std::move(clean);
            }
            if (lan->clients.size() >= detail::kMaxLanClients) {
                throw ProtocolError("lan_client_limit", "lan.pairing_start: 16 clients are paired; revoke one first");
            }
            const detail::LanPairing::Code code =
                lan->pairing.start(*scope, std::move(name), request.lan ? request.lan->clientId : std::string());
            return success(request.requestId,
                           Value(Object{{"code", Value(code.code)},
                                        {"expiresInMs", Value(static_cast<double>(code.expiresIn.count()))}}));
        }
        if (method == "lan.pairing_cancel") {
            onlyParams(request.params, {}, method);
            lan->pairing.cancel();
            return success(request.requestId, Value(Object{}));
        }
        if (method == "lan.clients") {
            onlyParams(request.params, {}, method);
            Array clients;
            for (const detail::LanClient& client : lan->clients.list()) {
                clients.push_back(Value(Object{{"clientId", Value(client.clientId)},
                                               {"name", Value(client.name)},
                                               {"scope", Value(std::string(lanScopeName(client.scope)))},
                                               {"createdAt", Value(client.createdAt)},
                                               {"lastSeenAt", Value(client.lastSeenAt)},
                                               {"connected", Value(lanClientConnected(client.clientId))}}));
            }
            return success(request.requestId, Value(Object{{"clients", Value(std::move(clients))}}));
        }
        // lan.revoke
        onlyParams(request.params, {"clientId"}, method);
        const std::string& clientId = requireString(request.params, "clientId", method);
        detail::LanClients::Revocation revocation;
        std::exception_ptr failed;
        {
            // One step for POST /v0/pair, which holds pairMutex from the match to
            // the new client: it cannot use this client's code between the
            // removal and the voiding.
            std::lock_guard lock(lan->pairMutex);
            try {
                revocation = lan->clients.revoke(clientId);
            } catch (...) {
                failed = std::current_exception();
            }
            // Whatever the write did: the code this client made is void, and
            // below its sockets close.
            lan->pairing.cancelMadeBy(clientId);
        }
        lan->stateTried = steadyNow();
        closeRemovedLanClients();
        if (failed) {
            std::rethrow_exception(failed);
        }
        if (!revocation.removed) {
            throw ProtocolError("not_found", "lan.revoke: no paired client " + clientId);
        }
        // durable false: the client is refused from now on, and clients.json
        // still names it; the write is tried again (flushLanState).
        return success(request.requestId, Value(Object{{"durable", Value(revocation.durable)}}));
    }

    // Command thread, each pump: clients.json again while it is behind the
    // clients in memory, at most once per kLanStateRetry.
    void flushLanState() {
        if (!lan || !lan->clients.dirty()) {
            return;
        }
        const auto now = steadyNow();
        if (lan->stateTried && now - *lan->stateTried < detail::kLanStateRetry) {
            return;
        }
        lan->stateTried = now;
        lan->clients.flush();
    }

    // Any thread: an MCP tool call into the inbox, under the current session.
    bool submitMcp(std::string requestId, std::string method, Value params, detail::McpCaller caller,
                   std::function<void(const std::string&)> done) {
        Pending pending{0, std::move(requestId), currentSessionId(), std::move(method), std::move(params),
                        std::nullopt, std::move(done), options.mcpScope};
        pending.clientName = std::move(caller.name);
        pending.agentId = std::move(caller.agentId);
        pending.tool = std::move(caller.tool);
        return inbox.tryPush(std::move(pending));
    }

    void onOpen(ConnectionId connection, const std::string& path) {
        std::vector<ConnectionId> late;
        {
            std::lock_guard lock(mutex);
            Connection opened{false, path == kRealtimePath};
            opened.lan = lanConnection(connection);
            if (opened.lan && lan) {
                // A peer that is not paired can open sockets too: the ones past
                // their deadline go first, so this open is counted without them.
                const auto now = steadyNow();
                late = expireLanSockets(now);
                opened.unauthenticatedSince = now;
                if (unauthenticatedLanSockets() < lanUnauthenticatedCap()) {
                    connections[connection] = std::move(opened);
                    connection = 0;
                }
                // Over the cap it is never registered: its frames find no
                // connection, and its close ends nothing.
            } else {
                connections[connection] = std::move(opened);
                connection = 0;
            }
        }
        // Outside the lock: a close may call onClose.
        closeLate(late);
        if (connection != 0) {
            transport.close(connection, kClosePolicy, "too_many_unauthenticated");
        }
    }

    // Before authentication on the LAN listener (protocol-lan-v0.md, Opt-in).
    // These run under `mutex`.
    bool lanAuthLate(const Connection& connection, std::chrono::steady_clock::time_point now) const {
        return connection.lan && !connection.authenticated && !connection.expired &&
               now - connection.unauthenticatedSince >= lan->options.authDeadline;
    }

    bool lanAuthOverdue(const Connection& connection) const {
        return lan && lanAuthLate(connection, steadyNow());
    }

    // Marks every LAN connection past its deadline and returns them, to close
    // outside the lock.
    std::vector<ConnectionId> expireLanSockets(std::chrono::steady_clock::time_point now) {
        std::vector<ConnectionId> late;
        for (auto& [id, connection] : connections) {
            if (lanAuthLate(connection, now)) {
                connection.expired = true;
                events.unsubscribe(id);
                realtime.remove(id);
                late.push_back(id);
            }
        }
        return late;
    }

    std::size_t unauthenticatedLanSockets() const {
        std::size_t count = 0;
        for (const auto& [id, connection] : connections) {
            (void)id;
            if (connection.lan && !connection.authenticated && !connection.expired) {
                ++count;
            }
        }
        return count;
    }

    // Below the listener's connections, whatever the options ask for: a peer
    // that holds no token never takes the last one.
    std::size_t lanUnauthenticatedCap() const {
        const std::size_t listener = TlsListenOptions{}.maxConnections;
        return std::min(lan->options.maxUnauthenticated, listener - 1);
    }

    void closeLate(const std::vector<ConnectionId>& late) {
        for (const ConnectionId id : late) {
            transport.close(id, kClosePolicy, "auth_timeout");
        }
    }

    // The command thread, each pump: the LAN sockets past their deadline.
    void closeLateLanSockets() {
        if (!lan) {
            return;
        }
        std::vector<ConnectionId> late;
        {
            std::lock_guard lock(mutex);
            late = expireLanSockets(steadyNow());
        }
        closeLate(late);
    }

    void onClose(ConnectionId connection) {
        std::lock_guard lock(mutex);
        const bool known = connections.erase(connection) != 0;
        events.unsubscribe(connection);
        realtime.remove(connection);
        readModel.forget(connection);
        // Its gestures end on the command thread, after its queued requests.
        if (known) {
            Pending closed;
            closed.connection = connection;
            closed.closed = true;
            if (!inbox.tryPush(std::move(closed))) {
                closedOverflow.push_back(connection);
            }
        }
    }

    // A realtime connection: one auth frame, then nothing but outgoing binary
    // frames. No text is ever sent on it; refusals are a close with a reason.
    void onRealtimeMessage(ConnectionId connection, bool authenticated, bool onLan, const std::optional<Value>& parsed) {
        if (authenticated) {
            realtime.remove(connection);
            transport.close(connection, kClosePolicy, "binary_only");
            return;
        }
        const bool isObject = parsed && parsed->kind() == Value::Kind::object;
        const Value* type = isObject ? stringMember(*parsed, "type") : nullptr;
        if (type == nullptr || type->asString() != "auth") {
            transport.close(connection, kClosePolicy, "unauthenticated");
            return;
        }
        const Value* given = stringMember(*parsed, "token");
        const std::optional<LanCredential> client =
            given != nullptr && onLan ? lanSocketCredential(given->asString()) : std::nullopt;
        const bool valid = given != nullptr && (onLan ? client.has_value() : sameSecret(given->asString(), token));
        if (!valid) {
            transport.close(connection, kClosePolicy, "invalid_token");
            return;
        }
        const char* reason = "invalid_token";
        {
            std::lock_guard lock(mutex);
            auto it = connections.find(connection);
            if (it == connections.end()) {
                return;
            }
            // Swept between its frame's arrival and here: its close was asked for.
            if (it->second.expired) {
                return;
            }
            if (lanAuthOverdue(it->second)) {
                it->second.expired = true;
                reason = "auth_timeout";
            } else if (!lanClientGone(client)) {
                it->second.authenticated = true;
                it->second.lanClient = client;
                realtime.add(connection);
                // A LAN socket leaves its listener's reserve of unauthenticated
                // connections.
                if (onLan) {
                    transport.authenticated(connection);
                }
                return;
            }
        }
        // Past its deadline, or revoked between its token's acceptance and here:
        // no connection.
        transport.close(connection, kClosePolicy, reason);
    }

    // Under `mutex`: the client a token was accepted for a moment ago is paired
    // no longer. A revocation removes the client first and then, under `mutex`,
    // closes the connections registered as its own; this check, under the same
    // lock, is for the connection that was not registered yet, so one of the two
    // always sees the other. Lock order: `mutex`, then the clients' own lock.
    bool lanClientGone(const std::optional<LanCredential>& client) {
        return client && !lan->clients.find(client->clientId).has_value();
    }

    void reject(ConnectionId connection, const std::string& text, const std::string& code) {
        transport.send(connection, text);
        transport.close(connection, kClosePolicy, code);
    }

    void onMessage(ConnectionId connection, const std::string& text) {
        Connection state;
        std::string served;
        bool late = false;
        {
            std::lock_guard lock(mutex);
            auto it = connections.find(connection);
            if (it == connections.end() || it->second.expired) {
                return;
            }
            // Past its deadline and not swept yet: its auth frame comes too late.
            if (lanAuthOverdue(it->second)) {
                it->second.expired = true;
                late = true;
            }
            state = it->second;
            served = sessionId;
        }
        if (late) {
            transport.close(connection, kClosePolicy, "auth_timeout");
            return;
        }
        const bool authenticated = state.authenticated;

        std::optional<Value> parsed;
        try {
            parsed = json::parse(text);
        } catch (const json::ParseError&) {
        }
        if (state.realtime) {
            onRealtimeMessage(connection, authenticated, state.lan, parsed);
            return;
        }
        const bool isObject = parsed && parsed->kind() == Value::Kind::object;
        const Value* requestIdMember = isObject ? stringMember(*parsed, "requestId") : nullptr;
        const Value requestId = requestIdMember != nullptr ? *requestIdMember : Value(nullptr);

        if (!authenticated) {
            const Value* type = isObject ? stringMember(*parsed, "type") : nullptr;
            if (type == nullptr || type->asString() != "auth") {
                reject(connection, failure(requestId, "unauthenticated", "authenticate first: {type:\"auth\", token}"),
                       "unauthenticated");
                return;
            }
            const Value* given = stringMember(*parsed, "token");
            // Credentials are per listener (m7-lan-mode): the LAN listener takes
            // paired client tokens only, the loopback listener the UI token only.
            const std::optional<LanCredential> lanClient =
                given != nullptr && state.lan ? lanSocketCredential(given->asString()) : std::nullopt;
            const bool valid =
                given != nullptr && (state.lan ? lanClient.has_value() : sameSecret(given->asString(), token));
            const auto refuse = [this, connection] {
                reject(connection,
                       jcs::canonicalize(Value(Object{{"type", Value("auth")},
                                                      {"ok", Value(false)},
                                                      {"error", errorValue("invalid_token", "wrong token")}})),
                       "invalid_token");
            };
            if (!valid) {
                refuse();
                return;
            }
            const Value* wantsEvents = parsed->find("events");
            const bool subscribe = wantsEvents != nullptr && wantsEvents->kind() == Value::Kind::boolean &&
                                   wantsEvents->asBool();
            // m5b-engine-plan-metadata: {client: {name}} names the UI client in
            // the actor of its plans; a malformed client is ignored.
            const Value* client = parsed->find("client");
            std::string name = detail::sanitizeClientName(
                client != nullptr && client->kind() == Value::Kind::object ? client->find("name") : nullptr,
                detail::kDefaultUiName);
            // A LAN client's plans are named from its paired name (Scopes).
            if (lanClient) {
                name = lanClient->name;
            }
            // Runs under the connection lock, which also guards sessionId.
            const auto reply = [this, lanClient](const StreamPosition& current) {
                Object out{{"type", Value("auth")},
                           {"ok", Value(true)},
                           {"sessionId", Value(sessionId)},
                           {"revision", Value(current.revision)},
                           {"documentHash", Value(current.documentHash)},
                           {"seq", Value(std::to_string(current.seq))},
                           {"meters", current.meters},
                           {"pendingTakes", current.pendingTakes},
                           {"about", aboutJson()}};
                if (lanClient) {
                    out.emplace_back("lan", lanClientJson(*lanClient));
                }
                return jcs::canonicalize(Value(std::move(out)));
            };
            bool overdue = false;
            {
                std::lock_guard lock(mutex);
                auto it = connections.find(connection);
                if (it == connections.end()) {
                    return;
                }
                // Swept between its frame's arrival and here: its close was
                // asked for.
                if (it->second.expired) {
                    return;
                }
                if (lanAuthOverdue(it->second)) {
                    it->second.expired = true;
                    overdue = true;
                } else if (!lanClientGone(lanClient)) {
                    it->second.authenticated = true;
                    it->second.clientName = std::move(name);
                    it->second.lanClient = lanClient;
                    // Under the connection lock, so a close cannot leave an outbox
                    // behind; the stream sends the reply before any event.
                    if (subscribe) {
                        events.subscribe(connection, reply);
                    } else {
                        transport.send(connection, reply(events.position()));
                    }
                    // A LAN socket leaves its listener's reserve of
                    // unauthenticated connections.
                    if (state.lan) {
                        transport.authenticated(connection);
                    }
                    return;
                }
            }
            // Past its deadline, or revoked between its token's acceptance and
            // here: neither registered nor subscribed. Outside the lock: a close
            // may call onClose.
            if (overdue) {
                transport.close(connection, kClosePolicy, "auth_timeout");
                return;
            }
            refuse();
            return;
        }

        if (!isObject) {
            transport.send(connection, failure(nullptr, "bad_request", "a request is a JSON object"));
            return;
        }
        if (requestIdMember == nullptr) {
            transport.send(connection, failure(nullptr, "bad_request", "a request needs a string requestId"));
            return;
        }
        const Value* targetSession = stringMember(*parsed, "sessionId");
        if (targetSession == nullptr) {
            transport.send(connection, failure(requestId, "bad_request", "a request needs a string sessionId"));
            return;
        }
        const Value* method = stringMember(*parsed, "method");
        if (method == nullptr) {
            transport.send(connection, failure(requestId, "bad_request", "a request needs a string method"));
            return;
        }
        Value params = Value(Object{});
        if (const Value* given = parsed->find("params")) {
            if (given->kind() != Value::Kind::object) {
                transport.send(connection, failure(requestId, "bad_request", "params must be an object"));
                return;
            }
            params = *given;
        }
        std::optional<std::string> expectedRevision;
        if (const Value* expected = parsed->find("expectedRevision")) {
            if (expected->kind() != Value::Kind::string) {
                transport.send(connection, failure(requestId, "bad_request", "expectedRevision must be a string"));
                return;
            }
            expectedRevision = expected->asString();
        }
        if (targetSession->asString() != served) {
            transport.send(connection, failure(requestId, "session_mismatch", "this server serves session " + served));
            return;
        }
        Pending pending{connection, requestIdMember->asString(), served, method->asString(),
                        std::move(params), std::move(expectedRevision), {}, std::nullopt};
        pending.clientName = state.clientName;
        pending.lan = state.lanClient;
        if (!inbox.tryPush(std::move(pending))) {
            transport.send(connection, failure(requestId, "queue_full", "the command inbox is full; retry"));
        }
    }

    // Command thread: a revision the method just committed on main. The
    // event goes out after the response (handle() flushes after sending it).
    std::string published(const Pending& request, const command::Revision& revision) {
        std::string response = success(request.requestId, Value(Object{{"revision", revisionJson(revision)}}));
        events.publishRevision(revision);
        if (options.auditionPort != nullptr) {
            options.auditionPort->mainCommitted();
        }
        return response;
    }

    const command::Plan& requirePlan(const std::string& planHash) const {
        const command::Plan* plan = session->plans().find(planHash);
        if (plan == nullptr) {
            throw command::CommandError("not_found", "no plan " + planHash);
        }
        return *plan;
    }

    command::BranchId requireOpenBranch(const Value& params, std::string_view method) const {
        const std::string& branch = requireString(params, "branch", method);
        if (!session->history().isOpen(branch)) {
            throw command::CommandError("not_found", "no open proposal branch " + branch);
        }
        return branch;
    }

    AuditionPort& requirePort() const {
        if (options.auditionPort == nullptr) {
            throw ProtocolError("audition_unavailable", "this engine host has no auditioner");
        }
        return *options.auditionPort;
    }

    TransportPort& requireTransport() const {
        if (options.transportPort == nullptr) {
            throw ProtocolError("not_supported", "this engine host has no transport");
        }
        return *options.transportPort;
    }

    // Protocol v0 item 46: features.mainOutput, testTone and inputMeters.
    bool deviceIo() const { return options.transportPort != nullptr && options.transportPort->deviceIo(); }
    TransportPort& requireDeviceIo() const {
        if (!deviceIo()) {
            throw ProtocolError("not_supported", "this engine host has no device output or input choice");
        }
        return *options.transportPort;
    }

    RecordPort& requireRecordPort() const {
        if (options.recordPort == nullptr) {
            throw ProtocolError("not_supported", "this engine host does not record");
        }
        return *options.recordPort;
    }

    // record.recover_take {takeId, accept, trackId?}: accepted, a job whose result is
    // the revision that committed the take (on trackId when given), queued here,
    // prepared on the jobs worker and committed by finishRecovers(); rejected, the
    // take in trash/. A repeat answers the same: the job until it failed.
    std::string recordRecoverTake(const Pending& request) {
        const std::string_view method = "record.recover_take";
        RecordPort& recordPort = requireRecordPort();
        const std::string& takeId = requireString(request.params, "takeId", method);
        const bool accept = requireBool(request.params, "accept", method);
        const std::optional<std::string> trackId = optionalString(request.params, "trackId", method);
        const auto known = recoverJobs.find(takeId);
        const std::optional<detail::JobState> state =
            known != recoverJobs.end() ? jobs.state(known->second) : std::nullopt;
        if (!accept) {
            if (state == detail::JobState::queued || state == detail::JobState::running) {
                throw ProtocolError("invalid_state", "take " + takeId + " is being recovered");
            }
            recordPort.discardPending(takeId);
            refreshPendingTakes();
            return success(request.requestId, Value(Object{{"takeId", Value(takeId)}, {"trashed", Value(true)}}));
        }
        std::string jobId;
        if (state && *state != detail::JobState::failed) {
            jobId = known->second;
        } else if (const command::Revision* committed = recordPort.checkRecover(takeId, trackId)) {
            jobId = jobs.recordDone(std::string(method), recoverResult(takeId, *committed));
        } else {
            detail::RecoverRequest job;
            job.bundle = session->bundlePath();
            job.takeId = takeId;
            job.trackId = trackId;
            job.prepare = options.prepareTake;
            job.owner = session;
            jobId = jobs.startRecover(std::move(job));
        }
        recoverJobs.insert_or_assign(takeId, jobId);
        const std::optional<Value> status = jobs.status(jobId);
        return success(request.requestId, Value(Object{{"jobId", Value(jobId)},
                                                       {"kind", Value(std::string(method))},
                                                       {"state", *status->find("state")}}));
    }

    static Value recoverResult(const std::string& takeId, const command::Revision& revision) {
        return Value(Object{{"revision", revisionJson(revision)}, {"takeId", Value(takeId)}});
    }

    // What follows a job's commit: subscribers and the sound hear of it. The
    // revision is journaled, so a failure here neither fails the job nor takes back
    // a file the revision names.
    template <class Publish>
    void followJobCommit(const Publish& publish) {
        try {
            publish();
            if (options.auditionPort != nullptr) {
                options.auditionPort->mainCommitted();
            }
        } catch (const std::exception&) {
            // The sound follows at main's next commit.
        }
    }

    // Command thread: commits the takes the worker prepared, each as a revision. A
    // refused one stays pending.
    void finishRecovers() {
        for (detail::FinishedRecover& finished : jobs.takeFinishedRecovers()) {
            if (finished.owner != session || options.recordPort == nullptr) {
                session::discardPrepared(finished.prepared);
                jobs.fail(finished.jobId, "cancelled", "the session changed before the take's commit");
                continue;
            }
            const auto refuse = [&](std::string code, const std::exception& error) {
                session::discardPrepared(finished.prepared);
                jobs.fail(finished.jobId, std::move(code), error.what());
            };
            // A pointer, not a reference: GCC's -Wdangling-reference.
            const command::Revision* committed = nullptr;
            try {
                committed = &options.recordPort->commitRecovered(finished.prepared, finished.trackId, options.actor,
                                                                 options.clock());
            } catch (const command::CommandError& e) {
                refuse(e.code(), e);
            } catch (const session::SessionError& e) {
                refuse(e.code(), e);
            } catch (const TransportPortError& e) {
                refuse(e.code(), e);
            } catch (const std::exception& e) {
                refuse("internal_error", e);
            }
            if (committed != nullptr) {
                followJobCommit([&] { publishHeadIfMoved(); });
                refreshPendingTakes();
                jobs.complete(finished.jobId, recoverResult(finished.prepared.manifest.takeId, *committed));
            }
        }
    }

    // The pending takes the auth reply and session.sync list: the record
    // port's, or without one what the bundle holds. A take whose manifest cannot
    // be read leaves the list as it was.
    void refreshPendingTakes() {
        std::vector<PendingTake> takes;
        try {
            if (options.recordPort != nullptr) {
                takes = options.recordPort->pendingTakes();
            } else {
                for (const session::TakeManifest& manifest : session::pendingTakes(session->bundlePath())) {
                    PendingTake take;
                    take.takeId = manifest.takeId;
                    take.trackId = manifest.trackId;
                    take.kind = std::string(session::takeKindName(manifest.kind));
                    take.channels = manifest.channels;
                    take.sampleRate = manifest.sampleRate;
                    if (manifest.startPosition) {
                        take.startFrame = *manifest.startPosition - manifest.recordOffset;
                    }
                    take.endedBy = manifest.endedBy;
                    take.overflows = manifest.overflows;
                    takes.push_back(std::move(take));
                }
            }
        } catch (const std::exception&) {
            return;
        }
        events.setPendingTakes(pendingTakesJson(takes));
    }

    // A revision the engine host committed itself (a recording's end) reaches
    // subscribers as session.changed, once.
    void publishHeadIfMoved() {
        const command::Revision& head = session->history().head();
        if (head.envelope.id != events.position().revision) {
            events.publishRevision(head);
            refreshMediaTable();
        }
    }

    // The record state as last published (nothing before the first look).
    std::optional<RecordState> publishedRecord_;

    // Command thread, after every request and around them in every pump:
    // record.changed when the port's record state differs from what was last
    // published. A recording that ended or committed has its commit published
    // first, and the pending takes are read again.
    void syncRecordState() {
        if (options.recordPort == nullptr) {
            return;
        }
        RecordState now = options.recordPort->recordState();
        if (!publishedRecord_) {
            publishedRecord_ = std::move(now);
            return;
        }
        if (now == *publishedRecord_) {
            return;
        }
        const bool ended =
            (publishedRecord_->recording && !now.recording) || (publishedRecord_->committing && !now.committing);
        publishedRecord_ = now;
        if (ended) {
            publishHeadIfMoved();
            refreshPendingTakes();
        }
        events.publish("record.changed", recordStateJson(now));
    }

    // Command thread, in every pump (Protocol v0 item 39): the client lists again.
    void syncDeviceList() {
        if (options.transportPort != nullptr && options.transportPort->takeDevicesChanged()) {
            events.publish("engine.devices_changed", Object{});
        }
    }

    // The propose-scope methods that end a running recording (and commit it).
    static bool endsRecording(const std::string& method) {
        return method == "transport.stop" || method == "transport.locate";
    }

    bool recordingNow() const { return options.recordPort != nullptr && options.recordPort->recordState().recording; }

    // The methods that can end a recording, and with it commit a revision.
    static bool touchesRecording(const std::string& method) {
        return method == "transport.stop" || method == "transport.record" || method == "record.arm" ||
               method == "record.recover_take" || method == "engine.select_device";
    }

    Value inspectJson() const {
        const auto& history = session->history();
        Object out{{"revision", Value(history.head().envelope.id)},
                   {"documentHash", Value(hash::formatHash(history.head().envelope.documentHash))},
                   {"revisions", Value(static_cast<double>(history.revisions().size()))},
                   {"branches", stringArray(history.branches())}};
        if (options.auditionPort != nullptr) {
            const HeardMark mark = heardSide();
            out.emplace_back("heard", Value(heardName(mark)));
            // Protocol v0 item 47: which take, while one is heard.
            if (mark.take) {
                out.emplace_back("take", Value(Object{{"trackId", Value(mark.take->trackId)},
                                                      {"lane", Value(static_cast<int>(mark.take->lane))}}));
            }
        }
        return Value(std::move(out));
    }

    Value pluginsFeatureJson() const {
        if (options.pluginPort == nullptr) {
            return Value(false);
        }
        Array flags;
        for (const std::string_view flag : kPluginFlags) {
            flags.push_back(Value(std::string(flag)));
        }
        return Value(Object{{"formats", stringArray(options.pluginPort->formats())}, {"flags", Value(std::move(flags))}});
    }

    // m6a-precision: {precision: {builtin, and each hosted format}}, from the
    // one table in siann-host-api.
    Value automationFeatureJson() const {
        std::vector<std::string> hosted;
        if (options.pluginPort != nullptr) {
            hosted = options.pluginPort->formats();
        }
        Object precision;
        for (const host::AutomationPrecision& row : host::kAutomationPrecision) {
            if (row.target == "builtin" || std::find(hosted.begin(), hosted.end(), row.target) != hosted.end()) {
                precision.emplace_back(std::string(row.target), Value(std::string(row.precision)));
            }
        }
        return Value(Object{{"precision", Value(std::move(precision))}});
    }

    PluginPort& requirePluginPort() const {
        if (options.pluginPort == nullptr) {
            throw ProtocolError("not_supported", "this engine host has no plugin hosts");
        }
        return *options.pluginPort;
    }

    // engine.status, with plugins[] when there is a plugin port.
    Value engineStatus() const {
        Object out = engineStatusJson(requireTransport().status()).asObject();
        if (options.pluginPort != nullptr) {
            Array plugins;
            for (const PluginStatus& plugin : options.pluginPort->plugins()) {
                plugins.push_back(pluginStatusJson(plugin));
            }
            out.emplace_back("plugins", Value(std::move(plugins)));
        }
        // Protocol v0 item 29: the MCP sessions' agents.
        Array agentList;
        for (const detail::AgentView& agent : agents.snapshot()) {
            agentList.push_back(detail::agentJson(agent));
        }
        out.emplace_back("agents", Value(std::move(agentList)));
        return Value(std::move(out));
    }

    // plugin.instantiate (Jobs v0, plugins): a job that runs inside the request
    // on the command thread. Its completion command, plugin.insert, enters the
    // history after the state blob is durable.
    std::string pluginInstantiate(const Pending& request) {
        const std::string_view method = "plugin.instantiate";
        const std::string kind(method);
        PluginPort& plugins = requirePluginPort();
        PluginInstantiateRequest wanted;
        // Exactly one owner, a track or a bus (m5b-engine-buses-sends), or the
        // master, given only as true (m6c-engine-master-channel).
        const std::optional<std::string> trackId = optionalString(request.params, "trackId", method);
        const std::optional<std::string> busId = optionalString(request.params, "busId", method);
        const Value* masterParam = request.params.find("master");
        if (masterParam != nullptr && (masterParam->kind() != Value::Kind::boolean || !masterParam->asBool())) {
            throw ProtocolError("invalid_params", "plugin.instantiate: master must be true when given");
        }
        const bool onMaster = masterParam != nullptr;
        if (static_cast<int>(trackId.has_value()) + static_cast<int>(busId.has_value()) + static_cast<int>(onMaster) !=
            1) {
            throw ProtocolError("invalid_params", "plugin.instantiate takes exactly one of trackId, busId or master");
        }
        wanted.trackId = trackId.value_or("");
        wanted.busId = busId.value_or("");
        wanted.master = onMaster;
        const Value* index = request.params.find("index");
        if (index == nullptr || index->kind() != Value::Kind::number || index->asNumber() < 0 ||
            index->asNumber() > 1e9 || index->asNumber() != static_cast<double>(static_cast<std::int64_t>(index->asNumber()))) {
            throw ProtocolError("invalid_params", "plugin.instantiate: index must be a non-negative integer");
        }
        wanted.index = static_cast<std::int64_t>(index->asNumber());
        const Value* descriptor = request.params.find("descriptor");
        if (descriptor == nullptr || descriptor->kind() != Value::Kind::object) {
            throw ProtocolError("invalid_params", "plugin.instantiate needs a descriptor object");
        }
        for (const auto& [key, value] : descriptor->asObject()) {
            (void)value;
            if (key != "format" && key != "path" && key != "uid" && key != "name") {
                throw ProtocolError("invalid_params", "plugin.instantiate: unknown descriptor field " + key);
            }
        }
        wanted.descriptor.format = requireString(*descriptor, "format", method);
        const std::string& format = wanted.descriptor.format;
        if (format != "clap" && format != "vst3" && format != "au" && format != "lv2") {
            throw ProtocolError("invalid_params", "plugin.instantiate: format must be clap, vst3, au or lv2");
        }
        wanted.descriptor.path = optionalString(*descriptor, "path", method).value_or("");
        wanted.descriptor.uid = optionalString(*descriptor, "uid", method).value_or("");
        wanted.descriptor.name = optionalString(*descriptor, "name", method).value_or("");
        if (wanted.descriptor.path.empty() && wanted.descriptor.uid.empty()) {
            throw ProtocolError("invalid_params", "plugin.instantiate: the descriptor needs a path or a uid");
        }
        // Refused where it enters, before any plugin host is reached (Protocol v0 item 21).
        if (const auto refused = model::pluginPathRefusal(wanted.descriptor.path, session->bundlePath())) {
            throw ProtocolError("invalid_params", "plugin.instantiate: the path is refused (" + *refused +
                                                      "): plugins load from registered installs only");
        }
        wanted.stateBlob = optionalString(request.params, "stateBlob", method);
        if (wanted.stateBlob && !model::isStateBlobHash(*wanted.stateBlob)) {
            throw ProtocolError("invalid_params", "plugin.instantiate: stateBlob must be sha256:<64 lowercase hex>");
        }
        const model::Document& head = session->history().head().document;
        if (trackId && head.track(wanted.trackId) == nullptr) {
            throw command::CommandError("not_found", "no track with id " + wanted.trackId);
        }
        if (busId && head.bus(wanted.busId) == nullptr) {
            throw command::CommandError("not_found", "no bus with id " + wanted.busId);
        }
        wanted.slotId = nextSlotId(session->history());

        PluginInstantiateResult loaded;
        try {
            loaded = plugins.instantiate(wanted);
        } catch (const PluginPortError& error) {
            std::string jobId = jobs.recordFailed(kind, error.code(), error.what());
            return success(request.requestId,
                           Value(Object{{"jobId", Value(std::move(jobId))},
                                        {"kind", Value(kind)},
                                        {"state", Value("failed")},
                                        {"error", errorValue(error.code(), error.what())}}));
        }

        // The blob first, durably; then the command that names it.
        std::optional<std::string> blob = wanted.stateBlob;
        if (!blob && loaded.state) {
            const std::string bytes(loaded.state->begin(), loaded.state->end());
            blob = hash::formatHash(hash::sha256(bytes));
            const std::filesystem::path directory = session->bundlePath() / "blobs";
            io::createDirectoriesDurable(directory);
            io::writeFileAtomic(directory / blob->substr(7), bytes);
        }
        // The name the plugin reports is the plugin's text, not the agent's:
        // stripped of control and display-unsafe characters, never refused.
        PluginDescriptorInfo probed = loaded.descriptor;
        probed.name = model::withoutUnsafeCharacters(probed.name);
        const Value insert(Object{{"op", Value("plugin.insert")},
                                  onMaster ? std::make_pair(std::string("master"), Value(true))
                                           : std::make_pair(std::string(busId ? "busId" : "trackId"),
                                                            Value(busId ? wanted.busId : wanted.trackId)),
                                  {"index", Value(static_cast<double>(wanted.index))},
                                  {"slotId", Value(wanted.slotId)},
                                  {"descriptor", descriptorJson(probed)},
                                  {"stateBlob", blob ? Value(*blob) : Value(nullptr)}});
        model::PluginSlot slot;
        slot.id = wanted.slotId;
        slot.trackId = wanted.trackId;
        slot.busId = wanted.busId;
        slot.master = wanted.master;
        slot.format = probed.format;
        slot.uid = probed.uid;
        slot.name = probed.name;
        slot.path = probed.path;
        slot.stateBlob = blob;
        const command::Revision* revision = nullptr;
        try {
            revision = &session->commit({command::Command::fromJson(insert)}, options.actor, options.clock());
        } catch (...) {
            plugins.settle(slot, false);
            throw;
        }
        plugins.settle(*revision->document.pluginSlot(wanted.slotId), true);

        Value result(Object{{"revision", Value(revision->envelope.id)},
                            {"slotId", Value(wanted.slotId)},
                            {"descriptor", descriptorJson(probed)},
                            {"stateBlob", blob ? Value(*blob) : Value(nullptr)},
                            {"latencyFrames", Value(loaded.latencyFrames)},
                            {"tailFrames", Value(loaded.tailFrames)},
                            {"capabilities", capabilityJson(loaded.capabilities)}});
        std::string jobId = jobs.recordDone(kind, result);
        std::string response = success(request.requestId, Value(Object{{"jobId", Value(std::move(jobId))},
                                                                         {"kind", Value(kind)},
                                                                         {"state", Value("done")},
                                                                         {"result", std::move(result)}}));
        events.publishRevision(*revision);
        if (options.auditionPort != nullptr) {
            options.auditionPort->mainCommitted();
        }
        return response;
    }

    // plugin.set_parameter (Protocol v0 item 20): no document change, no revision,
    // no event; the value lives in the instance until its state is next captured.
    std::string pluginSetParameter(const Pending& request) {
        const std::string_view method = "plugin.set_parameter";
        PluginPort& plugins = requirePluginPort();
        const std::string& slotId = requireString(request.params, "slotId", method);
        const std::string& paramId = requireString(request.params, "paramId", method);
        const Value* value = request.params.find("value");
        if (value == nullptr || value->kind() != Value::Kind::number || !(value->asNumber() >= 0.0) ||
            value->asNumber() > 1.0) {
            throw ProtocolError("invalid_params", "plugin.set_parameter needs a normalized number value, 0 to 1");
        }
        plugins.setParameter(slotId, paramId, value->asNumber());
        return success(request.requestId, Value(Object{{"slotId", Value(slotId)},
                                                       {"paramId", Value(paramId)},
                                                       {"value", Value(value->asNumber())}}));
    }

    // plugin.registry and plugin.approve (Protocol v0 item 21): which installs may
    // load. No document change; never MCP tools.
    static Value registryEntryJson(const PluginRegistryEntry& entry) {
        return Value(Object{{"format", Value(entry.format)},
                            {"path", Value(entry.path)},
                            {"uid", entry.uid ? Value(*entry.uid) : Value(nullptr)},
                            {"name", Value(entry.name)},
                            {"approved", Value(entry.approved)}});
    }

    std::string pluginRegistry(const Pending& request) {
        PluginPort& plugins = requirePluginPort();
        Array out;
        for (const PluginRegistryEntry& entry : plugins.registry()) {
            out.push_back(registryEntryJson(entry));
        }
        return success(request.requestId, Value(Object{{"plugins", Value(std::move(out))}}));
    }

    std::string pluginApprove(const Pending& request) {
        const std::string_view method = "plugin.approve";
        PluginPort& plugins = requirePluginPort();
        const std::string& format = requireString(request.params, "format", method);
        if (format != "clap" && format != "vst3" && format != "au" && format != "lv2") {
            throw ProtocolError("invalid_params", "plugin.approve: format must be clap, vst3, au or lv2");
        }
        const std::string& path = requireString(request.params, "path", method);
        const Value* approved = request.params.find("approved");
        if (approved == nullptr || approved->kind() != Value::Kind::boolean) {
            throw ProtocolError("invalid_params", "plugin.approve needs a boolean approved");
        }
        // Which plugin of a library holding several (follow-up of PR #70).
        const std::optional<std::string> uid = optionalString(request.params, "uid", method);
        if (uid && uid->empty()) {
            throw ProtocolError("invalid_params", "plugin.approve: uid must not be empty");
        }
        return success(request.requestId, registryEntryJson(plugins.approve(format, path, approved->asBool(), uid)));
    }

    // ---- fader gestures (Protocol v0 item 24, docs/schemas/protocol-gestures-v0.md) ----

    std::chrono::steady_clock::time_point steadyNow() const {
        return options.steadyClock ? options.steadyClock() : std::chrono::steady_clock::now();
    }

    GesturePort& requireGesturePort() const {
        if (options.gesturePort == nullptr) {
            throw ProtocolError("not_supported", "this engine host has no fader gestures");
        }
        return *options.gesturePort;
    }

    // The gesture `request`'s connection holds on `target`, renewed.
    Lease& ownedLease(const Pending& request, const GestureTarget& target) {
        auto it = leases.find(leaseKey(target));
        if (it == leases.end()) {
            throw ProtocolError("no_gesture", "no gesture is open on " + target.ref() + " " + target.param);
        }
        if (it->second.owner != request.connection) {
            throw ProtocolError("gesture_held", "another connection holds a gesture on " + target.ref());
        }
        it->second.renewed = steadyNow();
        return it->second;
    }

    // A revision a gesture committed, on main or on the heard proposal branch.
    void publishCommit(const command::Revision& revision) {
        if (revision.branch) {
            events.publishBranchRevision(revision);
            if (options.auditionPort != nullptr) {
                options.auditionPort->branchCommitted(*revision.branch);
            }
            return;
        }
        events.publishRevision(revision);
        if (options.auditionPort != nullptr) {
            options.auditionPort->mainCommitted();
        }
    }

    void publishEnded(const GestureTarget& target, std::string_view reason, double startValue, double value,
                      const command::Revision* committed) {
        events.publish("gesture.ended",
                       Object{{"target", targetJson(target)},
                              {"reason", Value(std::string(reason))},
                              {"startValue", Value(startValue)},
                              {"value", Value(value)},
                              {"committed", committed != nullptr ? Value(committed->envelope.id) : Value(nullptr)}});
    }

    // Ends a lease through the port, committing its last value. A commit that
    // throws closes it as cancelled, and the exception propagates.
    GestureEnd closeLease(const std::string& key, std::string_view reason) {
        const Lease lease = leases.at(key);
        leases.erase(key);
        GestureEnd end;
        try {
            end = requireGesturePort().end(lease.target, options.actor, options.clock());
        } catch (...) {
            publishEnded(lease.target, "cancelled", lease.startValue, lease.startValue, nullptr);
            throw;
        }
        if (end.revision != nullptr) {
            publishCommit(*end.revision);
        }
        publishEnded(lease.target, reason, end.startValue, end.value, end.revision);
        return end;
    }

    // The lease's end without a requester: failures were published as cancelled.
    void closeQuietly(const std::string& key, std::string_view reason) {
        try {
            closeLease(key, reason);
        } catch (...) {
        }
    }

    // Command thread: leases not renewed for gestureLeaseMs.
    void expireLeases() {
        if (leases.empty()) {
            return;
        }
        const auto now = steadyNow();
        std::vector<std::string> expired;
        for (const auto& [key, lease] : leases) {
            if (now - lease.renewed >= options.gestureLeaseMs) {
                expired.push_back(key);
            }
        }
        for (const std::string& key : expired) {
            closeQuietly(key, "lease_expired");
        }
    }

    // Command thread: a connection closed; its gestures end at once, and so
    // does a plan preview it started (m5c-engine-audition-ticked).
    void endConnection(ConnectionId connection) {
        // Protocol v0 item 46: a close counts as engine.input_meters {enabled: false}.
        if (inputMeterAskers_.erase(connection) > 0 && inputMeterAskers_.empty() && options.transportPort != nullptr) {
            try {
                options.transportPort->setInputMeters(false);
            } catch (const std::exception&) {
                // the meters stop with the device anyway
            }
        }
        if (previewOwner_ && previewOwner_->agentId.empty() && previewOwner_->connection == connection) {
            endPreview();
        }
        std::vector<std::string> owned;
        for (const auto& [key, lease] : leases) {
            if (lease.owner == connection) {
                owned.push_back(key);
            }
        }
        for (const std::string& key : owned) {
            closeQuietly(key, "disconnected");
        }
    }

    // session.open: the old session's gestures go with its engine, uncommitted.
    void dropLeases() {
        for (const auto& [key, lease] : leases) {
            (void)key;
            publishEnded(lease.target, "cancelled", lease.startValue, lease.startValue, nullptr);
        }
        leases.clear();
    }

    std::string gestureBegin(const Pending& request) {
        const std::string_view method = "gesture.begin";
        GesturePort& gestures = requireGesturePort();
        const GestureTarget target = requireTarget(request.params, method);
        auto it = leases.find(leaseKey(target));
        if (it != leases.end()) {
            if (it->second.owner == request.connection) {
                throw ProtocolError("gesture_open", "this connection already holds a gesture on " + target.ref());
            }
            throw ProtocolError("gesture_held", "another connection holds a gesture on " + target.ref());
        }
        const double startValue = gestures.begin(target);
        leases.emplace(leaseKey(target), Lease{request.connection, target, startValue, steadyNow()});
        return success(request.requestId,
                       Value(Object{{"target", targetJson(target)},
                                    {"startValue", Value(startValue)},
                                    {"leaseMs", Value(static_cast<double>(options.gestureLeaseMs.count()))}}));
    }

    std::string gestureUpdate(const Pending& request) {
        const std::string_view method = "gesture.update";
        GesturePort& gestures = requireGesturePort();
        const GestureTarget target = requireTarget(request.params, method);
        const double value = *gestureValue(request.params, method, target, true);
        ownedLease(request, target);
        gestures.update(target, value);
        return success(request.requestId, Value(Object{}));
    }

    std::string gestureHold(const Pending& request) {
        requireGesturePort();
        ownedLease(request, requireTarget(request.params, "gesture.hold"));
        return success(request.requestId, Value(Object{}));
    }

    std::string gestureEnd(const Pending& request) {
        const std::string_view method = "gesture.end";
        GesturePort& gestures = requireGesturePort();
        const GestureTarget target = requireTarget(request.params, method);
        const std::optional<double> value = gestureValue(request.params, method, target, false);
        ownedLease(request, target);
        if (value) {
            gestures.update(target, *value);
        }
        const GestureEnd end = closeLease(leaseKey(target), "ended");
        Object result{{"target", targetJson(target)},
                      {"startValue", Value(end.startValue)},
                      {"value", Value(end.value)},
                      {"revision", end.revision != nullptr ? revisionJson(*end.revision) : Value(nullptr)}};
        if (end.writing) {
            result.emplace_back("writing", Value(true));  // m6a-write-passes: the pass commits later
        }
        return success(request.requestId, Value(std::move(result)));
    }

    // ---- automation write passes (Protocol v0 item 37, docs/schemas/protocol-automation-v0.md) ----

    AutomationPort& requireAutomationPort() const {
        if (options.automationPort == nullptr) {
            throw ProtocolError("not_supported", "this engine host has no automation write passes");
        }
        return *options.automationPort;
    }

    // automation.arm {targets: [{ref, param}], mode, trim?}: the shape and the
    // pairs here; the entities, the 64 limit and the state in the port.
    std::string automationArm(const Pending& request) {
        const std::string_view method = "automation.arm";
        AutomationPort& automation = requireAutomationPort();
        onlyParams(request.params, {"targets", "mode", "trim"}, method);
        const Value* list = request.params.find("targets");
        if (list == nullptr || list->kind() != Value::Kind::array || list->asArray().empty() ||
            list->asArray().size() > 64) {
            throw ProtocolError("invalid_params", "automation.arm: targets is an array of 1 to 64 {ref, param}");
        }
        std::vector<AutomationTarget> targets;
        for (const Value& item : list->asArray()) {
            if (item.kind() != Value::Kind::object) {
                throw ProtocolError("invalid_params", "automation.arm: a target is {ref, param}");
            }
            onlyParams(item, {"ref", "param"}, method);
            const Value* ref = stringMember(item, "ref");
            const Value* param = stringMember(item, "param");
            if (ref == nullptr || param == nullptr) {
                throw ProtocolError("invalid_params", "automation.arm: a target is {ref, param}, two strings");
            }
            AutomationTarget target{ref->asString(), param->asString()};
            if (!command::isPassTarget(model::AutomationTarget{target.ref, target.param})) {
                throw ProtocolError("invalid_params",
                                    "automation.arm: a lane targets track:<id> or bus:<id> (gain, pan), send:<id> "
                                    "(level) or master:master (gain); " + target.ref + " " + target.param + " is none");
            }
            targets.push_back(std::move(target));
        }
        const std::string& modeName = requireString(request.params, "mode", method);
        ArmMode mode = ArmMode::off;
        if (modeName == "write") {
            mode = ArmMode::write;
        } else if (modeName == "touch") {
            mode = ArmMode::touch;
        } else if (modeName == "latch") {
            mode = ArmMode::latch;
        } else if (modeName != "off") {
            throw ProtocolError("invalid_params", "automation.arm: mode is off, write, touch or latch");
        }
        bool trim = false;
        if (const Value* given = request.params.find("trim")) {
            if (given->kind() != Value::Kind::boolean) {
                throw ProtocolError("invalid_params", "automation.arm: trim is a boolean");
            }
            trim = given->asBool();
        }
        if (trim && (mode == ArmMode::write || mode == ArmMode::off)) {
            throw ProtocolError("invalid_params", "automation.arm: trim arms a Touch or Latch pass");
        }
        try {
            return success(request.requestId, Value(armedJson(automation.arm(targets, mode, trim, options.actor))));
        } catch (const AutomationPortError& e) {
            throw ProtocolError(e.code(), e.what());
        }
    }

    std::string automationArmState(const Pending& request) {
        AutomationPort& automation = requireAutomationPort();
        onlyParams(request.params, {}, "automation.arm_state");
        return success(request.requestId, Value(armedJson(automation.armState())));
    }

    // The arm state as last published (nothing before the first look).
    std::optional<std::vector<ArmedTarget>> publishedArm_;

    // Command thread, after every request and once per pump: automation.armed
    // when the port's arm state differs from what was last published.
    void syncArmState() {
        if (options.automationPort == nullptr) {
            return;
        }
        std::vector<ArmedTarget> now = options.automationPort->armState();
        if (publishedArm_ && now == *publishedArm_) {
            return;
        }
        const bool first = !publishedArm_.has_value();
        publishedArm_ = std::move(now);
        if (!first) {
            events.publish("automation.armed", armedJson(*publishedArm_));
        }
    }

    // Command thread, at the start and the end of every pump: the passes the
    // engine host committed since, each after its revision's session.changed (or
    // its proposal's event), in commit order.
    void publishEndedPasses() {
        if (options.automationPort == nullptr) {
            return;
        }
        for (const PassEndedEvent& ended : options.automationPort->takeEndedPasses()) {
            if (ended.revision) {
                const command::Revision* revision = session->history().find(*ended.revision);
                if (revision != nullptr && (revision->branch || events.position().revision != revision->envelope.id)) {
                    publishCommit(*revision);
                }
            }
            Object payload{{"target", automationTargetJson(ended.target)},
                           {"laneId", Value(ended.laneId)},
                           {"mode", Value(std::string(armModeName(ended.mode)))},
                           {"trim", Value(ended.trim)},
                           // `committed`: an event's payload never reuses the envelope's `revision`.
                           {"committed", ended.revision ? Value(*ended.revision) : Value(nullptr)},
                           {"captured", Value(static_cast<double>(ended.captured))},
                           {"thinned", Value(static_cast<double>(ended.thinned))}};
            if (ended.errorCode) {
                payload.emplace_back("error", Value(Object{{"code", Value(*ended.errorCode)},
                                                           {"message", Value(ended.errorMessage)}}));
            }
            events.publish("automation.pass_ended", std::move(payload));
        }
    }

    std::string gestureCancel(const Pending& request) {
        GesturePort& gestures = requireGesturePort();
        const GestureTarget target = requireTarget(request.params, "gesture.cancel");
        const Lease lease = ownedLease(request, target);
        leases.erase(leaseKey(target));
        gestures.cancel(target);
        publishEnded(target, "cancelled", lease.startValue, lease.startValue, nullptr);
        return success(request.requestId, Value(Object{}));
    }

    // The render jobs' plugin sets, back on the command thread to be destroyed.
    void returnRenderInstances() {
        for (auto& instances : jobs.takeFinishedPlugins()) {
            if (options.pluginPort != nullptr) {
                options.pluginPort->destroyRenderInstances(std::move(instances));
            }
        }
    }

    Value capabilitiesJson(const Pending& request) const {
        Array methods;
        for (const std::string_view name : kMethods) {
            methods.push_back(Value(std::string(name)));
        }
        Value out = capabilitiesBody(std::move(methods));
        // m7-lan-mode: a LAN connection learns its own scope, so it can hide
        // what the scope denies; the server's check is what holds.
        if (request.lan) {
            Object fields = out.asObject();
            fields.emplace_back("lan", lanClientJson(*request.lan));
            out = Value(std::move(fields));
        }
        return out;
    }

    Value capabilitiesBody(Array methods) const {
        return Value(Object{
            {"about", aboutJson()},
            {"scope", Value(std::string(mcpScopeName(options.mcpScope)))},
            {"scopes", Value(Array{Value("propose"), Value("trusted")})},
            {"commands", commandNamesJson()},
            {"methods", Value(std::move(methods))},
            {"features", Value(Object{{"plans", Value(true)},
                                      {"proposals", Value(true)},
                                      {"audition", Value(options.auditionPort != nullptr)},
                                      // m5c-engine-audition-ticked: audition.preview.
                                      {"auditionPreview", Value(options.auditionPort != nullptr)},
                                      // Take audition (Protocol v0 item 47): audition.take.
                                      {"auditionTake", Value(options.auditionPort != nullptr)},
                                      {"transport", Value(options.transportPort != nullptr)},
                                      {"render", Value(true)},
                                      // m6c-bounce: render.bounce.
                                      {"bounce", Value(options.bouncePort != nullptr)},
                                      {"plugins", pluginsFeatureJson()},
                                      {"gestures", Value(options.gesturePort != nullptr)},
                                      {"peaks", Value(true)},
                                      {"locators", Value(true)},
                                      {"cycle", Value(options.transportPort != nullptr)},
                                      {"click", Value(options.transportPort != nullptr)},
                                      {"recording", Value(options.recordPort != nullptr)},
                                      // Protocol v0 item 34: with features.recording.
                                      {"punch", Value(options.recordPort != nullptr)},
                                      {"preroll", Value(options.recordPort != nullptr)},
                                      {"countIn", Value(options.recordPort != nullptr)},
                                      // m6b-loop-takes: with features.recording.
                                      {"loopRecording", Value(options.recordPort != nullptr)},
                                      // m6b-midi-record: with features.recording.
                                      {"midiRecording", Value(options.recordPort != nullptr)},
                                      {"monitoring", Value(options.recordPort != nullptr &&
                                                           options.recordPort->monitoringAvailable())},
                                      {"masterGain", Value(true)},
                                      // m6c-engine-master-channel: master.set_mute, plugin slots on the master.
                                      {"masterMute", Value(true)},
                                      {"masterInserts", Value(true)},
                                      // m6c-sidechain: plugin.set_sidechain, a slot's key source.
                                      {"sidechain", Value(true)},
                                      {"buses", Value(true)},
                                      {"sends", Value(true)},
                                      {"clipFades", Value(true)},
                                      // Protocol v0 item 36 (m6a-engine-clip-mute).
                                      {"clipMute", Value(true)},
                                      // Protocol v0 item 38 (m6b-clip-lane).
                                      {"clipLanes", Value(true)},
                                      // Protocol v0 item 40 (m6b-midi-model).
                                      {"midiClips", Value(true)},
                                      // Protocol v0 item 41 (m6b-midi-graph).
                                      {"midiPlayback", Value(true)},
                                      // Protocol v0 item 42 (m6b-midi-input).
                                      {"midiInput", Value(options.transportPort != nullptr)},
                                      {"markers", Value(true)},
                                      {"automationLanes", Value(true)},  // m6a-lanes
                                      // m6a-write-passes: automation.arm, automation.arm_state.
                                      {"automationWritePasses", Value(options.automationPort != nullptr)},
                                      {"automation", automationFeatureJson()},  // m6a-precision
                                      {"mediaImport", Value(Object{{"formats", Value(Array{Value("wav"), Value("flac")})}})},
                                      {"planMetadata", Value(true)},
                                      {"agents", Value(options.transportPort != nullptr)},
                                      // Protocol v0 item 31: engine.status load, the SLUD frame and its reset.
                                      {"load", Value(options.transportPort != nullptr)},
                                      {"loudness", Value(options.transportPort != nullptr)},
                                      {"agentRequests", Value(options.transportPort != nullptr)},
                                      // Protocol v0 item 39: engine.devices' details, engine.devices_changed.
                                      {"deviceInfo", Value(options.transportPort != nullptr)},
                                      {"deviceListEvents", Value(options.transportPort != nullptr &&
                                                                 options.transportPort->watchesDeviceList())},
                                      // Protocol v0 item 44: select_device's sampleRate and
                                      // bufferFrames, engine.open_control_panel.
                                      {"deviceConfig", Value(options.transportPort != nullptr)},
                                      {"deviceControlPanel", Value(options.transportPort != nullptr &&
                                                                   options.transportPort->controlPanels())},
                                      // Protocol v0 item 46 (m5c-engine-io): the three come together.
                                      {"mainOutput", Value(deviceIo())},
                                      {"testTone", Value(deviceIo())},
                                      {"inputMeters", Value(deviceIo())},
                                      // m7-lan-mode: the LAN listener and the lan.* methods.
                                      {"lan", Value(lan != nullptr)}})},
            {"limits", Value(Object{{"syncChunkEntities", Value(static_cast<double>(options.syncChunkEntities))},
                                    {"inboxCapacity", Value(static_cast<double>(options.inboxCapacity))},
                                    {"idempotencyCapacity", Value(static_cast<double>(options.idempotencyCapacity))},
                                    {"agentIdleMs", Value(static_cast<double>(options.agentIdleMs.count()))},
                                    {"agentsRetained", Value(static_cast<double>(options.agentsRetained))},
                                    {"agentRequestsPerAgent", Value(static_cast<double>(agentRequests.perAgent()))},
                                    {"agentRequestTextChars", Value(static_cast<double>(detail::kRequestTextMaxChars))},
                                    {"agentRequestWaitMs", Value(static_cast<double>(requestWaitLimit().count()))},
                                    {"agentRequestsClosedRetained",
                                     Value(static_cast<double>(detail::kRequestsClosedRetained))}})},
        });
    }

    std::string planSubmit(const Pending& request) {
        const std::string_view method = "plan.submit";
        for (const auto& member : request.params.asObject()) {
            if (std::find(std::begin(kPlanSubmitParams), std::end(kPlanSubmitParams), member.first) ==
                std::end(kPlanSubmitParams)) {
                throw ProtocolError("invalid_params",
                                    member.first == "actor"
                                        ? std::string("plan.submit: the actor is set by the engine, not the request")
                                        : "plan.submit: unknown param " + member.first);
            }
        }
        command::PlanMetadata metadata;
        metadata.title = planMetadataString(request.params, "title");
        metadata.intent = planMetadataString(request.params, "intent");
        command::checkPlanMetadata(metadata);
        // The credential's kind (Pending::scope is set for the MCP token only) and
        // the client's name; never read from the params.
        const bool fromMcp = request.scope.has_value();
        metadata.actor = command::PlanActor{
            fromMcp ? command::PlanActorKind::mcp : command::PlanActorKind::ui,
            !request.clientName.empty()
                ? request.clientName
                : std::string(fromMcp ? detail::kDefaultMcpName : detail::kDefaultUiName)};
        std::vector<command::Command> steps = commandList(request.params, "steps", method);
        std::vector<model::EntityRef> readSet;
        if (const Value* given = request.params.find("readSet")) {
            if (given->kind() != Value::Kind::array) {
                throw ProtocolError("invalid_params", "plan.submit: readSet must be an array of \"<type>:<id>\"");
            }
            for (const Value& entry : given->asArray()) {
                std::optional<model::EntityRef> ref;
                if (entry.kind() == Value::Kind::string) {
                    ref = parseRef(entry.asString());
                }
                if (!ref) {
                    throw ProtocolError("invalid_params", "plan.submit: readSet entries are \"<type>:<id>\"");
                }
                readSet.push_back(*ref);
            }
        }
        const std::string base =
            optionalString(request.params, "baseRevision", method).value_or(session->history().head().envelope.id);
        // Protocol v0 item 32: the request this plan answers, checked before
        // anything is stored. Only its addressee links a plan to it.
        std::optional<std::string> linked;
        if (const Value* given = request.params.find("request")) {
            if (given->kind() != Value::Kind::string) {
                throw ProtocolError("invalid_params", "plan.submit: request must be a request id");
            }
            if (!fromMcp) {
                throw ProtocolError("invalid_params", "plan.submit: only the agent a request is addressed to answers it");
            }
            const detail::AgentRequest* found = agentRequests.find(given->asString());
            if (found == nullptr) {
                throw ProtocolError("not_found", "no request " + given->asString());
            }
            if (!found->open() || found->agentId != request.agentId) {
                throw ProtocolError("request_not_open", "request " + given->asString() + " is not open for this agent");
            }
            linked = given->asString();
        }
        const std::size_t plansBefore = session->plans().size();
        const command::Plan& plan = session->submitPlan(std::move(steps), std::move(readSet), base, std::move(metadata));
        if (fromMcp && !request.agentId.empty()) {
            planSubmitters_.emplace(*plan.hashText, request.agentId);
        }
        // The plan's actor is fixed by its first submission: an identical
        // resubmission by another agent or client returns the stored plan and
        // does not make it the actor.
        if (const std::string key = actorKey(request); !key.empty() && session->plans().size() > plansBefore) {
            planActors_.emplace(*plan.hashText, key);
        }
        if (linked) {
            requestChanged(agentRequests.close(*linked, detail::RequestState::answered, *plan.hashText));
        }
        return success(request.requestId, plan.toJson());
    }

    // Protocol v0 item 32, agent requests. Command thread.

    // A parked agent.next_request and when its wait ends (on steadyClock).
    struct Waiter {
        Pending request;
        std::chrono::steady_clock::time_point deadline{};
    };
    std::map<std::string, Waiter, std::less<>> waiters_;  // by agent id: one per agent
    // (plan hash, agent id) for every plan an agent submitted in this session:
    // the plans agent.answer_request accepts from it.
    std::set<std::pair<std::string, std::string>> planSubmitters_;
    // Plan actors (security fix after m5b-protocol-parity; protocol-mcp-v0.md,
    // "Trust model"): plan hash -> the agent id whose submission stored it, and
    // proposal branch -> the agent id that proposed it. A propose-scoped MCP
    // caller rejects only the plans it is the actor of and discards only the
    // proposals of its plans or the ones it proposed (not_plan_actor otherwise).
    std::map<std::string, std::string, std::less<>> planActors_;
    std::map<command::BranchId, std::string, std::less<>> branchProposers_;
    // Who started the plan preview heard (m5c-engine-audition-ticked) or the
    // take heard (Protocol v0 item 47): a UI connection, or an MCP session's
    // agent (agentId set). Its end ends the preview or the take audition;
    // cleared once neither is heard and when another session is served.
    struct PreviewOwner {
        ConnectionId connection = 0;
        std::string agentId;
    };
    std::optional<PreviewOwner> previewOwner_;

    static bool proposeScoped(const Pending& request) {
        return request.scope.has_value() && *request.scope == McpScope::propose;
    }

    // The plan author's rule (Scopes v0) holds for a propose MCP credential and,
    // keyed on its clientId, for a LAN client with operate (m7-lan-mode).
    static bool authorScoped(const Pending& request) {
        return proposeScoped(request) || (request.lan && request.lan->scope == LanScope::operate);
    }

    // Who a plan or a proposal belongs to: the MCP agent, or "lan:<clientId>".
    static std::string actorKey(const Pending& request) {
        if (request.lan) {
            return "lan:" + request.lan->clientId;
        }
        return request.agentId;
    }

    bool actsFor(const Pending& request, const std::string& planHash) const {
        const auto it = planActors_.find(planHash);
        const std::string key = actorKey(request);
        return !key.empty() && it != planActors_.end() && it->second == key;
    }

    void requirePlanActor(const Pending& request, const std::string& planHash, std::string_view method) const {
        if (authorScoped(request) && !actsFor(request, planHash)) {
            throw ProtocolError("not_plan_actor", std::string(method) + ": plan " + planHash +
                                                      " was submitted by another client");
        }
    }

    void requireProposalActor(const Pending& request, const command::BranchId& branch,
                              std::string_view method) const {
        if (!authorScoped(request)) {
            return;
        }
        const auto proposer = branchProposers_.find(branch);
        const std::string key = actorKey(request);
        if (!key.empty() && proposer != branchProposers_.end() && proposer->second == key) {
            return;
        }
        if (const std::optional<std::string> plan = session->plans().proposedPlan(branch);
            plan && actsFor(request, *plan)) {
            return;
        }
        throw ProtocolError("not_plan_actor", std::string(method) + ": branch " + branch +
                                                  " was neither proposed by this agent nor made of its plan");
    }
    // The request states changed since the last publishRequestChanges().
    std::vector<detail::AgentRequest> requestChanges_;

    // ServerOptions::agentRequestWaitMs, clamped to at most mcpRequestTimeout
    // minus 1 s and at least 0, so a parked call is answered before the
    // transport answers request_timeout (item 15).
    std::chrono::milliseconds requestWaitLimit() const {
        using std::chrono::milliseconds;
        const milliseconds ceiling = std::max(options.mcpRequestTimeout - milliseconds(1'000), milliseconds(0));
        return std::max(std::min(options.agentRequestWaitMs, ceiling), milliseconds(0));
    }

    void requestChanged(detail::AgentRequest request) { requestChanges_.push_back(std::move(request)); }

    // agent.request_changed for each change, in order; after the request's
    // plan.changed and before the pump's agent.changed.
    void publishRequestChanges() {
        for (const detail::AgentRequest& request : requestChanges_) {
            events.publish("agent.request_changed", Object{{"request", detail::requestJson(request)}});
        }
        requestChanges_.clear();
    }

    bool agentConnected(const std::string& agentId) const {
        for (const detail::AgentView& agent : agents.snapshot()) {
            if (agent.id == agentId) {
                return agent.connected;
            }
        }
        return false;
    }

    // The context the engine stamps on a request: the UI's selection, and the
    // engine state the client cannot forge.
    Value requestContext(Value selection) const {
        const command::Revision& head = session->history().head();
        std::optional<Value> locators =
            entityJson(head.document, model::EntityRef{model::EntityType::locators, std::string(model::kLocatorsId)});
        return Value(Object{{"selection", std::move(selection)},
                            {"locators", locators ? std::move(*locators) : Value(nullptr)},
                            {"cursor", options.transportPort != nullptr
                                           ? decimal(options.transportPort->status().position)
                                           : Value(nullptr)},
                            {"headRevision", Value(head.envelope.id)}});
    }

    static Value requestResult(const detail::AgentRequest& request) {
        return Value(Object{{"request", detail::requestJson(request)}});
    }

    // agent.request {agentId, text, selection?} (the UI credential).
    std::string agentRequest(const Pending& request) {
        const std::string_view method = "agent.request";
        onlyParams(request.params, {"agentId", "text", "selection"}, method);
        const std::string& agentId = requireString(request.params, "agentId", method);
        const std::string& text = requireString(request.params, "text", method);
        Value selection = selectionJson(request.params, method);
        detail::checkRequestText(text, "agent.request: text");
        if (!agentConnected(agentId)) {
            throw ProtocolError("agent_not_connected", "no connected agent " + agentId);
        }
        const detail::AgentRequest queued =
            agentRequests.queue(agentId, text, requestContext(std::move(selection)), options.clock());
        requestChanged(queued);
        return success(request.requestId, requestResult(queued));
    }

    // agent.cancel_request {request} (the UI credential).
    std::string agentCancelRequest(const Pending& request) {
        const std::string_view method = "agent.cancel_request";
        onlyParams(request.params, {"request"}, method);
        const std::string& id = requireString(request.params, "request", method);
        const detail::AgentRequest* found = agentRequests.find(id);
        if (found == nullptr) {
            throw ProtocolError("not_found", "no request " + id);
        }
        if (!found->open()) {
            throw ProtocolError("request_not_open", "request " + id + " is closed");
        }
        detail::AgentRequest closed = agentRequests.close(id, detail::RequestState::cancelled);
        requestChanged(closed);
        return success(request.requestId, requestResult(closed));
    }

    // agent.requests {} (the UI credential).
    std::string agentRequestList(const Pending& request) const {
        onlyParams(request.params, {}, "agent.requests");
        Array out;
        for (const detail::AgentRequest& entry : agentRequests.list()) {
            out.push_back(detail::requestJson(entry));
        }
        return success(request.requestId, Value(Object{{"requests", Value(std::move(out))}}));
    }

    // agent.answer_request {request, plan} | {request, message} | {request,
    // decline: true, message?} (the MCP credential).
    std::string agentAnswerRequest(const Pending& request) {
        const std::string_view method = "agent.answer_request";
        onlyParams(request.params, {"request", "plan", "message", "decline"}, method);
        const std::string& id = requireString(request.params, "request", method);
        const Value* plan = request.params.find("plan");
        const Value* message = request.params.find("message");
        const Value* decline = request.params.find("decline");
        if (decline != nullptr && (decline->kind() != Value::Kind::boolean || !decline->asBool())) {
            throw ProtocolError("invalid_params", "agent.answer_request: decline must be true");
        }
        const int forms = (plan != nullptr ? 1 : 0) + (decline != nullptr ? 1 : 0) +
                          (message != nullptr && decline == nullptr ? 1 : 0);
        if (forms != 1) {
            throw ProtocolError("invalid_params",
                                "agent.answer_request takes exactly one of plan, message or decline (with a message)");
        }
        if ((plan != nullptr && plan->kind() != Value::Kind::string) ||
            (message != nullptr && message->kind() != Value::Kind::string)) {
            throw ProtocolError("invalid_params", "agent.answer_request: plan and message are strings");
        }
        std::optional<std::string> text;
        if (message != nullptr) {
            detail::checkRequestText(message->asString(), "agent.answer_request: message");
            text = message->asString();
        }
        const detail::AgentRequest* found = agentRequests.find(id);
        if (found == nullptr) {
            throw ProtocolError("not_found", "no request " + id);
        }
        if (!found->open() || found->agentId != request.agentId) {
            throw ProtocolError("request_not_open", "request " + id + " is not open for this agent");
        }
        detail::AgentRequest closed;
        if (plan != nullptr) {
            const std::string& hashText = plan->asString();
            requirePlan(hashText);
            if (planSubmitters_.count({hashText, request.agentId}) == 0) {
                throw ProtocolError("invalid_params", "agent.answer_request: plan " + hashText +
                                                          " was not submitted by this agent");
            }
            closed = agentRequests.close(id, detail::RequestState::answered, hashText);
        } else {
            closed = agentRequests.close(id, decline != nullptr ? detail::RequestState::declined
                                                                : detail::RequestState::answered,
                                         std::nullopt, std::move(text));
        }
        requestChanged(closed);
        return success(request.requestId, requestResult(closed));
    }

    static std::string emptyNext(const Pending& request) {
        return success(request.requestId, Value(Object{{"request", Value(nullptr)}}));
    }

    // A delivering next_request: an action of the agent, and cached under its id.
    void answerTaken(const Pending& request, const detail::AgentRequest& taken) {
        std::string response = success(request.requestId, requestResult(taken));
        requestChanged(taken);
        agents.acted(request.agentId, request.tool, options.clock());
        remember(cacheKey(request), response);
        deliver(request, response);
    }

    // Answers the agent's parked call with {request: null}, never cached.
    void releaseWaiter(const std::string& agentId) {
        const auto it = waiters_.find(agentId);
        if (it == waiters_.end()) {
            return;
        }
        const Pending held = std::move(it->second.request);
        waiters_.erase(it);
        deliver(held, emptyNext(held));
    }

    void releaseAllWaiters() {
        while (!waiters_.empty()) {
            releaseWaiter(waiters_.begin()->first);
        }
    }

    // agent.next_request {waitMs?} (the MCP credential): delivered at once,
    // empty at once (waitMs 0), or parked until serveWaiters() answers it.
    void nextRequest(const Pending& request) {
        const std::string_view method = "agent.next_request";
        std::chrono::milliseconds wait = requestWaitLimit();
        try {
            onlyParams(request.params, {"waitMs"}, method);
            if (const Value* given = request.params.find("waitMs")) {
                const bool integer = given->kind() == Value::Kind::number && given->asNumber() >= 0 &&
                                     given->asNumber() <= 1e9 && std::floor(given->asNumber()) == given->asNumber();
                if (!integer) {
                    throw ProtocolError("invalid_params", "agent.next_request: waitMs is a non-negative integer");
                }
                wait = std::min(wait, std::chrono::milliseconds(static_cast<std::int64_t>(given->asNumber())));
            }
        } catch (const ProtocolError& e) {
            const std::string response = failure(Value(request.requestId), e.code(), e.what());
            remember(cacheKey(request), response);
            deliver(request, response);
            return;
        }
        releaseWaiter(request.agentId);
        if (std::optional<detail::AgentRequest> taken = agentRequests.take(request.agentId)) {
            answerTaken(request, *taken);
            publishRequestChanges();
            return;
        }
        if (wait.count() == 0) {
            deliver(request, emptyNext(request));
            return;
        }
        waiters_.insert_or_assign(request.agentId, Waiter{request, steadyNow() + wait});
    }

    // After the requests: a parked call whose agent has a pending request now
    // gets it; one whose wait ended, or whose agent disconnected, gets null.
    void serveWaiters() {
        const auto now = steadyNow();
        for (auto it = waiters_.begin(); it != waiters_.end();) {
            if (std::optional<detail::AgentRequest> taken = agentRequests.take(it->first)) {
                const Pending held = std::move(it->second.request);
                it = waiters_.erase(it);
                answerTaken(held, *taken);
                continue;
            }
            if (now >= it->second.deadline || !agentConnected(it->first)) {
                const Pending held = std::move(it->second.request);
                it = waiters_.erase(it);
                deliver(held, emptyNext(held));
                continue;
            }
            ++it;
        }
    }

    // The open requests of an agent that disconnected (DELETE or idle) or was
    // forgotten expire; a later reconnect does not revive them.
    void expireRequestsOfGoneAgents() {
        const std::vector<detail::AgentView> snapshot = agents.snapshot();
        for (const std::string& agentId : agentRequests.agentsWithOpen()) {
            const auto it = std::find_if(snapshot.begin(), snapshot.end(),
                                         [&](const detail::AgentView& agent) { return agent.id == agentId; });
            if (it == snapshot.end() || !it->connected) {
                for (detail::AgentRequest& expired : agentRequests.expireAgent(agentId)) {
                    requestChanged(std::move(expired));
                }
            }
        }
    }

    // The stale entities of a stored plan at the head, as plan.status reports them.
    Value staleJson(const std::string& planHash) const {
        Array stale;
        for (const command::StaleEntity& entity : session->plans().validate(session->history(), planHash)) {
            stale.push_back(Value(Object{{"ref", Value(formatRef(entity.entity))},
                                         {"change", Value(std::string(changeName(entity.change)))}}));
        }
        return Value(std::move(stale));
    }

    // A stored plan as plan.status and plan.list answer it.
    Value planStatusJson(const command::Plan& plan) const {
        const std::string& planHash = *plan.hashText;
        Object out = plan.toJson().asObject();
        out.emplace_back("stale", staleJson(planHash));
        if (const auto branch = session->plans().proposalBranch(planHash)) {
            out.emplace_back("proposalBranch", Value(*branch));
        }
        return Value(std::move(out));
    }

    std::string planStatus(const Pending& request) {
        const std::string& planHash = requireString(request.params, "plan", "plan.status");
        return success(request.requestId, planStatusJson(requirePlan(planHash)));
    }

    // Protocol v0 item 25: every plan in submission order.
    std::string planList(const Pending& request) const {
        Array plans;
        for (const command::Plan* plan : session->plans().list()) {
            plans.push_back(planStatusJson(*plan));
        }
        return success(request.requestId, Value(Object{{"plans", Value(std::move(plans))}}));
    }

    // Protocol v0 item 25: what plan.apply would produce now, never committed.
    // A failing step throws its CommandError (with the step index).
    std::string planPreview(const Pending& request) const {
        const std::string& planHash = requireString(request.params, "plan", "plan.preview");
        const command::Plan& plan = requirePlan(planHash);
        const command::Revision& head = session->history().head();
        const command::Prepared prepared = command::prepareTransaction(head.document, plan.steps);
        std::vector<model::EntityRef> refs;
        for (const command::EntitySnapshot& entry : plan.writeSet) {
            refs.push_back(entry.ref);
        }
        for (const model::DiffEntry& entry : model::diff(head.document, prepared.result)) {
            refs.push_back(entry.entity);
        }
        // (type name, id) as byte strings, like the plan's entity sets.
        const auto byName = [](const model::EntityRef& a, const model::EntityRef& b) {
            const std::string_view ta = model::entityTypeName(a.type);
            const std::string_view tb = model::entityTypeName(b.type);
            return ta != tb ? ta < tb : a.id < b.id;
        };
        std::sort(refs.begin(), refs.end(), byName);
        refs.erase(std::unique(refs.begin(), refs.end()), refs.end());
        Array entities;
        for (const model::EntityRef& ref : refs) {
            std::optional<Value> before = entityJson(head.document, ref);
            std::optional<Value> after = entityJson(prepared.result, ref);
            entities.push_back(Value(Object{{"ref", Value(formatRef(ref))},
                                            {"before", before ? std::move(*before) : Value(nullptr)},
                                            {"after", after ? std::move(*after) : Value(nullptr)}}));
        }
        return success(request.requestId,
                       Value(Object{{"revision", Value(head.envelope.id)},
                                    {"documentHash", Value(hash::formatHash(head.envelope.documentHash))},
                                    {"stale", staleJson(planHash)},
                                    {"entities", Value(std::move(entities))}}));
    }

    std::string planApprove(const Pending& request) {
        const std::string& planHash = requireString(request.params, "plan", "plan.approve");
        const Value* given = request.params.find("steps");
        if (given == nullptr) {
            return success(request.requestId,
                           session->approvePlan(planHash, options.actor, options.clock()).toJson());
        }
        if (given->kind() != Value::Kind::array) {
            throw ProtocolError("invalid_params", "plan.approve: steps must be an array of step indexes");
        }
        std::vector<std::size_t> indexes;
        for (const Value& entry : given->asArray()) {
            const bool index = entry.kind() == Value::Kind::number && entry.asNumber() >= 0 &&
                               entry.asNumber() <= 1e9 &&
                               entry.asNumber() == static_cast<double>(static_cast<std::size_t>(entry.asNumber()));
            if (!index) {
                throw ProtocolError("invalid_params", "plan.approve: steps are non-negative integers");
            }
            indexes.push_back(static_cast<std::size_t>(entry.asNumber()));
        }
        const command::Plan& sub = session->approvePlanPartial(planHash, indexes, options.actor, options.clock());
        // The sub-plan carries the parent's actor (Plans, metadata), so its agent stays its actor here too.
        if (const auto parent = planActors_.find(planHash); parent != planActors_.end()) {
            planActors_.emplace(*sub.hashText, std::string(parent->second));
        }
        return success(request.requestId, sub.toJson());
    }

    std::string planPropose(const Pending& request) {
        const std::string& planHash = requireString(request.params, "plan", "plan.propose");
        const command::BranchId branch = session->proposePlan(planHash, options.actor, options.clock());
        // A branch id an earlier proposal used is the new proposal's.
        branchProposers_.erase(branch);
        if (const std::string key = actorKey(request); (request.scope.has_value() || request.lan) && !key.empty()) {
            branchProposers_.emplace(branch, key);
        }
        const command::Revision& revision = session->history().branchHead(branch);
        std::string response = success(request.requestId, Value(Object{{"branch", Value(branch)},
                                                                         {"revision", revisionJson(revision)}}));
        events.publishBranchRevision(revision);
        if (options.auditionPort != nullptr) {
            options.auditionPort->branchCommitted(branch);
        }
        return response;
    }

    std::string proposalMerge(const Pending& request) {
        const command::BranchId branch = requireOpenBranch(request.params, "proposal.merge");
        // Through the auditioner when there is one, so the sound follows.
        const command::Revision& revision =
            options.auditionPort != nullptr ? options.auditionPort->merge(branch, options.actor, options.clock())
                                            : session->merge(branch, options.actor, options.clock());
        std::string response = success(request.requestId, Value(Object{{"revision", revisionJson(revision)}}));
        events.publishRevision(revision);
        // The envelope's revision is the merge revision, now main's head.
        events.publish("proposal.closed", Object{{"branch", Value(branch)}, {"merged", Value(true)}});
        return response;
    }

    std::string proposalDiscard(const Pending& request) {
        const command::BranchId branch = requireOpenBranch(request.params, "proposal.discard");
        requireProposalActor(request, branch, "proposal.discard");
        if (options.auditionPort != nullptr) {
            options.auditionPort->discard(branch);
        } else {
            session->discard(branch);
        }
        events.publish("proposal.closed", Object{{"branch", Value(branch)}, {"merged", Value(false)}});
        return success(request.requestId, Value(Object{}));
    }

    std::string auditionHear(const Pending& request) {
        AuditionPort& auditionPort = requirePort();
        const std::string& side = requireString(request.params, "side", "audition.hear");
        if (side == "main") {
            auditionPort.hearMain();
        } else {
            auditionPort.audition(side);
        }
        return success(request.requestId, Value(Object{{"heard", Value(auditionPort.heard().value_or("main"))}}));
    }

    // m5c-engine-audition-ticked (Protocol v0 item 45): the ticked steps of a
    // validated plan, heard without approving or splitting it.
    std::string auditionPreview(const Pending& request) {
        const std::string_view method = "audition.preview";
        AuditionPort& auditionPort = requirePort();
        onlyParams(request.params, {"plan", "steps"}, method);
        const std::string& planHash = requireString(request.params, "plan", method);
        std::optional<std::vector<std::size_t>> steps;
        if (const Value* given = request.params.find("steps")) {
            if (given->kind() != Value::Kind::array) {
                throw ProtocolError("invalid_params", "audition.preview: steps must be an array of step indexes");
            }
            steps.emplace();
            for (const Value& entry : given->asArray()) {
                const bool index = entry.kind() == Value::Kind::number && entry.asNumber() >= 0 &&
                                   entry.asNumber() <= 1e9 &&
                                   entry.asNumber() == static_cast<double>(static_cast<std::size_t>(entry.asNumber()));
                if (!index) {
                    throw ProtocolError("invalid_params", "audition.preview: steps are non-negative integers");
                }
                steps->push_back(static_cast<std::size_t>(entry.asNumber()));
            }
        }
        auditionPort.preview(planHash, std::move(steps));
        // The connection (or MCP session) that started it; its end ends the preview.
        previewOwner_ = PreviewOwner{request.connection, request.agentId};
        Object out{{"heard", Value("preview")}, {"plan", Value(planHash)}};
        Array ticked;
        if (const auto shown = auditionPort.previewed()) {
            for (const std::size_t index : shown->steps) {
                ticked.push_back(Value(static_cast<double>(index)));
            }
        }
        out.emplace_back("steps", Value(std::move(ticked)));
        return success(request.requestId, Value(std::move(out)));
    }

    // Take audition (Protocol v0 item 47): one take of a track heard in place
    // of the chosen one, on main's head; nothing is committed.
    std::string auditionTake(const Pending& request) {
        const std::string_view method = "audition.take";
        AuditionPort& auditionPort = requirePort();
        onlyParams(request.params, {"trackId", "lane"}, method);
        const std::string& trackId = requireString(request.params, "trackId", method);
        const Value* given = request.params.find("lane");
        const bool lane = given != nullptr && given->kind() == Value::Kind::number && given->asNumber() >= 0 &&
                          given->asNumber() <= 255 &&
                          given->asNumber() == static_cast<double>(static_cast<int>(given->asNumber()));
        if (!lane) {
            throw ProtocolError("invalid_params", "audition.take: lane is an integer from 0 to 255");
        }
        auditionPort.take(trackId, static_cast<std::uint8_t>(given->asNumber()));
        // The connection (or MCP session) that started it; its end ends the audition.
        previewOwner_ = PreviewOwner{request.connection, request.agentId};
        return success(request.requestId, Value(heardJson(heardSide())));
    }

    // A plan preview or a take is heard: the sides that end with their owner.
    bool transientHeard() const {
        return options.auditionPort != nullptr &&
               (options.auditionPort->previewed().has_value() || options.auditionPort->taken().has_value());
    }

    // Command thread: ends the plan preview or the take audition heard outside
    // a request (its connection or MCP session ended) and says so at once.
    void endPreview() {
        previewOwner_.reset();
        if (!transientHeard()) {
            return;
        }
        options.auditionPort->hearMain();
        events.publish("audition.changed", heardJson(heardSide()));
    }

    // Command thread, around the requests of every pump: a preview that a
    // commit outside a request ended (the engine host's recording or import
    // made its plan stale) is announced once; previewOwner_ outlives a
    // preview only then, since publishLifecycle clears it after a request.
    void publishPreviewEnded() {
        if (!previewOwner_ || options.auditionPort == nullptr || transientHeard()) {
            return;
        }
        previewOwner_.reset();
        events.publish("audition.changed", heardJson(heardSide()));
    }

    // Command thread: a preview started by an MCP session that ended (DELETE
    // or idle) ends with it.
    void endPreviewOfGoneAgent() {
        if (!previewOwner_ || previewOwner_->agentId.empty()) {
            return;
        }
        const std::vector<detail::AgentView> snapshot = agents.snapshot();
        const auto it = std::find_if(snapshot.begin(), snapshot.end(), [&](const detail::AgentView& agent) {
            return agent.id == previewOwner_->agentId;
        });
        if (it == snapshot.end() || !it->connected) {
            endPreview();
        }
    }

    std::string renderStart(const Pending& request) {
        const std::string_view method = "render.start";
        const std::string& name = requireString(request.params, "name", method);
        if (!validRenderName(name)) {
            throw ProtocolError("invalid_params",
                                "render.start: name must match ^[A-Za-z0-9._-]{1,64}$ and not be . or ..");
        }
        const std::int64_t start = optionalCount(request.params, "start", method).value_or(0);
        const std::int64_t frames = optionalCount(request.params, "frames", method).value_or(-1);
        // The head document is immutable: later commits do not change the job.
        const model::Document& document = session->history().head().document;
        // Its own plugin instances, loaded here before the job is queued; the live
        // graph's are never driven by the render (Jobs v0, plugins).
        std::shared_ptr<engine::PluginNodeSource> plugins;
        if (options.pluginPort != nullptr && !document.allPluginSlots().empty()) {
            plugins = options.pluginPort->instantiateForRender(document);
        }
        std::string jobId = jobs.startRender(
            detail::RenderRequest{name, start, frames, document, session->bundlePath(), std::move(plugins)});
        return success(request.requestId, Value(Object{{"jobId", Value(std::move(jobId))},
                                                         {"kind", Value("render")},
                                                         {"state", Value("queued")}}));
    }

    // render.bounce (m6c-bounce; Jobs v0, bounce): checks the request, has the
    // engine host take the live graph offline, queues the render.
    std::string renderBounce(const Pending& request) {
        const std::string_view method = "render.bounce";
        if (options.bouncePort == nullptr) {
            throw ProtocolError("bounce_unavailable", "this engine host has no live engine to bounce");
        }
        const std::string& name = requireString(request.params, "name", method);
        if (!validRenderName(name)) {
            throw ProtocolError("invalid_params",
                                "render.bounce: name must match ^[A-Za-z0-9._-]{1,64}$ and not be . or ..");
        }
        const command::Revision& head = session->history().head();
        BounceSpec spec;
        const Value* targets = request.params.find("targets");
        if (targets == nullptr) {
            spec.targets = {"mix"};
        } else {
            if (targets->kind() != Value::Kind::array || targets->asArray().empty() ||
                targets->asArray().size() > 256) {
                throw ProtocolError("invalid_params", "render.bounce: targets must be an array of 1 to 256 strings");
            }
            std::set<std::string> seen;
            for (const Value& target : targets->asArray()) {
                if (target.kind() != Value::Kind::string) {
                    throw ProtocolError("invalid_params", "render.bounce: every target is a string");
                }
                const std::string& text = target.asString();
                if (!seen.insert(text).second) {
                    throw ProtocolError("invalid_params", "render.bounce: the target " + text + " is listed twice");
                }
                const bool track = text.size() > 6 && text.compare(0, 6, "track:") == 0;
                const bool bus = text.size() > 4 && text.compare(0, 4, "bus:") == 0;
                if (text != "mix" && !track && !bus) {
                    throw ProtocolError("invalid_params",
                                        "render.bounce: a target is mix, track:<id> or bus:<id>, not " + text);
                }
                spec.targets.push_back(text);
            }
            for (const std::string& text : spec.targets) {
                if (text.rfind("track:", 0) == 0 && head.document.track(text.substr(6)) == nullptr) {
                    throw ProtocolError("not_found", "no track " + text.substr(6));
                }
                if (text.rfind("bus:", 0) == 0 && head.document.bus(text.substr(4)) == nullptr) {
                    throw ProtocolError("not_found", "no bus " + text.substr(4));
                }
            }
        }
        spec.start = optionalCount(request.params, "start", method).value_or(0);
        spec.frames = optionalCount(request.params, "frames", method);
        if (spec.frames && *spec.frames == 0) {
            throw ProtocolError("invalid_params", "render.bounce: frames must not be 0");
        }
        std::unique_ptr<BounceRender> render;
        try {
            render = options.bouncePort->beginBounce(spec);
        } catch (const BouncePortError& e) {
            throw ProtocolError(e.code(), e.what());
        }
        if (!render) {
            throw ProtocolError("bounce_unavailable", "the engine host has no graph to bounce");
        }
        detail::BounceRequest job;
        job.render = std::move(render);
        job.bundle = session->bundlePath();
        job.sessionRate = head.document.root().sampleRate;
        job.sourceRevision = head.envelope.id;
        job.owner = session;
        std::string jobId = jobs.startBounce(std::move(job));
        bounceTargets_[jobId] = {name, spec.targets};
        bounceJob_ = jobId;
        return success(request.requestId, Value(Object{{"jobId", Value(std::move(jobId))},
                                                       {"kind", Value("render.bounce")},
                                                       {"state", Value("queued")}}));
    }

    // Before the session changes or the server stops: the bounce's render ends
    // (cancelled) and the graph comes back, so the engine host is never rebound
    // while the offline-render thread drives its graph.
    void endBounceNow() {
        if (!bounceJob_) {
            return;
        }
        jobs.cancelBounce(*bounceJob_, std::chrono::minutes(10));
        finishBounces();
    }

    // Command thread: every bounce whose render ended gives the graph back, then
    // commits one revision with a media.add per new content, or fails.
    void finishBounces() {
        for (detail::FinishedBounce& finished : jobs.takeFinishedBounces()) {
            if (bounceJob_ == finished.jobId) {
                bounceJob_.reset();
            }
            if (options.bouncePort != nullptr) {
                try {
                    options.bouncePort->endBounce();
                } catch (const std::exception&) {
                    // The graph is back in any case; the job's outcome stands.
                }
            }
            const auto names = bounceTargets_.find(finished.jobId);
            const std::pair<std::string, std::vector<std::string>> request =
                names != bounceTargets_.end() ? names->second : std::pair<std::string, std::vector<std::string>>{};
            if (names != bounceTargets_.end()) {
                bounceTargets_.erase(names);
            }
            const auto discard = [&] {
                for (const session::PreparedImport& prepared : finished.prepared) {
                    session::discardImport(prepared);
                }
            };
            if (!finished.errorCode.empty()) {
                discard();
                jobs.fail(finished.jobId, finished.errorCode, finished.errorMessage);
                continue;
            }
            if (finished.owner != session || finished.prepared.size() != request.second.size()) {
                discard();
                jobs.fail(finished.jobId, "cancelled", "the session changed before the bounce's commit");
                continue;
            }
            const command::Revision& head = session->history().head();
            std::map<hash::Digest, std::string> known;  // content -> mediaId, the head's then this job's
            for (const model::Media* entity : head.document.allMedia()) {
                known.emplace(entity->contentHash, entity->id);
            }
            std::uint64_t nextId = std::stoull(nextMediaId(session->history()).substr(4));
            std::vector<command::Command> commands;
            Array outputs;
            for (std::size_t i = 0; i < finished.prepared.size(); ++i) {
                const session::PreparedImport& prepared = finished.prepared[i];
                const std::string& target = request.second[i];
                std::string channel;
                if (target.rfind("track:", 0) == 0) {
                    const model::Track* track = head.document.track(target.substr(6));
                    channel = track != nullptr ? track->name : target.substr(6);
                } else if (target.rfind("bus:", 0) == 0) {
                    const model::Bus* bus = head.document.bus(target.substr(4));
                    channel = bus != nullptr ? bus->name : target.substr(4);
                }
                const std::string name = bounceOutputName(request.first, channel);
                bool existing = true;
                auto found = known.find(prepared.contentHash);
                if (found == known.end()) {
                    existing = false;
                    const std::string mediaId = "med_" + std::to_string(nextId++);
                    found = known.emplace(prepared.contentHash, mediaId).first;
                    Object params{{"op", Value("media.add")},
                                  {"mediaId", Value(mediaId)},
                                  {"contentHash", Value(hash::formatHash(prepared.contentHash))},
                                  {"format", Value("wav")},
                                  {"channels", Value(static_cast<double>(prepared.info.channels))},
                                  {"sampleRate", Value(static_cast<double>(prepared.info.sampleRate))},
                                  {"frames", Value(std::to_string(prepared.info.frames))}};
                    if (model::isValidMediaName(name)) {
                        params.emplace_back("name", Value(name));
                    }
                    commands.push_back(command::Command::fromJson(Value(std::move(params))));
                }
                Object output{{"target", Value(target)},
                              {"mediaId", Value(found->second)},
                              {"contentHash", Value(hash::formatHash(prepared.contentHash))},
                              {"name", Value(name)},
                              {"frames", Value(std::to_string(prepared.info.frames))},
                              {"sampleRate", Value(static_cast<double>(prepared.info.sampleRate))},
                              {"channels", Value(static_cast<double>(prepared.info.channels))}};
                if (existing) {
                    output.emplace_back("existing", Value(true));
                }
                outputs.push_back(Value(std::move(output)));
            }
            // A pointer, not a reference: GCC's -Wdangling-reference.
            const command::Revision* committed = nullptr;
            if (!commands.empty()) {
                try {
                    committed = &session->commit(std::move(commands), options.actor, options.clock());
                } catch (const command::CommandError& e) {
                    discard();
                    jobs.fail(finished.jobId, e.code(), e.what());
                    continue;
                } catch (const session::SessionError& e) {
                    discard();
                    jobs.fail(finished.jobId, e.code(), e.what());
                    continue;
                } catch (const std::exception& e) {
                    discard();
                    jobs.fail(finished.jobId, "internal_error", e.what());
                    continue;
                }
                followJobCommit([&] { events.publishRevision(*committed); });
            }
            jobs.complete(finished.jobId,
                          Value(Object{{"revision", Value(session->history().head().envelope.id)},
                                       {"sourceRevision", Value(finished.sourceRevision)},
                                       {"outputs", Value(std::move(outputs))}}));
        }
    }

    std::string jobStatus(const Pending& request) {
        const std::string& jobId = requireString(request.params, "jobId", "job.status");
        std::optional<Value> status = jobs.status(jobId);
        if (!status) {
            throw ProtocolError("not_found", "no job " + jobId);
        }
        return success(request.requestId, std::move(*status));
    }

    std::string sessionSave(const Pending& request) {
        session->checkpoint();
        return success(request.requestId, Value(Object{{"revision", Value(session->history().head().envelope.id)},
                                                         {"path", Value(utf8(session->bundlePath() / "session.json"))}}));
    }

    std::string sessionOpen(const Pending& request) {
        const std::string& pathText = requireString(request.params, "path", "session.open");
        if (!options.openSession) {
            throw ProtocolError("not_supported", "this engine host cannot open another session");
        }
        const std::filesystem::path path = fromUtf8(pathText);
        std::error_code ec;
        if (!std::filesystem::is_directory(path, ec)) {
            throw ProtocolError("not_found", "no session bundle at this path");
        }
        endBounceNow();  // the engine is rebound to the next session: the graph comes back first
        return serveNew(request, options.openSession(path));
    }

    // session.create (Protocol v0 item 27).
    std::string sessionCreate(const Pending& request) {
        const std::string_view method = "session.create";
        const std::string& pathText = requireString(request.params, "path", method);
        const std::optional<std::string> given = optionalString(request.params, "name", method);
        if (!options.createSession) {
            throw ProtocolError("not_supported", "this engine host cannot create a session");
        }
        const std::filesystem::path path = localAbsolutePath(pathText, method);
        if (given && given->empty()) {
            throw ProtocolError("invalid_params", "session.create: name must not be empty");
        }
        // A name given is refused when it holds a control or display-unsafe
        // character, as session.rename's (spec "siann-model", names); one taken
        // from the folder is stripped of them instead.
        if (given && !model::isDisplaySafeName(*given)) {
            throw ProtocolError("invalid_name",
                                "session.create: name must not hold control characters, bidi formatting "
                                "characters or line separators");
        }
        std::error_code ec;
        if (std::filesystem::exists(std::filesystem::symlink_status(path, ec))) {
            throw ProtocolError("already_exists", "something already exists at this path");
        }
        if (!std::filesystem::is_directory(path.parent_path(), ec)) {
            throw ProtocolError("not_found", "the parent directory of this path does not exist");
        }
        std::string rootName = given.value_or(model::withoutUnsafeCharacters(utf8(path.stem())));
        if (rootName.empty()) {
            rootName = "Untitled";
        }
        // The rate the output device runs at ("Sample rate and media").
        std::int64_t sampleRate = 48'000;
        if (options.transportPort != nullptr) {
            const EngineStatus status = options.transportPort->status();
            if (status.device && status.device->sampleRate > 0) {
                sampleRate = status.device->sampleRate;
            }
        }
        endBounceNow();
        return serveNew(request, options.createSession(path, rootName, sampleRate));
    }

    // After session.open or session.create: serves `next` under a new sessionId
    // (Protocol v0 item 16). Imports and recoveries into the old session are cancelled.
    std::string serveNew(const Pending& request, session::Session& next) {
        session = &next;
        dropLeases();
        jobs.cancelUncommitted();
        importIds.clear();
        recoverJobs.clear();
        const command::Revision& head = next.history().head();
        const std::string nextId = "ses_" + randomHex(16);
        {
            // Requests naming the old id are refused from here on; the event
            // and the auth replies agree on the new id.
            std::lock_guard lock(mutex);
            sessionId = nextId;
            events.publishSessionOpened(nextId, head);
        }
        readModel.forgetAll();
        cache.clear();
        cacheOrder.clear();
        // Protocol v0 item 32: a request's context names the old session's
        // entities, so every open one expires; its plans are gone too.
        for (detail::AgentRequest& expired : agentRequests.expireAll()) {
            requestChanged(std::move(expired));
        }
        planSubmitters_.clear();
        planActors_.clear();
        branchProposers_.clear();
        previewOwner_.reset();
        return success(request.requestId,
                       Value(Object{{"sessionId", Value(nextId)},
                                    {"revision", Value(head.envelope.id)},
                                    {"documentHash", Value(hash::formatHash(head.envelope.documentHash))}}));
    }

    // media.import (Jobs v0, import): queues the job; the worker prepares it and
    // finishImports() commits it.
    std::string mediaImport(const Pending& request) {
        const std::string_view method = "media.import";
        const std::string& pathText = requireString(request.params, "path", method);
        const std::string& clientImportId = requireString(request.params, "clientImportId", method);
        if (clientImportId.empty() || clientImportId.size() > 128) {
            throw ProtocolError("invalid_params", "media.import: clientImportId must be 1 to 128 bytes");
        }
        const std::filesystem::path path = localAbsolutePath(pathText, method);
        const auto known = importIds.find(clientImportId);
        if (known != importIds.end()) {
            // The first job's answer; nothing new starts.
            const std::optional<Value> status = jobs.status(known->second);
            return success(request.requestId, Value(Object{{"jobId", Value(known->second)},
                                                           {"kind", Value("media.import")},
                                                           {"state", status ? *status->find("state") : Value("failed")}}));
        }
        detail::ImportRequest job;
        job.bundle = session->bundlePath();
        job.sessionRate = session->history().head().document.root().sampleRate;
        job.path = path;
        job.open = options.openImportSource;
        job.owner = session;
        std::string jobId = jobs.startImport(std::move(job));
        importIds.emplace(clientImportId, jobId);
        return success(request.requestId, Value(Object{{"jobId", Value(std::move(jobId))},
                                                       {"kind", Value("media.import")},
                                                       {"state", Value("queued")}}));
    }

    static Value importResult(const model::Media& entity, const std::string& revision, bool existing) {
        Object out{{"mediaId", Value(entity.id)},
                   {"revision", Value(revision)},
                   {"contentHash", Value(hash::formatHash(entity.contentHash))},
                   {"frames", Value(std::to_string(entity.frames))},
                   {"sampleRate", Value(static_cast<double>(entity.sampleRate))},
                   {"channels", Value(static_cast<double>(entity.channels))},
                   {"converted", Value(entity.originalHash.has_value())}};
        if (entity.name) {
            out.emplace_back("name", Value(*entity.name));
        }
        if (entity.originalHash) {
            out.emplace_back("originalHash", Value(hash::formatHash(*entity.originalHash)));
        }
        if (existing) {
            out.emplace_back("existing", Value(true));
        }
        return Value(std::move(out));
    }

    // Command thread: commits the imports the worker prepared. Content the head
    // already holds answers its media; nothing is committed then.
    void finishImports() {
        for (detail::FinishedImport& finished : jobs.takeFinishedImports()) {
            if (finished.owner != session) {
                session::discardImport(finished.prepared);
                jobs.fail(finished.jobId, "cancelled", "the session changed before the import's commit");
                continue;
            }
            const command::Revision& head = session->history().head();
            const model::Media* known = nullptr;
            for (const model::Media* entity : head.document.allMedia()) {
                if (entity->contentHash == finished.prepared.contentHash) {
                    known = entity;
                    break;
                }
            }
            if (known != nullptr) {
                Value result = importResult(*known, head.envelope.id, true);
                if (!known->name && model::isValidMediaName(finished.prepared.name)) {
                    Object fields = result.asObject();
                    fields.emplace_back("name", Value(finished.prepared.name));
                    result = Value(std::move(fields));
                }
                jobs.complete(finished.jobId, std::move(result));
                continue;
            }
            // A pointer, not a reference: GCC's -Wdangling-reference.
            const command::Revision* committed = nullptr;
            try {
                committed = &session::commitImport(*session, finished.prepared, nextMediaId(session->history()),
                                                   options.actor, options.clock());
            } catch (const command::CommandError& e) {
                session::discardImport(finished.prepared);
                jobs.fail(finished.jobId, e.code(), e.what());
            } catch (const session::SessionError& e) {
                session::discardImport(finished.prepared);
                jobs.fail(finished.jobId, e.code(), e.what());
            } catch (const std::exception& e) {
                session::discardImport(finished.prepared);
                jobs.fail(finished.jobId, "internal_error", e.what());
            }
            if (committed == nullptr) {
                continue;
            }
            followJobCommit([&] { events.publishRevision(*committed); });
            for (const model::Media* entity : committed->document.allMedia()) {
                if (entity->contentHash == finished.prepared.contentHash) {
                    jobs.complete(finished.jobId, importResult(*entity, committed->envelope.id, false));
                    break;
                }
            }
        }
    }

    // Command thread.
    std::string dispatch(const Pending& request) {
        const std::string& method = request.method;
        if (bounceJob_ && waitsForBounce(method)) {
            throw ProtocolError("bounce_active", method + " waits for the bounce " + *bounceJob_ + " to end");
        }
        if (method == "session.inspect") {
            return success(request.requestId, inspectJson());
        }
        if (method == "command.execute") {
            return published(request, session->commit(commandList(request.params, "commands", method), options.actor,
                                                      options.clock()));
        }
        if (method == "session.undo") {
            return published(request, session->undo(options.actor, options.clock()));
        }
        if (method == "session.redo") {
            return published(request, session->redo(options.actor, options.clock()));
        }
        if (method == "session.sync") {
            return success(request.requestId,
                           readModel.sync(request.connection, request.params, session->history(), events.position()));
        }
        if (method == "session.fetch") {
            return success(request.requestId, readModel.fetch(request.params, session->history()));
        }
        if (method == "engine.about") {
            return success(request.requestId, aboutJson());
        }
        if (method == "command.list") {
            return success(request.requestId,
                           Value(Object{{"commands", commandNamesJson()}, {"cascades", commandCascadesJson()}}));
        }
        if (method == "engine.capabilities") {
            return success(request.requestId, capabilitiesJson(request));
        }
        if (detail::lanClientMethod(method)) {
            return lanMethod(request);
        }
        if (method == "plan.submit") {
            return planSubmit(request);
        }
        if (method == "plan.status") {
            return planStatus(request);
        }
        if (method == "plan.list") {
            return planList(request);
        }
        if (method == "plan.preview") {
            return planPreview(request);
        }
        if (method == "plan.approve") {
            return planApprove(request);
        }
        if (method == "plan.reject") {
            const std::string& planHash = requireString(request.params, "plan", method);
            const std::string note = optionalString(request.params, "note", method).value_or("");
            requirePlan(planHash);
            requirePlanActor(request, planHash, method);
            return success(request.requestId,
                           session->rejectPlan(planHash, options.actor, options.clock(), note).toJson());
        }
        if (method == "plan.apply") {
            return published(request, session->applyPlan(requireString(request.params, "plan", method), options.actor,
                                                         options.clock()));
        }
        if (method == "plan.rollback") {
            // {plan} or {revision}, exactly one (item 14; m5b-bridge-native-client).
            const bool byPlan = request.params.find("plan") != nullptr;
            if (byPlan == (request.params.find("revision") != nullptr)) {
                throw ProtocolError("invalid_params", "plan.rollback: give exactly one of plan and revision");
            }
            if (byPlan) {
                return published(request, session->rollbackPlan(requireString(request.params, "plan", method),
                                                                options.actor, options.clock()));
            }
            return published(request, session->rollbackRevision(requireString(request.params, "revision", method),
                                                                options.actor, options.clock()));
        }
        if (method == "plan.propose") {
            return planPropose(request);
        }
        if (method == "proposal.merge") {
            return proposalMerge(request);
        }
        if (method == "proposal.discard") {
            return proposalDiscard(request);
        }
        if (method == "audition.hear") {
            return auditionHear(request);
        }
        if (method == "audition.preview") {
            return auditionPreview(request);
        }
        if (method == "audition.take") {
            return auditionTake(request);
        }
        if (method == "render.start") {
            return renderStart(request);
        }
        if (method == "render.bounce") {
            return renderBounce(request);
        }
        if (method == "job.status") {
            return jobStatus(request);
        }
        if (method == "session.save") {
            return sessionSave(request);
        }
        if (method == "session.open") {
            return sessionOpen(request);
        }
        if (method == "session.create") {
            return sessionCreate(request);
        }
        if (method == "media.import") {
            return mediaImport(request);
        }
        if (method == "transport.play") {
            return success(request.requestId, transportStateJson(requireTransport().play()));
        }
        if (method == "transport.stop") {
            return success(request.requestId, transportStateJson(requireTransport().stop()));
        }
        if (method == "transport.locate") {
            TransportPort& transportPort = requireTransport();
            const std::int64_t frames = requireCount(request.params, "frames", method);
            return success(request.requestId, transportStateJson(transportPort.locate(frames)));
        }
        if (method == "transport.set_cycle") {
            TransportPort& transportPort = requireTransport();
            const bool enabled = requireBool(request.params, "enabled", method);
            return success(request.requestId, transportStateJson(transportPort.setCycle(enabled)));
        }
        if (method == "transport.set_click") {
            TransportPort& transportPort = requireTransport();
            const bool enabled = requireBool(request.params, "enabled", method);
            const std::optional<std::int32_t> gain = optionalClickGain(request.params);
            return success(request.requestId, transportStateJson(transportPort.setClick(enabled, gain)));
        }
        if (method == "transport.set_punch") {
            TransportPort& transportPort = requireTransport();
            const bool punchIn = requireBool(request.params, "in", method);
            const bool punchOut = requireBool(request.params, "out", method);
            return success(request.requestId, transportStateJson(transportPort.setPunch(punchIn, punchOut)));
        }
        if (method == "transport.set_preroll" || method == "transport.set_count_in") {
            TransportPort& transportPort = requireTransport();
            const bool enabled = requireBool(request.params, "enabled", method);
            const std::optional<std::int32_t> bars = optionalBars(request.params, method);
            return success(request.requestId,
                           transportStateJson(method == "transport.set_preroll" ? transportPort.setPreroll(enabled, bars)
                                                                                : transportPort.setCountIn(enabled, bars)));
        }
        if (method == "engine.status") {
            return success(request.requestId, engineStatus());
        }
        if (method == "meter.reset_loudness") {
            // Protocol v0 item 31: engine state, no revision, no event, no device needed.
            requireTransport().resetLoudness();
            return success(request.requestId, Value(Object{}));
        }
        if (method == "engine.devices") {
            return success(request.requestId, devicesJson(requireTransport().devices()));
        }
        if (method == "engine.select_device") {
            TransportPort& transportPort = requireTransport();
            const std::string& id = requireString(request.params, "id", method);
            const std::optional<std::string> inputId = optionalString(request.params, "inputId", method);
            // Protocol v0 item 44: the device's own rate and size; neither is item 22's selection.
            DeviceConfigRequest config;
            config.sampleRate = optionalPositive<std::int64_t>(request.params, "sampleRate", method);
            config.bufferFrames = optionalPositive<int>(request.params, "bufferFrames", method);
            if (config.sampleRate || config.bufferFrames) {
                return success(request.requestId, deviceJson(transportPort.selectDeviceWithConfig(id, inputId, config)));
            }
            return success(request.requestId, deviceJson(inputId ? transportPort.selectDeviceWithInput(id, inputId)
                                                                 : transportPort.selectDevice(id)));
        }
        if (method == "engine.open_control_panel") {
            // Protocol v0 item 44: shown from the host's next tick; the answer does not wait for it.
            requireTransport().openControlPanel();
            return success(request.requestId, Value(Object{{"opened", Value(true)}}));
        }
        if (method == "engine.set_main_output") {
            // Protocol v0 item 46: engine state, no revision, no event.
            onlyParams(request.params, {"first"}, method);
            const int first = requireFirstChannel(request.params, method);
            const MainOutput main = requireDeviceIo().setMainOutput(first);
            return success(request.requestId, Value(Object{{"mainOutput", mainOutputJson(main)}}));
        }
        if (method == "engine.test_tone") {
            // `channels` 1 tests one output alone (the last of an odd count); 2, the
            // default, a pair.
            onlyParams(request.params, {"first", "channels"}, method);
            const int first = requireFirstChannel(request.params, method);
            int channels = 2;
            if (const Value* asked = request.params.find("channels")) {
                if (asked->kind() != Value::Kind::number || (asked->asNumber() != 1 && asked->asNumber() != 2)) {
                    throw ProtocolError("invalid_params", "engine.test_tone: channels must be 1 or 2");
                }
                channels = static_cast<int>(asked->asNumber());
            }
            const TestTone tone = requireDeviceIo().testTone(first, channels);
            return success(request.requestId, Value(Object{{"first", Value(tone.first)},
                                                           {"channels", Value(tone.channels)},
                                                           {"durationMs", Value(tone.durationMs)}}));
        }
        if (method == "engine.input_meters") {
            onlyParams(request.params, {"enabled"}, method);
            const bool enabled = requireBool(request.params, "enabled", method);
            TransportPort& meters = requireDeviceIo();
            int channels = 0;
            if (enabled) {
                channels = inputMeterAskers_.empty() ? meters.setInputMeters(true) : meters.inputMeterChannels();
                inputMeterAskers_.insert(request.connection);
            } else if (inputMeterAskers_.erase(request.connection) > 0 && inputMeterAskers_.empty()) {
                channels = meters.setInputMeters(false);
            } else {
                channels = meters.inputMeterChannels();
            }
            return success(request.requestId, Value(Object{{"enabled", Value(enabled)}, {"channels", Value(channels)}}));
        }
        if (method == "engine.midi_inputs") {
            return success(request.requestId, midiInputsJson(requireTransport().midiInputs()));
        }
        if (method == "engine.select_midi_inputs") {
            TransportPort& transportPort = requireTransport();
            return success(request.requestId,
                           midiInputsJson(transportPort.selectMidiInputs(midiInputIds(request.params, method))));
        }
        if (method == "record.arm") {
            RecordPort& recordPort = requireRecordPort();
            const std::string& trackId = requireString(request.params, "trackId", method);
            const bool armed = requireBool(request.params, "armed", method);
            return success(request.requestId, Value(recordStateJson(recordPort.arm(trackId, armed))));
        }
        if (method == "transport.record") {
            RecordPort& recordPort = requireRecordPort();
            const bool enabled = requireBool(request.params, "enabled", method);
            return success(request.requestId, transportStateJson(recordPort.record(enabled)));
        }
        if (method == "record.recover_take") {
            return recordRecoverTake(request);
        }
        if (method == "plugin.instantiate") {
            return pluginInstantiate(request);
        }
        if (method == "plugin.open_editor") {
            PluginPort& plugins = requirePluginPort();
            return success(request.requestId, editorJson(plugins.openEditor(requireString(request.params, "slotId", method))));
        }
        if (method == "plugin.close_editor") {
            PluginPort& plugins = requirePluginPort();
            return success(request.requestId,
                           editorJson(plugins.closeEditor(requireString(request.params, "slotId", method))));
        }
        if (method == "plugin.set_parameter") {
            return pluginSetParameter(request);
        }
        if (method == "plugin.registry") {
            return pluginRegistry(request);
        }
        if (method == "plugin.approve") {
            return pluginApprove(request);
        }
        if (method == "gesture.begin") {
            return gestureBegin(request);
        }
        if (method == "gesture.update") {
            return gestureUpdate(request);
        }
        if (method == "gesture.hold") {
            return gestureHold(request);
        }
        if (method == "gesture.end") {
            return gestureEnd(request);
        }
        if (method == "gesture.cancel") {
            return gestureCancel(request);
        }
        if (method == "automation.arm") {
            return automationArm(request);
        }
        if (method == "automation.arm_state") {
            return automationArmState(request);
        }
        if (method == "agent.request") {
            return agentRequest(request);
        }
        if (method == "agent.cancel_request") {
            return agentCancelRequest(request);
        }
        if (method == "agent.requests") {
            return agentRequestList(request);
        }
        if (method == "agent.answer_request") {
            return agentAnswerRequest(request);
        }
        return failure(Value(request.requestId), "unknown_method", "unknown method " + request.method);
    }

    // Where a plan stands, to tell a lifecycle transition (plan.changed).
    struct PlanMark {
        std::string hash;
        command::PlanState state = command::PlanState::draft;
        std::optional<command::BranchId> proposalBranch;
    };

    std::vector<PlanMark> planMarks() const {
        std::vector<PlanMark> out;
        for (const command::Plan* plan : session->plans().list()) {
            out.push_back(PlanMark{*plan->hashText, plan->state, session->plans().proposalBranch(*plan->hashText)});
        }
        return out;
    }

    // Command thread: the served plans' marks as of PlanStore generation
    // marksGeneration_. Rebuilt only when the generation moved, so a request
    // that touches no plan (gesture.update, say) costs no O(plans) work.
    std::vector<PlanMark> marks_;
    std::uint64_t marksGeneration_ = 0;  // PlanStore never issues 0

    void refreshMarks() {
        const std::uint64_t generation = session->plans().generation();
        if (generation != marksGeneration_) {
            marks_ = planMarks();
            marksGeneration_ = generation;
        }
    }

    // What is heard: main, a branch, a plan preview (m5c-engine-audition-ticked)
    // or a take (Protocol v0 item 47).
    struct HeardMark {
        std::optional<command::BranchId> branch;
        std::optional<AuditionPreviewData> preview;
        std::optional<AuditionTakeData> take;
        friend bool operator==(const HeardMark&, const HeardMark&) = default;
    };

    HeardMark heardSide() const {
        if (options.auditionPort == nullptr) {
            return {};
        }
        return HeardMark{options.auditionPort->heard(), options.auditionPort->previewed(),
                         options.auditionPort->taken()};
    }

    static std::string heardName(const HeardMark& mark) {
        if (mark.take) {
            return "take";
        }
        return mark.preview ? std::string("preview") : mark.branch.value_or("main");
    }

    // audition.changed's payload: {heard}, {heard: "preview", plan, steps} or
    // {heard: "take", trackId, lane}.
    static Object heardJson(const HeardMark& mark) {
        Object out{{"heard", Value(heardName(mark))}};
        if (mark.preview) {
            Array ticked;
            for (const std::size_t index : mark.preview->steps) {
                ticked.push_back(Value(static_cast<double>(index)));
            }
            out.emplace_back("plan", Value(mark.preview->plan));
            out.emplace_back("steps", Value(std::move(ticked)));
        }
        if (mark.take) {
            out.emplace_back("trackId", Value(mark.take->trackId));
            out.emplace_back("lane", Value(static_cast<int>(mark.take->lane)));
        }
        return out;
    }

    // Command thread, after a request (Protocol v0 item 25): plan.changed for
    // every plan whose state or proposal link the request changed, in
    // submission order (the store only appends, so the marks line up), and
    // audition.changed when the side heard changed. The marks are compared
    // only when the store's generation moved; marks_ hold the plans before
    // the request (execute refreshed them). A session.open serves other
    // plans; only the heard side is compared then.
    void publishLifecycle(const session::Session* servedBefore, const HeardMark& heardBefore) {
        if (session == servedBefore && session->plans().generation() != marksGeneration_) {
            std::vector<PlanMark> after = planMarks();
            const std::vector<PlanMark>& before = marks_;
            for (std::size_t i = 0; i < after.size(); ++i) {
                const PlanMark& mark = after[i];
                const bool changed = i >= before.size() || before[i].state != mark.state ||
                                     before[i].proposalBranch != mark.proposalBranch;
                if (!changed) {
                    continue;
                }
                Object payload{{"plan", Value(mark.hash)},
                               {"state", Value(std::string(command::planStateName(mark.state)))}};
                if (mark.proposalBranch) {
                    payload.emplace_back("proposalBranch", Value(*mark.proposalBranch));
                }
                // m5b-engine-plan-metadata: the stored plan's metadata and note.
                if (const command::Plan* plan = session->plans().find(mark.hash)) {
                    const Value stored = plan->toJson();
                    for (const char* key : {"title", "intent", "actor", "rejectionNote"}) {
                        if (const Value* field = stored.find(key)) {
                            payload.emplace_back(key, *field);
                        }
                    }
                }
                events.publish("plan.changed", std::move(payload));
            }
            marks_ = std::move(after);
            marksGeneration_ = session->plans().generation();
        }
        const HeardMark heardAfter = heardSide();
        if (options.auditionPort != nullptr && heardAfter != heardBefore) {
            events.publish("audition.changed", heardJson(heardAfter));
        }
        if (!heardAfter.preview && !heardAfter.take) {
            previewOwner_.reset();
        }
    }

    // The cycle flag, the click (Protocol v0 item 26) and the punch, pre-roll and
    // count-in (item 34), for transport.changed.
    struct TransportFlags {
        bool cycle = false;
        ClickState click;
        PunchState punch;
        BarsState preroll;
        BarsState countIn;
        friend bool operator==(const TransportFlags&, const TransportFlags&) = default;
    };

    std::optional<TransportFlags> transportFlags() const {
        if (options.transportPort == nullptr) {
            return std::nullopt;
        }
        const EngineStatus status = options.transportPort->status();
        return TransportFlags{status.cycle, status.click, status.punch, status.preroll, status.countIn};
    }

    // The methods that can change the flags: the setters, and session.open (the
    // engine takes the opened bundle's cycle and punch flags).
    static bool touchesTransportFlags(const std::string& method) {
        return method == "transport.set_cycle" || method == "transport.set_click" ||
               method == "transport.set_punch" || method == "transport.set_preroll" ||
               method == "transport.set_count_in" || method == "session.open" || method == "session.create";
    }

    // Command thread: runs the request, then publishes the lifecycle events it caused.
    std::string execute(const Pending& request) {
        refreshMarks();
        const session::Session* servedBefore = session;
        const HeardMark heardBefore = heardSide();
        const bool watchFlags = touchesTransportFlags(request.method);
        const std::optional<TransportFlags> flagsBefore = watchFlags ? transportFlags() : std::nullopt;
        std::string response = run(request);
        // A plan that left validated ends its preview (m5c-engine-audition-ticked).
        if (options.auditionPort != nullptr && session == servedBefore &&
            session->plans().generation() != marksGeneration_) {
            options.auditionPort->plansChanged();
        }
        publishLifecycle(servedBefore, heardBefore);
        publishRequestChanges();
        if (touchesRecording(request.method) && session == servedBefore) {
            publishHeadIfMoved();
        }
        if (request.method == "session.open") {
            publishedRecord_.reset();  // the new session's state is no change to announce
            refreshPendingTakes();
        }
        syncRecordState();
        syncArmState();
        if (watchFlags) {
            const std::optional<TransportFlags> flagsAfter = transportFlags();
            if (flagsAfter && flagsAfter != flagsBefore) {
                events.publish("transport.changed", Object{{"cycle", Value(flagsAfter->cycle)},
                                                           {"click", clickJson(flagsAfter->click)},
                                                           {"punch", punchJson(flagsAfter->punch)},
                                                           {"preroll", barsJson(flagsAfter->preroll)},
                                                           {"countIn", barsJson(flagsAfter->countIn)}});
            }
        }
        return response;
    }

    // Command thread: every exception becomes one error response.
    std::string run(const Pending& request) {
        const Value id(request.requestId);
        try {
            if (request.expectedRevision) {
                const std::string& current = session->history().head().envelope.id;
                if (*request.expectedRevision != current) {
                    return failure(id, "revision_mismatch",
                                   "expected revision " + *request.expectedRevision + " but the head is " + current);
                }
            }
            return dispatch(request);
        } catch (const ProtocolError& e) {
            return failure(id, e.code(), e.what());
        } catch (const command::PlanStaleError& e) {
            Array changed;
            for (const command::StaleEntity& entity : e.changedEntities()) {
                changed.push_back(Value(Object{{"ref", Value(formatRef(entity.entity))},
                                               {"change", Value(std::string(changeName(entity.change)))}}));
            }
            return failure(id, e.code(), e.what(), e.step(),
                           Value(Object{{"plan", Value(e.plan())}, {"changedEntities", Value(std::move(changed))}}));
        } catch (const command::RollbackError& e) {
            return failure(id, e.code(), e.what(), e.step(),
                           Value(Object{{"entities", stringArray(e.conflictKeys())}}));
        } catch (const command::BranchConflictError& e) {
            return failure(id, e.code(), e.what(), e.step(), Value(Object{{"entities", stringArray(e.entities())}}));
        } catch (const command::StepDependencyError& e) {
            return failure(id, e.code(), e.what(), e.step(),
                           Value(Object{{"step", Value(static_cast<double>(e.step()))}, {"error", Value(e.cause())}}));
        } catch (const command::CommandError& e) {
            return failure(id, e.code(), e.what(), e.step());
        } catch (const session::SessionError& e) {
            return failure(id, e.code(), e.what());
        } catch (const AuditionPortError& e) {
            std::optional<Value> data;
            if (const auto& budget = e.budget()) {
                data = Value(Object{{"resource", Value(budget->resource)},
                                    {"needed", Value(std::to_string(budget->needed))},
                                    {"budget", Value(std::to_string(budget->budget))}});
            }
            return failure(id, e.code(), e.what(), std::nullopt, std::move(data));
        } catch (const TransportPortError& e) {
            return failure(id, e.code(), e.what());
        } catch (const PluginPortError& e) {
            return failure(id, e.code(), e.what());
        } catch (const GesturePortError& e) {
            return failure(id, e.code(), e.what());
        } catch (const std::exception& e) {
            return failure(id, "internal_error", e.what());
        } catch (...) {
            return failure(id, "internal_error", "the method threw a non-standard exception");
        }
    }

    void remember(const std::string& key, const std::string& response) {
        const std::size_t capacity = std::max<std::size_t>(options.idempotencyCapacity, 1);
        while (cacheOrder.size() >= capacity) {
            cache.erase(cacheOrder.front());
            cacheOrder.pop_front();
        }
        cache.emplace(key, response);
        cacheOrder.push_back(key);
    }

    void deliver(const Pending& request, const std::string& response) {
        if (request.done) {
            request.done(response);
        } else {
            transport.send(request.connection, response);
        }
    }

    // Command thread: scope_denied for an MCP request whose credential's scope
    // does not cover its method (spec, Scopes v0). The scope comes from the
    // credential (Pending::scope), so the check holds whatever the adapter
    // sent; a method no tool maps is denied too.
    std::optional<std::string> scopeDenied(Pending& request) const {
        const Value id(request.requestId);
        // m7-lan-mode: who controls the engine from the network is the user's
        // decision, never an agent's, whatever the MCP scope.
        if (request.scope && detail::lanClientMethod(request.method)) {
            return failure(id, "scope_denied", request.method + " is the user's: no MCP credential calls it");
        }
        // A LAN credential is checked against the scope table, and only there.
        if (request.lan) {
            // request.lan is what the connection authenticated as when the frame
            // arrived. The client may have been revoked, or have expired, since:
            // it is looked up again here, on the command thread, and the stored
            // scope is the one checked and used from here on.
            const std::optional<detail::LanClient> stored =
                lan ? lan->clients.find(request.lan->clientId) : std::nullopt;
            if (!stored) {
                return failure(id, "invalid_token", "this client is no longer paired");
            }
            request.lan = LanCredential{stored->clientId, stored->name, stored->scope};
            if (auto denied = detail::lanScopeDenied(request.lan->scope, request.method, recordingNow())) {
                return failure(id, "scope_denied", *denied);
            }
            // Below approve, lan.revoke revokes the caller itself only.
            if (request.method == "lan.revoke" && request.lan->scope != LanScope::approve) {
                const Value* target = request.params.find("clientId");
                if (target == nullptr || target->kind() != Value::Kind::string ||
                    target->asString() != request.lan->clientId) {
                    return failure(id, "scope_denied", "lan.revoke of another client needs the approve scope");
                }
            }
            return std::nullopt;
        }
        // Protocol v0 item 32 (Scopes v0, credential-bound methods), whatever
        // the scope: the agent's side is the MCP credential's, the user's side
        // the UI credential's.
        if (!request.scope) {
            if (mcpOnlyMethod(request.method)) {
                return failure(id, "scope_denied", request.method + " is an agent's: the MCP credential only");
            }
            return std::nullopt;
        }
        if (uiOnlyMethod(request.method)) {
            return failure(id, "scope_denied", request.method + " is the user's: the UI credential only");
        }
        if (*request.scope == McpScope::trusted) {
            return std::nullopt;
        }
        for (const detail::McpTool& tool : detail::mcpTools()) {
            if (tool.method == request.method) {
                // A propose credential cannot start a recording, so it cannot end
                // one either: stop and locate end a running recording and commit
                // it (m5b-engine-record), so while one runs they need trusted.
                if (tool.scope == McpScope::propose && endsRecording(request.method) && recordingNow()) {
                    return failure(id, "scope_denied",
                                   std::string(tool.name) + " ends the running recording and needs the trusted scope");
                }
                if (tool.scope == McpScope::propose) {
                    return std::nullopt;
                }
                return failure(id, "scope_denied", std::string(tool.name) + " needs the trusted scope");
            }
        }
        return failure(id, "scope_denied", "no MCP tool runs " + request.method);
    }

    // Command thread, under pumpMutex.
    // Command thread: the agents as last published (agent.changed), by id.
    std::map<std::string, detail::AgentView, std::less<>> agentMarks_;

    // agent.changed for every agent that connected, disconnected, reconnected
    // or acted since the last call (Protocol v0 item 29), in initialize order.
    void publishAgents() {
        std::map<std::string, detail::AgentView, std::less<>> next;
        for (detail::AgentView& agent : agents.snapshot()) {
            const auto before = agentMarks_.find(agent.id);
            if (before == agentMarks_.end() || !(before->second == agent)) {
                events.publish("agent.changed", Object{{"agent", detail::agentJson(agent)}});
            }
            std::string id = agent.id;
            next.emplace(std::move(id), std::move(agent));
        }
        agentMarks_ = std::move(next);
    }

    void handle(std::vector<Pending> requests) {
        // The recording and the passes the engine host committed since the last pump
        // come first: no request's session.changed may overtake theirs.
        syncRecordState();
        publishEndedPasses();
        expireLeases();
        // A parked next_request keeps its agent connected (Protocol v0 item 32).
        for (const auto& [agentId, waiter] : waiters_) {
            (void)waiter;
            agents.touch(agentId);
        }
        agents.expire(options.agentIdleMs);
        expireRequestsOfGoneAgents();
        endPreviewOfGoneAgent();
        publishPreviewEnded();
        for (auto& request : requests) {
            if (request.closed) {
                endConnection(request.connection);
                continue;
            }
            // Envelope errors are answered before the cache and never cached
            // (Protocol v0 item 5), so a retry with the same requestId runs.
            // A request queued before a session.open in the same pump still
            // names the old session: session_mismatch, not a cached answer.
            if (request.sessionId != sessionId) {
                deliver(request,
                        failure(Value(request.requestId), "session_mismatch", "this server serves session " + sessionId));
                continue;
            }
            if (auto denied = scopeDenied(request)) {
                deliver(request, *denied);
                continue;
            }
            const bool cached = !uncachedMethod(request.method);
            if (cached) {
                auto hit = cache.find(cacheKey(request));
                if (hit != cache.end()) {
                    deliver(request, hit->second);
                    continue;
                }
            }
            // The long poll answers itself, now or in a later pump; an empty
            // answer is neither cached nor an action (Protocol v0 item 32).
            if (request.method == "agent.next_request") {
                nextRequest(request);
                continue;
            }
            std::string response = execute(request);
            if (!request.agentId.empty()) {
                agents.acted(request.agentId, request.tool, options.clock());
            }
            if (cached) {
                remember(cacheKey(request), response);
            }
            deliver(request, response);
            closeRemovedLanClients();
        }
        std::vector<ConnectionId> overflow;
        {
            std::lock_guard lock(mutex);
            overflow.swap(closedOverflow);
        }
        for (const ConnectionId connection : overflow) {
            endConnection(connection);
        }
        // What the engine host's tick changed since: a take's start, its durable
        // frames, an early end and its commit (m5b-engine-record); passes and
        // the arm state (m6a-write-passes).
        syncRecordState();
        syncDeviceList();
        publishEndedPasses();
        syncArmState();
        closeRemovedLanClients();
        flushLanState();
        finishImports();
        finishRecovers();
        finishBounces();
        refreshMediaTable();
        // A DELETE that arrived during the pump, and the parked calls the
        // requests (or the clock) answered.
        expireRequestsOfGoneAgents();
        endPreviewOfGoneAgent();
        publishPreviewEnded();
        serveWaiters();
        publishRequestChanges();
        publishAgents();
        events.flush();
    }

    void stopPumpThread() {
        running = false;
        inbox.wake();
        if (pumpThread.joinable()) {
            pumpThread.join();
        }
    }
};

ProtocolServer::ProtocolServer(Transport& transport, session::Session& session, ServerOptions options)
    : impl_(std::make_unique<Impl>(transport, session, std::move(options))) {
    Impl* impl = impl_.get();
    TransportHandlers handlers;
    handlers.onUpgrade = [impl](const HttpRequest& request) { return impl->onUpgrade(request); };
    handlers.onOpen = [impl](ConnectionId connection, const std::string& path) { impl->onOpen(connection, path); };
    handlers.onMessage = [impl](ConnectionId connection, const std::string& text) { impl->onMessage(connection, text); };
    handlers.onClose = [impl](ConnectionId connection) { impl->onClose(connection); };
    handlers.onHttp = [impl](const HttpRequest& request) { return impl->onHttp(request); };
    impl_->loopback.setHandlers(std::move(handlers));
    if (impl_->lan) {
        // The LAN listener's ids carry kLanBit from here on.
        TransportHandlers lanHandlers;
        lanHandlers.onUpgrade = [impl](const HttpRequest& request) { return impl->lanUpgrade(request); };
        lanHandlers.onOpen = [impl](ConnectionId connection, const std::string& path) {
            impl->onOpen(connection | kLanBit, path);
        };
        lanHandlers.onMessage = [impl](ConnectionId connection, const std::string& text) {
            impl->onMessage(connection | kLanBit, text);
        };
        lanHandlers.onClose = [impl](ConnectionId connection) { impl->onClose(connection | kLanBit); };
        lanHandlers.onHttp = [impl](const HttpRequest& request) { return impl->lanHttp(request); };
        impl_->lan->options.transport->setHandlers(std::move(lanHandlers));
    }
    impl_->refreshMediaTable();
    impl_->refreshPendingTakes();
    impl_->syncRecordState();  // the state the first record.changed is compared with
    impl_->syncArmState();     // and the first automation.armed
}

ProtocolServer::~ProtocolServer() {
    stop();
}

void ProtocolServer::start() {
    if (impl_->started) {
        return;
    }
    impl_->port = impl_->loopback.listen(impl_->options.host, impl_->options.port).port;
    if (auto& lan = impl_->lan) {
        std::uint16_t bound = 0;
        try {
            bound = lan->options.transport
                        ->listenTls(lan->options.host, lan->options.port, impl_->lanListenOptions())
                        .port;
        } catch (const std::exception& e) {
            impl_->loopback.stop();
            throw LanLaunchError("lan_bind_failed", std::string("cannot listen on ") + lan->options.host + ": " + e.what());
        }
        {
            std::lock_guard lock(lan->mutex);
            lan->port = bound;
            lan->origins = lanOrigins(lan->names, bound);
        }
        // The bootstrap code exists only while no paired client holds approve.
        if (!lan->clients.anyApprover()) {
            lan->pairing.start(LanScope::approve, std::nullopt);
        }
    }
    impl_->started = true;
    if (impl_->options.pumpThread) {
        impl_->running = true;
        Impl* impl = impl_.get();
        impl_->pumpThread = std::thread([impl] {
            while (impl->running) {
                // A condition wait: wakes on a request or on stop(); the
                // timeout only bounds a missed wake-up.
                auto requests = impl->inbox.waitDrain(std::chrono::milliseconds(250));
                std::lock_guard lock(impl->pumpMutex);
                try {
                    impl->handle(std::move(requests));
                } catch (...) {
                    // execute() answers every exception itself; this only
                    // keeps the thread alive if sending or caching throws
                    // (bad_alloc, say). An exception leaving a thread
                    // function would end the process.
                }
            }
        });
    }
}

void ProtocolServer::stop() {
    impl_->stopPumpThread();
    {
        // A parked next_request is answered empty, so no transport thread
        // waits on it while the transport stops.
        std::lock_guard lock(impl_->pumpMutex);
        impl_->releaseAllWaiters();
    }
    if (impl_->started) {
        // No transport thread is left waiting on an MCP answer after this.
        impl_->loopback.stop();
        if (impl_->lan) {
            impl_->lan->options.transport->stop();
            // The last chance before a restart reads the file: a removal that
            // is not on disk yet is tried once more.
            impl_->lan->clients.flush();
        }
        impl_->started = false;
    }
    // A running import or recovery is interrupted and ends cancelled before the
    // worker joins.
    impl_->jobs.cancelUncommitted();
    impl_->jobs.stop();
    // m6c-bounce: a bounce's render has returned (cancelled) or never ran; the
    // engine host gets its graph back and nothing is committed.
    std::lock_guard lock(impl_->pumpMutex);
    impl_->finishBounces();
}

std::size_t ProtocolServer::pump() {
    std::lock_guard lock(impl_->pumpMutex);
    impl_->closeLateLanSockets();
    auto requests = impl_->inbox.drain();
    const std::size_t count = requests.size();
    impl_->handle(std::move(requests));
    impl_->returnRenderInstances();
    return count;
}

const std::string& ProtocolServer::token() const noexcept {
    return impl_->token;
}

const std::string& ProtocolServer::mcpToken() const noexcept {
    return impl_->mcpToken;
}

const std::string& ProtocolServer::sessionId() const noexcept {
    return impl_->sessionId;
}

std::uint16_t ProtocolServer::port() const noexcept {
    return impl_->port;
}

std::optional<LanReady> ProtocolServer::lanReady() const {
    auto& lan = impl_->lan;
    if (!lan) {
        return std::nullopt;
    }
    LanReady ready;
    {
        std::lock_guard lock(lan->mutex);
        ready.port = lan->port;
        ready.origins = lan->origins;
    }
    ready.fingerprint = lan->certificate.fingerprint;
    if (!lan->clients.anyApprover()) {
        if (const auto code = lan->pairing.outstanding()) {
            ready.pairingCode = code->code;
            ready.pairingExpiresInMs = code->expiresIn.count();
        }
    }
    return ready;
}

void ProtocolServer::publishRevision(const command::Revision& revision) {
    impl_->events.publishRevision(revision);
    impl_->refreshMediaTable();
}

EventStream& ProtocolServer::events() noexcept {
    return impl_->events;
}

RealtimeChannel& ProtocolServer::realtime() noexcept {
    return impl_->realtime;
}

std::string_view mcpScopeName(McpScope scope) noexcept {
    return scope == McpScope::trusted ? "trusted" : "propose";
}

session::Session& ProtocolServer::session() noexcept {
    return *impl_->session;
}

void ProtocolServer::handleMcp(const HttpRequest& request, std::function<void(HttpResponse)> complete) {
    impl_->handleMcp(request, complete);
}

std::size_t ProtocolServer::runJobs() {
    return impl_->jobs.runQueued();
}

bool ProtocolServer::waitJob(const std::string& jobId, std::chrono::milliseconds timeout) {
    return impl_->jobs.wait(jobId, timeout);
}

std::optional<json::Value> ProtocolServer::jobStatus(const std::string& jobId) const {
    return impl_->jobs.status(jobId);
}

const std::vector<std::string_view>& detail::protocolMethods() {
    return kMethods;
}

}  // namespace siann::protocol
