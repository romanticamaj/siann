// engine.midi_inputs and engine.select_midi_inputs, and engine.status's midiInputs
// (m6b-midi-input; spec, Protocol v0 item 42) on a fake port. The engine's real port is
// tested in apps/engine/tests.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <optional>
#include <set>
#include <string>
#include <vector>

#include "siann/protocol/transport_port.hpp"
#include "support/protocol_fixture.hpp"
#include "support/rate_port.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;
using protocol::MidiInputDescription;
using protocol::ServerOptions;
using protocol::TransportPortError;

namespace {

class MidiPort final : public RatePort {
public:
    MidiPort() : RatePort(std::nullopt) {}  // no audio device: none is needed
    std::vector<MidiInputDescription> midiInputs() const override { return inputs; }
    std::vector<MidiInputDescription> selectMidiInputs(const std::vector<std::string>& ids) override {
        selected.push_back(ids);
        if (refusal) {
            throw TransportPortError(*refusal, "the port refused");
        }
        for (MidiInputDescription& input : inputs) {
            const auto at = std::find(ids.begin(), ids.end(), input.id);
            input.port = at == ids.end() ? std::nullopt : std::optional<int>(static_cast<int>(at - ids.begin()));
        }
        return inputs;
    }
    protocol::EngineStatus status() const override {
        protocol::EngineStatus out = RatePort::status();
        out.midiInputs = counted;
        return out;
    }

    std::vector<MidiInputDescription> inputs{{"a", "Keys", std::nullopt}, {"b", "Pads", std::nullopt}};
    std::vector<protocol::MidiInputStatus> counted;
    std::vector<std::vector<std::string>> selected;
    std::optional<std::string> refusal;
};

ServerOptions withPort(MidiPort& port) {
    ServerOptions options = manualOptions();
    options.transportPort = &port;
    return options;
}

Value ids(Value list) {
    return Value(Object{{"ids", std::move(list)}});
}

}  // namespace

TEST_CASE("engine.midi_inputs lists id, name and open, with port on an open one", "[protocol][midi][devices]") {
    MidiPort port;
    port.inputs[1].port = 0;
    Fixture f(withPort(port));
    CHECK(canonical(f.ok(f.authed(), "engine.midi_inputs")) ==
          R"({"inputs":[{"id":"a","name":"Keys","open":false,"port":null},{"id":"b","name":"Pads","open":true,"port":0}]})");
}

TEST_CASE("engine.select_midi_inputs opens the ids in order and closes the rest; an empty list closes all",
          "[protocol][midi][devices]") {
    MidiPort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    CHECK(canonical(f.ok(c, "engine.select_midi_inputs", ids(Value(Array{Value("b"), Value("a")})))) ==
          R"({"inputs":[{"id":"a","name":"Keys","open":true,"port":1},{"id":"b","name":"Pads","open":true,"port":0}]})");
    CHECK(canonical(f.ok(c, "engine.select_midi_inputs", ids(Value(Array{})))) ==
          R"({"inputs":[{"id":"a","name":"Keys","open":false,"port":null},{"id":"b","name":"Pads","open":false,"port":null}]})");
    CHECK(port.selected == std::vector<std::vector<std::string>>{{"b", "a"}, {}});
    CHECK(f.session.history().revisions().size() == 1);  // engine state, no revision
}

TEST_CASE("ids must be an array of distinct strings, at most 8; the port's refusals are the method's codes",
          "[protocol][midi][devices]") {
    MidiPort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    Array nine;
    for (int i = 0; i < 9; ++i) {
        nine.push_back(Value("in" + std::to_string(i)));
    }
    for (const Value& params :
         {Value(Object{}), ids(Value("a")), ids(Value(nullptr)), ids(Value(Array{Value(1)})),
          ids(Value(Array{Value("a"), Value("a")})), ids(Value(nine))}) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "engine.select_midi_inputs", params)) == "invalid_params");
    }
    CHECK(port.selected.empty());
    for (const std::string code : {"not_found", "device_open_failed"}) {
        port.refusal = code;
        CHECK(errorCode(f.call(c, "engine.select_midi_inputs", ids(Value(Array{Value("a")})))) == code);
    }
}

TEST_CASE("without a port both MIDI input methods are not_supported", "[protocol][midi][devices]") {
    Fixture f;
    const ConnectionId c = f.authed();
    CHECK(errorCode(f.call(c, "engine.midi_inputs")) == "not_supported");
    CHECK(errorCode(f.call(c, "engine.select_midi_inputs", ids(Value(Array{})))) == "not_supported");
}

TEST_CASE("engine.capabilities lists both methods and features.midiInput", "[protocol][midi][devices]") {
    for (const bool with : {false, true}) {
        INFO("with a port: " << with);
        MidiPort port;
        Fixture f(with ? withPort(port) : manualOptions());
        const Value capabilities = f.ok(f.authed(), "engine.capabilities");
        const auto& methods = at(capabilities, "methods").asArray();
        for (const char* name : {"engine.midi_inputs", "engine.select_midi_inputs"}) {
            CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == name; }));
        }
        CHECK(at(at(capabilities, "features"), "midiInput").asBool() == with);
    }
}

TEST_CASE("engine.status carries midiInputs with midiInboxDrops and midiLateEvents as decimal strings",
          "[protocol][midi][devices]") {
    MidiPort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    CHECK(at(f.ok(c, "engine.status"), "midiInputs").asArray().empty());
    port.counted = {{"b", "Pads", 0, 9'007'199'254'740'993U, 4}};
    CHECK(canonical(at(f.ok(c, "engine.status"), "midiInputs")) ==
          R"([{"id":"b","midiInboxDrops":"9007199254740993","midiLateEvents":"4","name":"Pads","port":0}])");
}

TEST_CASE("a duplicate engine.select_midi_inputs is answered from the cache", "[protocol][midi][devices]") {
    MidiPort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::string request = f.request("req_midi", "engine.select_midi_inputs", ids(Value(Array{Value("a")})));
    for (int i = 0; i < 2; ++i) {
        f.transport.deliver(c, request);
        f.server.pump();
    }
    CHECK(port.selected.size() == 1);
}
