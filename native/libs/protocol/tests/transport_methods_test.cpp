// transport.play, transport.stop, transport.locate and engine.status (spec,
// Protocol v0 item 18, m4-engine-device), engine.devices and
// engine.select_device (item 22, m5-engine-sessions-devices),
// transport.set_cycle and transport.set_click with transport.changed (item 26,
// m5-ui-engine-loop-click), transport.set_punch, set_preroll and set_count_in
// (item 34, m5b-engine-punch-count-in) through the
// TransportPort: the server side only, on a fake port. The engine's real port is tested in
// apps/engine/tests.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <limits>
#include <optional>
#include <set>
#include <stdexcept>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

#include "siann/protocol/record_port.hpp"
#include "siann/protocol/transport_port.hpp"
#include "support/protocol_fixture.hpp"
#include "support/rate_port.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;
using protocol::EngineStatus;
using protocol::ServerOptions;
using protocol::TransportPort;
using protocol::TransportPortError;
using protocol::TransportState;

namespace {

class FakePort final : public TransportPort {
public:
    TransportState play() override {
        ++calls;
        refuseIfAsked();
        playing = true;
        return state();
    }
    TransportState stop() override {
        ++calls;
        refuseIfAsked();
        playing = false;
        return state();
    }
    TransportState locate(std::int64_t frames) override {
        ++calls;
        refuseIfAsked();
        position = frames;
        return state();
    }
    TransportState setCycle(bool enabled) override {
        ++calls;
        cycleCalls.push_back(enabled);
        refuseIfAsked();
        cycle = enabled;
        return state();
    }
    TransportState setClick(bool enabled, std::optional<std::int32_t> gainMilliDb) override {
        ++calls;
        clickCalls.emplace_back(enabled, gainMilliDb);
        refuseIfAsked();
        click.enabled = enabled;
        if (gainMilliDb) {
            click.gainMilliDb = *gainMilliDb;
        }
        return state();
    }
    TransportState setPunch(bool punchIn, bool punchOut) override {
        ++calls;
        punchCalls.emplace_back(punchIn, punchOut);
        refuseIfAsked();
        punch = protocol::PunchState{punchIn, punchOut};
        return state();
    }
    TransportState setPreroll(bool enabled, std::optional<std::int32_t> bars) override {
        ++calls;
        prerollCalls.emplace_back(enabled, bars);
        refuseIfAsked();
        preroll = protocol::BarsState{enabled, bars.value_or(preroll.bars)};
        return state();
    }
    TransportState setCountIn(bool enabled, std::optional<std::int32_t> bars) override {
        ++calls;
        countInCalls.emplace_back(enabled, bars);
        refuseIfAsked();
        countIn = protocol::BarsState{enabled, bars.value_or(countIn.bars)};
        return state();
    }
    EngineStatus status() const override {
        EngineStatus out = reported;
        out.cycle = cycle;
        out.click = click;
        out.punch = punch;
        out.preroll = preroll;
        out.countIn = countIn;
        return out;
    }
    std::vector<protocol::DeviceDescription> devices() const override {
        ++deviceListings;
        return listed;
    }
    protocol::DeviceInfo selectDevice(const std::string& id) override {
        ++calls;
        selected.push_back(id);
        refuseIfAsked();
        return protocol::DeviceInfo{id, 44'100, 128, 128, 64};
    }
    // m5c-engine-device-config: a selection with the device's own rate or size.
    protocol::DeviceInfo selectDeviceWithConfig(const std::string& id, const std::optional<std::string>& inputId,
                                                const protocol::DeviceConfigRequest& request) override {
        ++calls;
        configured.push_back({id, inputId, request.sampleRate, request.bufferFrames});
        refuseIfAsked();
        return protocol::DeviceInfo{id, request.sampleRate.value_or(44'100), request.bufferFrames.value_or(128), 128, 64};
    }
    void openControlPanel() override {
        ++calls;
        ++panels;
        if (!panelsShown) {
            TransportPort::openControlPanel();  // the port's default
        }
        refuseIfAsked();
    }
    bool controlPanels() const override { return panelsShown; }
    // m5c-engine-device-info: one change per set flag, as the engine host gives it.
    bool takeDevicesChanged() override { return std::exchange(devicesChanged, false); }
    bool watchesDeviceList() const override { return watchesList; }
    // m5b-engine-load-loudness: never no_device (the meter is the engine's).
    void resetLoudness() override {
        ++calls;
        ++loudnessResets;
    }
    // m5c-engine-io (Protocol v0 item 46): with `io` false, the port's defaults.
    protocol::MainOutput setMainOutput(int first) override {
        ++calls;
        if (!io) {
            return TransportPort::setMainOutput(first);
        }
        mainCalls.push_back(first);
        refuseIfAsked();
        mainOutput = protocol::MainOutput{first < outputs - 1 ? first : 0, first};
        return mainOutput;
    }
    protocol::TestTone testTone(int first, int channels) override {
        ++calls;
        if (!io) {
            return TransportPort::testTone(first, channels);
        }
        toneCalls.push_back(first);
        toneChannels.push_back(channels);
        refuseIfAsked();
        return protocol::TestTone{first, channels, 1'000};
    }
    int setInputMeters(bool enabled) override {
        ++calls;
        if (!io) {
            return TransportPort::setInputMeters(enabled);
        }
        meterCalls.push_back(enabled);
        refuseIfAsked();
        metering = enabled;
        return inputMeterChannels();
    }
    int inputMeterChannels() const override {
        if (!io) {
            return TransportPort::inputMeterChannels();
        }
        return metering ? inputs : 0;
    }
    bool deviceIo() const override { return io; }

    int calls = 0;
    int loudnessResets = 0;
    // m5c-engine-io.
    bool io = true;
    int outputs = 4;
    int inputs = 2;
    bool metering = false;
    protocol::MainOutput mainOutput{};
    std::vector<int> mainCalls;
    std::vector<int> toneCalls;
    std::vector<int> toneChannels;
    std::vector<bool> meterCalls;
    struct Configured {
        std::string id;
        std::optional<std::string> inputId;
        std::optional<std::int64_t> sampleRate;
        std::optional<int> bufferFrames;
    };
    std::vector<Configured> configured;
    int panels = 0;
    bool panelsShown = false;
    bool devicesChanged = false;
    bool watchesList = false;
    mutable int deviceListings = 0;
    std::vector<std::string> selected;
    std::vector<protocol::DeviceDescription> listed;
    bool playing = false;
    std::int64_t position = 1'024;
    bool cycle = false;
    protocol::ClickState click;
    std::vector<bool> cycleCalls;
    std::vector<std::pair<bool, std::optional<std::int32_t>>> clickCalls;
    protocol::PunchState punch;
    protocol::BarsState preroll{false, protocol::BarsState::kDefaultPrerollBars};
    protocol::BarsState countIn{false, protocol::BarsState::kDefaultCountInBars};
    std::vector<std::pair<bool, bool>> punchCalls;
    std::vector<std::pair<bool, std::optional<std::int32_t>>> prerollCalls;
    std::vector<std::pair<bool, std::optional<std::int32_t>>> countInCalls;
    std::optional<std::string> refusal;
    EngineStatus reported;

private:
    TransportState state() const {
        TransportState out{playing, position, cycle, click};
        out.punch = punch;
        out.preroll = preroll;
        out.countIn = countIn;
        return out;
    }
    void refuseIfAsked() const {
        if (refusal) {
            throw TransportPortError(*refusal, "the port refused");
        }
    }
};

ServerOptions withPort(TransportPort& port) {
    ServerOptions options = manualOptions();
    options.transportPort = &port;
    return options;
}

Value frames(const std::string& text) {
    return Value(Object{{"frames", Value(text)}});
}

std::set<std::string> keysOf(const Value& object) {
    std::set<std::string> keys;
    for (const auto& [key, value] : object.asObject()) {
        (void)value;
        keys.insert(key);
    }
    return keys;
}

}  // namespace

TEST_CASE("transport methods play, stop and locate through the port", "[protocol][transport]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const Value played = f.ok(c, "transport.play");
    CHECK(at(played, "playing").asBool());
    CHECK(at(played, "position").asString() == "1024");

    const Value located = f.ok(c, "transport.locate", frames("96000"));
    CHECK(at(located, "playing").asBool());
    CHECK(at(located, "position").asString() == "96000");
    CHECK(port.position == 96'000);

    const Value stopped = f.ok(c, "transport.stop");
    CHECK_FALSE(at(stopped, "playing").asBool());
    CHECK(at(stopped, "position").asString() == "96000");
    CHECK(port.calls == 3);
}

TEST_CASE("transport.locate takes a decimal string and nothing else", "[protocol][transport]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const std::vector<Value> bad = {
        Value(Object{}),                            // missing
        Value(Object{{"frames", Value(96000)}}),    // a number
        Value(Object{{"frames", Value(nullptr)}}),  // null
        frames(""), frames("-1"), frames("12a"), frames("1.5"),
        frames("9999999999999999999"),  // past what a position holds
    };
    for (const Value& params : bad) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "transport.locate", params)) == "invalid_params");
    }
    CHECK(port.calls == 0);
}

TEST_CASE("a port's refusal is the method's error code", "[protocol][transport]") {
    FakePort port;
    port.refusal = "no_device";
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    CHECK(errorCode(f.call(c, "transport.play")) == "no_device");
    CHECK(errorCode(f.call(c, "transport.stop")) == "no_device");
    const Value refused = f.call(c, "transport.locate", frames("0"));
    CHECK(errorCode(refused) == "no_device");
    CHECK(at(at(refused, "error"), "message").asString() == "the port refused");
}

TEST_CASE("engine.status carries the device and the driver's timing, counts as decimal strings",
          "[protocol][transport]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    SECTION("with a device") {
        port.reported.device = protocol::DeviceInfo{"fake", 48'000, 256, 256, 128};
        port.reported.playing = true;
        port.reported.xruns = 7;
        port.reported.maxCallbackMicros = 20'000.5;
        port.reported.unmeasuredCallbacks = 3;
        port.reported.underruns = 18'446'744'073'709'551'615U;
        port.reported.srcUnderruns = 5;
        port.reported.midiEventsDropped = 9'007'199'254'740'993U;

        const Value status = f.ok(c, "engine.status");
        CHECK(keysOf(status) == std::set<std::string>{"device", "playing", "cycle", "click", "recording", "armed",
                                                      "punch", "preroll", "countIn", "xruns",
                                                      "maxCallbackMicros", "unmeasuredCallbacks", "underruns",
                                                      "srcUnderruns", "midiEventsDropped", "midiInputs",
                                                      "monitorRoundTripFrames",
                                                      "load", "agents"});
        CHECK(at(status, "agents").asArray().empty());  // m5b-engine-plan-metadata: no MCP session yet
        CHECK(at(status, "monitorRoundTripFrames").isNull());  // m5b-engine-monitoring: no input open
        const Value& device = at(status, "device");
        CHECK(keysOf(device) == std::set<std::string>{"id", "sampleRate", "bufferFrames", "inputLatencyFrames", "input",
                                                      "outputLatencyFrames", "outputChannels", "mainOutput"});
        CHECK(at(device, "id").asString() == "fake");
        CHECK(at(device, "sampleRate").asNumber() == 48'000);
        CHECK(at(device, "bufferFrames").asNumber() == 256);
        CHECK(at(device, "inputLatencyFrames").asNumber() == 256);
        CHECK(at(device, "outputLatencyFrames").asNumber() == 128);
        CHECK(at(status, "playing").asBool());
        CHECK(at(status, "xruns").asString() == "7");
        CHECK(at(status, "maxCallbackMicros").asNumber() == 20'000.5);
        CHECK(at(status, "unmeasuredCallbacks").asString() == "3");
        CHECK(at(status, "underruns").asString() == "18446744073709551615");
        CHECK(at(status, "srcUnderruns").asString() == "5");
        CHECK(at(status, "midiEventsDropped").asString() == "9007199254740993");  // m6b-midi-graph
    }
    SECTION("without a device") {
        port.reported.deviceError = protocol::DeviceProblem{"no_device", "no output device"};

        const Value status = f.ok(c, "engine.status");
        CHECK(at(status, "device").kind() == Value::Kind::null);
        CHECK(keysOf(at(status, "deviceError")) == std::set<std::string>{"code", "message"});
        CHECK(at(at(status, "deviceError"), "code").asString() == "no_device");
        CHECK(at(at(status, "deviceError"), "message").asString() == "no output device");
        CHECK_FALSE(at(status, "playing").asBool());
        CHECK(at(status, "xruns").asString() == "0");
    }
}

TEST_CASE("without a port the four methods are not_supported", "[protocol][transport]") {
    Fixture f;
    const ConnectionId c = f.authed();
    CHECK(errorCode(f.call(c, "transport.play")) == "not_supported");
    CHECK(errorCode(f.call(c, "transport.stop")) == "not_supported");
    CHECK(errorCode(f.call(c, "transport.locate", frames("0"))) == "not_supported");
    CHECK(errorCode(f.call(c, "engine.status")) == "not_supported");
}

TEST_CASE("engine.capabilities lists the methods and says whether a port is there", "[protocol][transport]") {
    const auto hasMethod = [](const Value& capabilities, const std::string& name) {
        const auto& methods = at(capabilities, "methods").asArray();
        return std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == name; });
    };
    for (const bool withTransport : {false, true}) {
        INFO("with a port: " << withTransport);
        FakePort port;
        Fixture f(withTransport ? withPort(port) : manualOptions());
        const Value capabilities = f.ok(f.authed(), "engine.capabilities");
        for (const char* name : {"transport.play", "transport.stop", "transport.locate", "engine.status"}) {
            INFO(name);
            CHECK(hasMethod(capabilities, name));
        }
        CHECK(at(at(capabilities, "features"), "transport").asBool() == withTransport);
    }
}

TEST_CASE("a duplicate requestId returns the cached response and runs nothing twice", "[protocol][transport]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const std::string request = f.request("req_play", "transport.play", Value(Object{}));
    f.transport.deliver(c, request);
    f.server.pump();
    f.transport.deliver(c, request);
    f.server.pump();
    CHECK(port.calls == 1);
    const auto sent = f.transport.sent(c);
    REQUIRE(sent.size() >= 2);
    CHECK(sent[sent.size() - 1] == sent[sent.size() - 2]);
}

TEST_CASE("a stale expectedRevision runs nothing", "[protocol][transport]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const std::vector<std::pair<std::string, Value>> methods = {{"transport.play", Value(Object{})},
                                                                {"transport.stop", Value(Object{})},
                                                                {"transport.locate", frames("0")},
                                                                {"engine.status", Value(Object{})}};
    int id = 0;
    for (const auto& [method, params] : methods) {
        INFO(method);
        const std::string requestId = "stale_" + std::to_string(++id);
        f.transport.deliver(c, jcs::canonicalize(Value(Object{{"requestId", Value(requestId)},
                                                              {"sessionId", Value(f.server.sessionId())},
                                                              {"method", Value(method)},
                                                              {"params", params},
                                                              {"expectedRevision", Value("rev_not_the_head")}})));
        f.server.pump();
        const auto sent = f.transport.sent(c);
        REQUIRE_FALSE(sent.empty());
        CHECK(errorCode(json::parse(sent.back())) == "revision_mismatch");
    }
    CHECK(port.calls == 0);
}

TEST_CASE("engine.devices lists the port's devices with the five fields", "[protocol][transport][devices]") {
    FakePort port;
    port.listed = {{"fake", "fake", "fake", false, true},
                   {"Windows Audio/Speakers", "Windows Audio", "Speakers", true, false}};
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const Value result = f.ok(c, "engine.devices");
    CHECK(keysOf(result) == std::set<std::string>{"devices"});
    const auto& devices = at(result, "devices").asArray();
    REQUIRE(devices.size() == 2);
    for (const Value& device : devices) {
        // What a client of item 22 reads; item 39's fields have their own test.
        for (const char* key : {"id", "type", "name", "isDefault", "current", "inputChannels", "outputChannels"}) {
            CHECK(keysOf(device).count(key) == 1);
        }
        CHECK(at(device, "isDefault").kind() == Value::Kind::boolean);
        CHECK(at(device, "current").kind() == Value::Kind::boolean);
    }
    CHECK(at(devices[0], "id").asString() == "fake");
    CHECK(at(devices[0], "type").asString() == "fake");
    CHECK(at(devices[0], "name").asString() == "fake");
    CHECK_FALSE(at(devices[0], "isDefault").asBool());
    CHECK(at(devices[0], "current").asBool());
    CHECK(at(devices[1], "id").asString() == "Windows Audio/Speakers");
    CHECK(at(devices[1], "type").asString() == "Windows Audio");
    CHECK(at(devices[1], "name").asString() == "Speakers");
    CHECK(at(devices[1], "isDefault").asBool());
    CHECK_FALSE(at(devices[1], "current").asBool());
    CHECK(port.deviceListings == 1);
}

TEST_CASE("engine.devices carries the default input and the open device's details", "[protocol][transport][devices][device_info]") {
    FakePort port;
    protocol::DeviceDescription running{"test/out", "test", "out", true, true};
    running.sampleRates = std::vector<std::int64_t>{44'100, 192'000};
    running.bufferSizes = std::vector<int>{32, 256};
    running.outputChannelNames = std::vector<std::string>{"Main L", "Main R"};
    running.hasControlPanel = true;
    protocol::DeviceDescription mic{"test/mic", "test", "mic", false, false};
    mic.outputChannels = 0;
    mic.isDefaultInput = true;
    mic.inputChannelNames = std::vector<std::string>{"Mic 1"};
    port.listed = {running, mic, {"test/other", "test", "other", false, false}};
    Fixture f(withPort(port));

    const Value result = f.ok(f.authed(), "engine.devices");
    const auto& devices = at(result, "devices").asArray();
    REQUIRE(devices.size() == 3);
    for (const Value& device : devices) {
        CHECK(keysOf(device) == std::set<std::string>{"id", "type", "name", "isDefault", "current", "inputChannels",
                                                      "outputChannels", "isDefaultInput", "sampleRates", "bufferSizes",
                                                      "inputChannelNames", "outputChannelNames", "hasControlPanel",
                                                      "separateInputOutput"});
    }
    CHECK_FALSE(at(devices[0], "isDefaultInput").asBool());
    CHECK(canonical(at(devices[0], "sampleRates")) == "[44100,192000]");
    CHECK(canonical(at(devices[0], "bufferSizes")) == "[32,256]");
    CHECK(canonical(at(devices[0], "outputChannelNames")) == R"(["Main L","Main R"])");
    CHECK(at(devices[0], "inputChannelNames").isNull());
    CHECK(at(devices[0], "hasControlPanel").asBool());
    CHECK(at(devices[1], "isDefaultInput").asBool());
    CHECK_FALSE(at(devices[1], "isDefault").asBool());
    CHECK(canonical(at(devices[1], "inputChannelNames")) == R"(["Mic 1"])");
    for (const char* key : {"sampleRates", "bufferSizes", "outputChannelNames", "hasControlPanel"}) {
        INFO(key);
        CHECK(at(devices[1], key).isNull());
        CHECK(at(devices[2], key).isNull());
    }
    CHECK(at(devices[2], "inputChannelNames").isNull());
    CHECK_FALSE(at(devices[2], "isDefaultInput").asBool());
}

TEST_CASE("a device list change is one engine.devices_changed to every subscribed connection",
          "[protocol][transport][devices][device_info]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId subscribed = f.authed(true);
    const ConnectionId second = f.authed(true);
    const ConnectionId silent = f.authed(false);
    const auto stranger = f.transport.connect();  // never authenticates
    REQUIRE(stranger.connection.has_value());
    const auto changes = [&f](ConnectionId connection) {
        const std::vector<Value> events = f.events(connection);
        return std::count_if(events.begin(), events.end(),
                             [](const Value& event) { return at(event, "type").asString() == "engine.devices_changed"; });
    };

    f.server.pump();
    CHECK(changes(subscribed) == 0);

    port.devicesChanged = true;
    f.server.pump();
    CHECK(changes(subscribed) == 1);
    CHECK(changes(second) == 1);
    CHECK(f.events(silent).empty());
    CHECK(f.transport.sent(*stranger.connection).empty());
    f.server.pump();
    CHECK(changes(subscribed) == 1);
    CHECK(port.deviceListings == 0);  // the client lists again, not the server

    // Nothing beyond the envelope.
    const Value event = f.events(subscribed).back();
    CHECK(keysOf(event) ==
          std::set<std::string>{"schema", "seq", "type", "sessionId", "revision"});
}

TEST_CASE("engine.capabilities says whether devices have details and the list is watched",
          "[protocol][transport][devices][device_info]") {
    const auto features = [](Fixture& f) { return at(f.ok(f.authed(), "engine.capabilities"), "features"); };
    {
        Fixture f;
        CHECK_FALSE(at(features(f), "deviceInfo").asBool());
        CHECK_FALSE(at(features(f), "deviceListEvents").asBool());
    }
    FakePort port;
    Fixture f(withPort(port));
    CHECK(at(features(f), "deviceInfo").asBool());
    CHECK_FALSE(at(features(f), "deviceListEvents").asBool());
    port.watchesList = true;
    CHECK(at(features(f), "deviceListEvents").asBool());
}

TEST_CASE("engine.select_device returns the device object engine.status carries", "[protocol][transport][devices]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const Value device = f.ok(c, "engine.select_device", Value(Object{{"id", Value("fake")}}));
    CHECK(keysOf(device) ==
          std::set<std::string>{"id", "sampleRate", "bufferFrames", "inputLatencyFrames", "outputLatencyFrames", "input",
                                "outputChannels", "mainOutput"});
    CHECK(at(device, "id").asString() == "fake");
    CHECK(at(device, "sampleRate").asNumber() == 44'100);
    CHECK(at(device, "bufferFrames").asNumber() == 128);
    CHECK(at(device, "inputLatencyFrames").asNumber() == 128);
    CHECK(at(device, "outputLatencyFrames").asNumber() == 64);
    CHECK(port.selected == std::vector<std::string>{"fake"});
}

TEST_CASE("engine.select_device needs a string id", "[protocol][transport][devices]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::vector<Value> bad = {Value(Object{}), Value(Object{{"id", Value(3)}}),
                                    Value(Object{{"id", Value(nullptr)}}), Value(Object{{"id", Value(Array{})}})};
    for (const Value& params : bad) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "engine.select_device", params)) == "invalid_params");
    }
    CHECK(port.selected.empty());
}

TEST_CASE("the port's not_found and device_open_failed are engine.select_device's codes",
          "[protocol][transport][devices]") {
    for (const std::string& code : {std::string("not_found"), std::string("device_open_failed")}) {
        INFO(code);
        FakePort port;
        port.refusal = code;
        Fixture f(withPort(port));
        const ConnectionId c = f.authed();
        const Value refused = f.call(c, "engine.select_device", Value(Object{{"id", Value("nope")}}));
        CHECK(errorCode(refused) == code);
        CHECK(at(at(refused, "error"), "message").asString() == "the port refused");
    }
}

TEST_CASE("without a port engine.devices and engine.select_device are not_supported",
          "[protocol][transport][devices]") {
    Fixture f;
    const ConnectionId c = f.authed();
    CHECK(errorCode(f.call(c, "engine.devices")) == "not_supported");
    CHECK(errorCode(f.call(c, "engine.select_device", Value(Object{{"id", Value("fake")}}))) == "not_supported");
}

TEST_CASE("engine.capabilities lists engine.devices and engine.select_device", "[protocol][transport][devices]") {
    Fixture f;
    const Value capabilities = f.ok(f.authed(), "engine.capabilities");
    const auto& methods = at(capabilities, "methods").asArray();
    for (const char* name : {"engine.devices", "engine.select_device"}) {
        INFO(name);
        CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == name; }));
    }
}

TEST_CASE("device methods: a duplicate requestId is cached and a stale expectedRevision runs nothing",
          "[protocol][transport][devices]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const std::string request = f.request("req_select", "engine.select_device", Value(Object{{"id", Value("fake")}}));
    f.transport.deliver(c, request);
    f.server.pump();
    f.transport.deliver(c, request);
    f.server.pump();
    CHECK(port.selected.size() == 1);
    const auto sent = f.transport.sent(c);
    REQUIRE(sent.size() >= 2);
    CHECK(sent[sent.size() - 1] == sent[sent.size() - 2]);

    int id = 0;
    for (const auto& [method, params] : std::vector<std::pair<std::string, Value>>{
             {"engine.devices", Value(Object{})}, {"engine.select_device", Value(Object{{"id", Value("fake")}})}}) {
        INFO(method);
        f.transport.deliver(c, jcs::canonicalize(Value(Object{{"requestId", Value("stale_dev_" + std::to_string(++id))},
                                                              {"sessionId", Value(f.server.sessionId())},
                                                              {"method", Value(method)},
                                                              {"params", params},
                                                              {"expectedRevision", Value("rev_not_the_head")}})));
        f.server.pump();
        const auto after = f.transport.sent(c);
        REQUIRE_FALSE(after.empty());
        CHECK(errorCode(json::parse(after.back())) == "revision_mismatch");
    }
    CHECK(port.selected.size() == 1);
    CHECK(port.deviceListings == 0);
}

// ---- m5-ui-engine-loop-click (Protocol v0 item 26) -------------------------

namespace {

Value enabled(bool on) {
    return Value(Object{{"enabled", Value(on)}});
}

Value clickParams(bool on, double gain) {
    return Value(Object{{"enabled", Value(on)}, {"gainMilliDb", Value(gain)}});
}

std::vector<Value> transportEvents(const Harness& f, ConnectionId connection) {
    std::vector<Value> out;
    for (Value& event : f.events(connection)) {
        if (at(event, "type").asString() == "transport.changed") {
            out.push_back(std::move(event));
        }
    }
    return out;
}

void checkTransportResult(const Value& result, bool cycle, bool clickOn, double gain) {
    CHECK(keysOf(result) == std::set<std::string>{"playing", "position", "cycle", "click", "recording", "armed",
                                                  "punch", "preroll", "countIn"});
    CHECK(at(result, "cycle").asBool() == cycle);
    CHECK(keysOf(at(result, "click")) == std::set<std::string>{"enabled", "gainMilliDb"});
    CHECK(at(at(result, "click"), "enabled").asBool() == clickOn);
    CHECK(at(at(result, "click"), "gainMilliDb").asNumber() == gain);
}

}  // namespace

TEST_CASE("transport.set_cycle and transport.set_click reach the port and return the transport state",
          "[protocol][transport][cycle][click]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const Value cycled = f.ok(c, "transport.set_cycle", enabled(true));
    checkTransportResult(cycled, true, false, -12'000);
    CHECK(at(cycled, "position").asString() == "1024");
    CHECK(port.cycleCalls == std::vector<bool>{true});

    const Value clicked = f.ok(c, "transport.set_click", clickParams(true, -6'000));
    checkTransportResult(clicked, true, true, -6'000);
    // gainMilliDb omitted keeps the gain: the port gets nothing for it.
    const Value off = f.ok(c, "transport.set_click", enabled(false));
    checkTransportResult(off, true, false, -6'000);
    REQUIRE(port.clickCalls.size() == 2);
    CHECK(port.clickCalls[0] == std::pair<bool, std::optional<std::int32_t>>{true, -6'000});
    CHECK(port.clickCalls[1] == std::pair<bool, std::optional<std::int32_t>>{false, std::nullopt});
    // The range ends are accepted.
    checkTransportResult(f.ok(c, "transport.set_click", clickParams(true, -60'000)), true, true, -60'000);
    checkTransportResult(f.ok(c, "transport.set_click", clickParams(true, 0)), true, true, 0);

    // play, stop and locate carry the same fields.
    checkTransportResult(f.ok(c, "transport.play"), true, true, 0);
    checkTransportResult(f.ok(c, "transport.locate", frames("0")), true, true, 0);
    checkTransportResult(f.ok(c, "transport.stop"), true, true, 0);

    const Value status = f.ok(c, "engine.status");
    CHECK(at(status, "cycle").asBool());
    CHECK(at(at(status, "click"), "enabled").asBool());
    CHECK(at(at(status, "click"), "gainMilliDb").asNumber() == 0);
}

TEST_CASE("transport.changed goes to every subscribed connection on a real change only",
          "[protocol][transport][cycle][click]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed(true);
    const ConnectionId watcher = f.authed(true);

    f.ok(c, "transport.set_cycle", enabled(true));
    auto events = transportEvents(f, watcher);
    REQUIRE(events.size() == 1);
    CHECK(at(events[0], "cycle").asBool());
    CHECK_FALSE(at(at(events[0], "click"), "enabled").asBool());
    CHECK(at(at(events[0], "click"), "gainMilliDb").asNumber() == -12'000);
    CHECK(transportEvents(f, c).size() == 1);  // whoever asked

    f.ok(c, "transport.set_cycle", enabled(true));  // the same value
    CHECK(transportEvents(f, watcher).size() == 1);

    f.ok(c, "transport.set_click", enabled(true));
    events = transportEvents(f, watcher);
    REQUIRE(events.size() == 2);
    CHECK(at(at(events[1], "click"), "enabled").asBool());

    f.ok(c, "transport.set_click", clickParams(true, -12'000));  // the same again
    CHECK(transportEvents(f, watcher).size() == 2);
    f.ok(c, "transport.set_click", clickParams(true, -3'000));  // the gain alone
    events = transportEvents(f, watcher);
    REQUIRE(events.size() == 3);
    CHECK(at(at(events[2], "click"), "gainMilliDb").asNumber() == -3'000);

    f.ok(c, "transport.play");  // play changes neither flag
    f.ok(c, "transport.set_cycle", enabled(false));
    events = transportEvents(f, watcher);
    REQUIRE(events.size() == 4);
    CHECK_FALSE(at(events[3], "cycle").asBool());
    // No revision: no session.changed with them.
    for (const Value& event : f.events(watcher)) {
        CHECK(at(event, "type").asString() != "session.changed");
    }
}

TEST_CASE("cycle and click create no revision", "[protocol][transport][cycle][click]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::string head = f.head().envelope.id;
    const std::size_t revisions = f.session.history().revisions().size();
    f.ok(c, "transport.set_cycle", enabled(true));
    f.ok(c, "transport.set_click", clickParams(true, -1'000));
    f.ok(c, "transport.set_cycle", enabled(false));
    f.ok(c, "transport.set_click", enabled(false));
    CHECK(f.head().envelope.id == head);
    CHECK(f.session.history().revisions().size() == revisions);
    CHECK(at(f.ok(c, "session.inspect"), "revision").asString() == head);
}

TEST_CASE("transport.set_cycle and set_click refuse bad params before the port", "[protocol][transport][cycle][click]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::vector<Value> badCycle = {Value(Object{}), Value(Object{{"enabled", Value(1)}}),
                                         Value(Object{{"enabled", Value("true")}}),
                                         Value(Object{{"enabled", Value(nullptr)}})};
    for (const Value& params : badCycle) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "transport.set_cycle", params)) == "invalid_params");
        CHECK(errorCode(f.call(c, "transport.set_click", params)) == "invalid_params");
    }
    const std::vector<Value> badGain = {clickParams(true, 1), clickParams(true, -60'001), clickParams(true, -0.5),
                                        clickParams(true, 1e12),
                                        Value(Object{{"enabled", Value(true)}, {"gainMilliDb", Value("-6000")}}),
                                        Value(Object{{"enabled", Value(true)}, {"gainMilliDb", Value(nullptr)}})};
    for (const Value& params : badGain) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "transport.set_click", params)) == "invalid_params");
    }
    CHECK(port.calls == 0);
}

TEST_CASE("cycle and click: without a port not_supported, a port's no_device passes through",
          "[protocol][transport][cycle][click]") {
    {
        Fixture f;
        const ConnectionId c = f.authed();
        CHECK(errorCode(f.call(c, "transport.set_cycle", enabled(true))) == "not_supported");
        CHECK(errorCode(f.call(c, "transport.set_click", enabled(true))) == "not_supported");
    }
    FakePort port;
    port.refusal = "no_device";
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const ConnectionId watcher = f.authed(true);
    const Value refused = f.call(c, "transport.set_cycle", enabled(true));
    CHECK(errorCode(refused) == "no_device");
    CHECK(at(at(refused, "error"), "message").asString() == "the port refused");
    CHECK(errorCode(f.call(c, "transport.set_click", enabled(true))) == "no_device");
    CHECK(transportEvents(f, watcher).empty());
}

TEST_CASE("cycle and click: a duplicate requestId is cached and a stale expectedRevision runs nothing",
          "[protocol][transport][cycle][click]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    for (const auto& [method, params] : std::vector<std::pair<std::string, Value>>{
             {"transport.set_cycle", enabled(true)}, {"transport.set_click", clickParams(true, -2'000)}}) {
        INFO(method);
        const int before = port.calls;
        const std::string request = f.request("dup_" + method, method, params);
        f.transport.deliver(c, request);
        f.server.pump();
        f.transport.deliver(c, request);
        f.server.pump();
        CHECK(port.calls == before + 1);
        const auto sent = f.transport.sent(c);
        REQUIRE(sent.size() >= 2);
        CHECK(sent[sent.size() - 1] == sent[sent.size() - 2]);

        f.transport.deliver(c, jcs::canonicalize(Value(Object{{"requestId", Value("stale_" + method)},
                                                              {"sessionId", Value(f.server.sessionId())},
                                                              {"method", Value(method)},
                                                              {"params", params},
                                                              {"expectedRevision", Value("rev_not_the_head")}})));
        f.server.pump();
        CHECK(errorCode(json::parse(f.transport.sent(c).back())) == "revision_mismatch");
        CHECK(port.calls == before + 1);
    }
}

TEST_CASE("engine.capabilities lists set_cycle and set_click with features cycle and click",
          "[protocol][transport][cycle][click]") {
    for (const bool withTransport : {false, true}) {
        INFO("with a port: " << withTransport);
        FakePort port;
        Fixture f(withTransport ? withPort(port) : manualOptions());
        const Value capabilities = f.ok(f.authed(), "engine.capabilities");
        const auto& methods = at(capabilities, "methods").asArray();
        for (const char* name : {"transport.set_cycle", "transport.set_click"}) {
            INFO(name);
            CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == name; }));
        }
        const Value& features = at(capabilities, "features");
        CHECK(at(features, "locators").asBool());
        CHECK(at(features, "cycle").asBool() == withTransport);
        CHECK(at(features, "click").asBool() == withTransport);
    }
}

// ---- DSP load and loudness (m5b-engine-load-loudness, Protocol v0 item 31) ------

TEST_CASE("engine.status carries load {average, peak} as numbers from the port", "[protocol][transport][load]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    SECTION("with a device") {
        port.reported.device = protocol::DeviceInfo{"fake", 48'000, 256, 256, 128};
        port.reported.load = protocol::DspLoad{0.25, 1.5};  // a callback over its period reads above 1
        const Value status = f.ok(c, "engine.status");
        const Value& load = at(status, "load");
        CHECK(keysOf(load) == std::set<std::string>{"average", "peak"});
        CHECK(at(load, "average").kind() == Value::Kind::number);
        CHECK(at(load, "average").asNumber() == 0.25);
        CHECK(at(load, "peak").asNumber() == 1.5);
    }
    SECTION("without a device") {
        port.reported.deviceError = protocol::DeviceProblem{"no_device", "no output device"};
        const Value status = f.ok(c, "engine.status");
        CHECK(at(at(status, "load"), "average").asNumber() == 0.0);
        CHECK(at(at(status, "load"), "peak").asNumber() == 0.0);
    }
}

TEST_CASE("meter.reset_loudness calls the port once and answers {}", "[protocol][transport][loudness]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed(true);
    const ConnectionId watcher = f.authed(true);
    const std::string head = f.head().envelope.id;
    const std::size_t revisions = f.session.history().revisions().size();
    f.server.pump();
    const std::size_t eventsBefore = f.events(watcher).size();

    const Value result = f.ok(c, "meter.reset_loudness");
    CHECK(result.kind() == Value::Kind::object);
    CHECK(result.asObject().empty());
    CHECK(port.loudnessResets == 1);

    // Engine state: no revision and no event.
    CHECK(f.head().envelope.id == head);
    CHECK(f.session.history().revisions().size() == revisions);
    f.server.pump();
    CHECK(f.events(watcher).size() == eventsBefore);

    // Without a device it still runs: the port is asked, never no_device.
    port.refusal = "no_device";
    CHECK(f.ok(c, "meter.reset_loudness").asObject().empty());
    CHECK(port.loudnessResets == 2);
}

TEST_CASE("meter.reset_loudness: a duplicate requestId is cached and a stale expectedRevision runs nothing",
          "[protocol][transport][loudness]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::string request = f.request("dup_reset", "meter.reset_loudness", Value(Object{}));
    f.transport.deliver(c, request);
    f.server.pump();
    f.transport.deliver(c, request);
    f.server.pump();
    CHECK(port.loudnessResets == 1);
    const auto sent = f.transport.sent(c);
    REQUIRE(sent.size() >= 2);
    CHECK(sent[sent.size() - 1] == sent[sent.size() - 2]);

    f.transport.deliver(c, jcs::canonicalize(Value(Object{{"requestId", Value("stale_reset")},
                                                          {"sessionId", Value(f.server.sessionId())},
                                                          {"method", Value("meter.reset_loudness")},
                                                          {"params", Value(Object{})},
                                                          {"expectedRevision", Value("rev_not_the_head")}})));
    f.server.pump();
    CHECK(errorCode(json::parse(f.transport.sent(c).back())) == "revision_mismatch");
    CHECK(port.loudnessResets == 1);
}

TEST_CASE("meter.reset_loudness is not_supported without a transport port, and on a port that has no meter",
          "[protocol][transport][loudness]") {
    Fixture f;
    CHECK(errorCode(f.call(f.authed(), "meter.reset_loudness")) == "not_supported");

    // A port that does not override resetLoudness answers not_supported.
    class Bare final : public TransportPort {
    public:
        TransportState play() override { return {}; }
        TransportState stop() override { return {}; }
        TransportState locate(std::int64_t) override { return {}; }
        TransportState setCycle(bool) override { return {}; }
        TransportState setClick(bool, std::optional<std::int32_t>) override { return {}; }
        EngineStatus status() const override { return {}; }
        std::vector<protocol::DeviceDescription> devices() const override { return {}; }
        protocol::DeviceInfo selectDevice(const std::string&) override { return {}; }
    } bare;
    Fixture g(withPort(bare));
    CHECK(errorCode(g.call(g.authed(), "meter.reset_loudness")) == "not_supported");
}

TEST_CASE("engine.capabilities lists meter.reset_loudness with features load and loudness",
          "[protocol][transport][loudness][load]") {
    for (const bool withTransport : {false, true}) {
        INFO("with a port: " << withTransport);
        FakePort port;
        Fixture f(withTransport ? withPort(port) : manualOptions());
        const Value capabilities = f.ok(f.authed(), "engine.capabilities");
        const auto& methods = at(capabilities, "methods").asArray();
        CHECK(std::any_of(methods.begin(), methods.end(),
                          [](const Value& m) { return m.asString() == "meter.reset_loudness"; }));
        const Value& features = at(capabilities, "features");
        CHECK(at(features, "load").asBool() == withTransport);
        CHECK(at(features, "loudness").asBool() == withTransport);
    }
}

// ---- m5b-engine-punch-count-in (Protocol v0 item 34) ------------------------------

namespace {

Value punchParams(bool punchIn, bool punchOut) {
    return Value(Object{{"in", Value(punchIn)}, {"out", Value(punchOut)}});
}

Value barsParams(bool on, double bars) {
    return Value(Object{{"enabled", Value(on)}, {"bars", Value(bars)}});
}

void checkThreeStates(const Value& holder, bool punchIn, bool punchOut, bool prerollOn, double prerollBars,
                      bool countInOn, double countInBars) {
    CHECK(keysOf(at(holder, "punch")) == std::set<std::string>{"in", "out"});
    CHECK(at(at(holder, "punch"), "in").asBool() == punchIn);
    CHECK(at(at(holder, "punch"), "out").asBool() == punchOut);
    CHECK(keysOf(at(holder, "preroll")) == std::set<std::string>{"enabled", "bars"});
    CHECK(at(at(holder, "preroll"), "enabled").asBool() == prerollOn);
    CHECK(at(at(holder, "preroll"), "bars").asNumber() == prerollBars);
    CHECK(keysOf(at(holder, "countIn")) == std::set<std::string>{"enabled", "bars"});
    CHECK(at(at(holder, "countIn"), "enabled").asBool() == countInOn);
    CHECK(at(at(holder, "countIn"), "bars").asNumber() == countInBars);
}

// A record port that only says the engine records (features.recording).
class StubRecordPort final : public protocol::RecordPort {
public:
    protocol::RecordState arm(const std::string&, bool) override { return {}; }
    TransportState record(bool) override { return {}; }
    protocol::RecordState recordState() const override { return {}; }
    std::vector<protocol::PendingTake> pendingTakes() const override { return {}; }
    void discardPending(const std::string&) override {}
    const command::Revision* checkRecover(const std::string&, const std::optional<std::string>&) override {
        return nullptr;
    }
    const command::Revision& commitRecovered(const session::PreparedTake&, const std::optional<std::string>&,
                                             std::string, std::string) override {
        throw std::logic_error("no take is recovered here");
    }
};

}  // namespace

TEST_CASE("transport.set_punch, set_preroll and set_count_in reach the port and return the three states",
          "[protocol][transport][punch]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const Value punched = f.ok(c, "transport.set_punch", punchParams(true, false));
    checkTransportResult(punched, false, false, -12'000);
    checkThreeStates(punched, true, false, false, 1, false, 2);
    CHECK(port.punchCalls == std::vector<std::pair<bool, bool>>{{true, false}});

    const Value prerolled = f.ok(c, "transport.set_preroll", barsParams(true, 3));
    checkThreeStates(prerolled, true, false, true, 3, false, 2);
    // bars omitted keeps the value: the port gets nothing for it.
    checkThreeStates(f.ok(c, "transport.set_preroll", enabled(false)), true, false, false, 3, false, 2);
    const Value counted = f.ok(c, "transport.set_count_in", barsParams(true, 8));
    checkThreeStates(counted, true, false, false, 3, true, 8);
    checkThreeStates(f.ok(c, "transport.set_count_in", barsParams(true, 1)), true, false, false, 3, true, 1);
    REQUIRE(port.prerollCalls.size() == 2);
    CHECK(port.prerollCalls[0] == std::pair<bool, std::optional<std::int32_t>>{true, 3});
    CHECK(port.prerollCalls[1] == std::pair<bool, std::optional<std::int32_t>>{false, std::nullopt});
    REQUIRE(port.countInCalls.size() == 2);
    CHECK(port.countInCalls[0] == std::pair<bool, std::optional<std::int32_t>>{true, 8});

    // Every transport result and engine.status carry them.
    for (const auto& [method, params] : std::vector<std::pair<std::string, Value>>{
             {"transport.play", Value(Object{})}, {"transport.locate", frames("0")},
             {"transport.stop", Value(Object{})}, {"transport.set_cycle", enabled(true)},
             {"transport.set_click", enabled(false)}}) {
        INFO(method);
        checkThreeStates(f.ok(c, method, params), true, false, false, 3, true, 1);
    }
    checkThreeStates(f.ok(c, "engine.status"), true, false, false, 3, true, 1);
}

TEST_CASE("punch, pre-roll and count-in refuse bad params before the port", "[protocol][transport][punch]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::vector<Value> badPunch = {
        Value(Object{}), Value(Object{{"in", Value(true)}}), Value(Object{{"out", Value(true)}}),
        Value(Object{{"in", Value(1)}, {"out", Value(true)}}), Value(Object{{"in", Value(true)}, {"out", Value("no")}}),
        Value(Object{{"in", Value(nullptr)}, {"out", Value(false)}})};
    for (const Value& params : badPunch) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "transport.set_punch", params)) == "invalid_params");
    }
    const std::vector<Value> badBars = {
        Value(Object{}), Value(Object{{"enabled", Value(1)}}), Value(Object{{"bars", Value(2)}}),
        barsParams(true, 0), barsParams(true, 9), barsParams(true, -1), barsParams(true, 1.5), barsParams(true, 1e12),
        Value(Object{{"enabled", Value(true)}, {"bars", Value("2")}}),
        Value(Object{{"enabled", Value(true)}, {"bars", Value(nullptr)}})};
    for (const Value& params : badBars) {
        INFO(canonical(params));
        CHECK(errorCode(f.call(c, "transport.set_preroll", params)) == "invalid_params");
        CHECK(errorCode(f.call(c, "transport.set_count_in", params)) == "invalid_params");
    }
    CHECK(port.calls == 0);
}

TEST_CASE("punch, pre-roll and count-in: without a port not_supported, a port's no_device passes through",
          "[protocol][transport][punch]") {
    {
        Fixture f;
        const ConnectionId c = f.authed();
        CHECK(errorCode(f.call(c, "transport.set_punch", punchParams(true, true))) == "not_supported");
        CHECK(errorCode(f.call(c, "transport.set_preroll", enabled(true))) == "not_supported");
        CHECK(errorCode(f.call(c, "transport.set_count_in", enabled(true))) == "not_supported");
    }
    {
        // A port that does not implement them.
        RatePort plain(48'000);
        ServerOptions options = manualOptions();
        options.transportPort = &plain;
        Fixture f(options);
        const ConnectionId c = f.authed();
        CHECK(errorCode(f.call(c, "transport.set_punch", punchParams(true, true))) == "not_supported");
        CHECK(errorCode(f.call(c, "transport.set_preroll", enabled(true))) == "not_supported");
        CHECK(errorCode(f.call(c, "transport.set_count_in", enabled(true))) == "not_supported");
    }
    FakePort port;
    port.refusal = "no_device";
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const ConnectionId watcher = f.authed(true);
    CHECK(errorCode(f.call(c, "transport.set_punch", punchParams(true, true))) == "no_device");
    CHECK(errorCode(f.call(c, "transport.set_preroll", enabled(true))) == "no_device");
    CHECK(errorCode(f.call(c, "transport.set_count_in", enabled(true))) == "no_device");
    CHECK(transportEvents(f, watcher).empty());
}

TEST_CASE("transport.changed carries the three states and is published once per actual change",
          "[protocol][transport][punch]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed(true);
    const ConnectionId watcher = f.authed(true);

    f.ok(c, "transport.set_punch", punchParams(true, true));
    auto events = transportEvents(f, watcher);
    REQUIRE(events.size() == 1);
    for (const char* key : {"cycle", "click", "punch", "preroll", "countIn"}) {
        INFO(key);
        CHECK(keysOf(events[0]).count(key) == 1);  // all five, beside the event envelope
    }
    checkThreeStates(events[0], true, true, false, 1, false, 2);
    f.ok(c, "transport.set_punch", punchParams(true, true));  // the same value
    CHECK(transportEvents(f, watcher).size() == 1);

    f.ok(c, "transport.set_preroll", barsParams(true, 2));
    f.ok(c, "transport.set_preroll", barsParams(true, 2));  // the same again
    f.ok(c, "transport.set_count_in", barsParams(false, 4));  // the bars alone change
    f.ok(c, "transport.set_count_in", enabled(false));        // nothing changes
    events = transportEvents(f, watcher);
    REQUIRE(events.size() == 3);
    checkThreeStates(events[1], true, true, true, 2, false, 2);
    checkThreeStates(events[2], true, true, true, 2, false, 4);
    CHECK(at(events[2], "cycle").asBool() == false);
    // No revision: no session.changed with them.
    for (const Value& event : f.events(watcher)) {
        CHECK(at(event, "type").asString() != "session.changed");
    }
}

TEST_CASE("punch, pre-roll and count-in: a duplicate requestId is cached and a stale expectedRevision runs nothing",
          "[protocol][transport][punch]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const std::string head = f.head().envelope.id;

    for (const auto& [method, params] : std::vector<std::pair<std::string, Value>>{
             {"transport.set_punch", punchParams(true, false)},
             {"transport.set_preroll", barsParams(true, 2)},
             {"transport.set_count_in", barsParams(true, 3)}}) {
        INFO(method);
        const int before = port.calls;
        const std::string request = f.request("dup_" + method, method, params);
        f.transport.deliver(c, request);
        f.server.pump();
        f.transport.deliver(c, request);
        f.server.pump();
        CHECK(port.calls == before + 1);
        const auto sent = f.transport.sent(c);
        REQUIRE(sent.size() >= 2);
        CHECK(sent[sent.size() - 1] == sent[sent.size() - 2]);

        f.transport.deliver(c, jcs::canonicalize(Value(Object{{"requestId", Value("stale_" + method)},
                                                              {"sessionId", Value(f.server.sessionId())},
                                                              {"method", Value(method)},
                                                              {"params", params},
                                                              {"expectedRevision", Value("rev_not_the_head")}})));
        f.server.pump();
        CHECK(errorCode(json::parse(f.transport.sent(c).back())) == "revision_mismatch");
        CHECK(port.calls == before + 1);
    }
    CHECK(f.head().envelope.id == head);  // engine state, never a revision
}

TEST_CASE("engine.capabilities lists set_punch, set_preroll and set_count_in with features punch, preroll and countIn",
          "[protocol][transport][punch]") {
    for (const bool recording : {false, true}) {
        INFO("with a record port: " << recording);
        FakePort port;
        StubRecordPort record;
        ServerOptions options = withPort(port);
        if (recording) {
            options.recordPort = &record;
        }
        Fixture f(options);
        const Value capabilities = f.ok(f.authed(), "engine.capabilities");
        const auto& methods = at(capabilities, "methods").asArray();
        for (const char* name : {"transport.set_punch", "transport.set_preroll", "transport.set_count_in"}) {
            INFO(name);
            CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == name; }));
        }
        const Value& features = at(capabilities, "features");
        CHECK(at(features, "recording").asBool() == recording);
        CHECK(at(features, "punch").asBool() == recording);
        CHECK(at(features, "preroll").asBool() == recording);
        CHECK(at(features, "countIn").asBool() == recording);
    }
}

// ---- m5c-engine-device-config (Protocol v0 item 44) -------------------------------

TEST_CASE("engine.select_device passes a rate and a buffer size to the port and returns what opened",
          "[protocol][transport][devices][device_config]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();

    const Value device = f.ok(c, "engine.select_device",
                              Value(Object{{"id", Value("fake")}, {"sampleRate", Value(96'000)}, {"bufferFrames", Value(512)}}));
    CHECK(keysOf(device) ==
          std::set<std::string>{"id", "sampleRate", "bufferFrames", "inputLatencyFrames", "outputLatencyFrames", "input",
                                "outputChannels", "mainOutput"});
    CHECK(at(device, "sampleRate").asNumber() == 96'000);
    CHECK(at(device, "bufferFrames").asNumber() == 512);
    REQUIRE(port.configured.size() == 1);
    CHECK(port.configured[0].id == "fake");
    CHECK_FALSE(port.configured[0].inputId.has_value());
    CHECK(port.configured[0].sampleRate == std::optional<std::int64_t>(96'000));
    CHECK(port.configured[0].bufferFrames == std::optional<int>(512));

    // Either one alone, with an input.
    f.ok(c, "engine.select_device",
         Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}, {"bufferFrames", Value(128)}}));
    REQUIRE(port.configured.size() == 2);
    CHECK(port.configured[1].inputId == std::optional<std::string>("fake"));
    CHECK_FALSE(port.configured[1].sampleRate.has_value());
    CHECK(port.configured[1].bufferFrames == std::optional<int>(128));
    f.ok(c, "engine.select_device", Value(Object{{"id", Value("fake")}, {"sampleRate", Value(44'100)}}));
    REQUIRE(port.configured.size() == 3);
    CHECK_FALSE(port.configured[2].bufferFrames.has_value());

    // Neither: the selection of item 22, as before.
    f.ok(c, "engine.select_device", Value(Object{{"id", Value("fake")}}));
    CHECK(port.configured.size() == 3);
    CHECK(port.selected == std::vector<std::string>{"fake"});
}

TEST_CASE("engine.select_device refuses a rate or a size that is no positive integer before the port",
          "[protocol][transport][devices][device_config]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    for (const char* key : {"sampleRate", "bufferFrames"}) {
        for (const Value& bad : {Value(44'100.5), Value(0), Value(-256), Value("512"), Value(nullptr), Value(true),
                                 Value(Array{})}) {
            INFO(key << " " << canonical(bad));
            CHECK(errorCode(f.call(c, "engine.select_device", Value(Object{{"id", Value("fake")}, {key, bad}}))) ==
                  "invalid_params");
        }
    }
    CHECK(port.calls == 0);
    CHECK(port.configured.empty());
    CHECK(port.selected.empty());
}

TEST_CASE("a refused configuration is engine.select_device's error code", "[protocol][transport][devices][device_config]") {
    FakePort port;
    port.refusal = "device_open_failed";
    Fixture f(withPort(port));
    const Value refused = f.call(f.authed(), "engine.select_device",
                                 Value(Object{{"id", Value("fake")}, {"bufferFrames", Value(100)}}));
    CHECK(errorCode(refused) == "device_open_failed");
    CHECK(port.configured.size() == 1);
}

TEST_CASE("engine.devices says whether each entry's type selects input and output separately",
          "[protocol][transport][devices][device_config]") {
    FakePort port;
    protocol::DeviceDescription asio{"ASIO/Box", "ASIO", "Box", false, true};
    protocol::DeviceDescription wasapi{"Windows Audio/Speakers", "Windows Audio", "Speakers", true, false};
    wasapi.separateInputOutput = true;
    port.listed = {asio, wasapi};
    Fixture f(withPort(port));
    const Value result = f.ok(f.authed(), "engine.devices");
    const auto& devices = at(result, "devices").asArray();
    REQUIRE(devices.size() == 2);
    CHECK(at(devices[0], "separateInputOutput").kind() == Value::Kind::boolean);
    CHECK_FALSE(at(devices[0], "separateInputOutput").asBool());
    CHECK(at(devices[1], "separateInputOutput").asBool());
}

TEST_CASE("engine.open_control_panel answers opened, or the port's refusal", "[protocol][transport][devices][device_config]") {
    SECTION("without a port") {
        Fixture f;
        CHECK(errorCode(f.call(f.authed(), "engine.open_control_panel")) == "not_supported");
    }
    SECTION("a port that shows no panel") {
        FakePort port;
        Fixture f(withPort(port));
        CHECK(errorCode(f.call(f.authed(), "engine.open_control_panel")) == "not_supported");
        CHECK(port.panels == 1);
    }
    SECTION("the port's own codes") {
        for (const std::string& code : {std::string("not_supported"), std::string("no_device")}) {
            INFO(code);
            FakePort port;
            port.panelsShown = true;
            port.refusal = code;
            Fixture f(withPort(port));
            CHECK(errorCode(f.call(f.authed(), "engine.open_control_panel")) == code);
        }
    }
    SECTION("opened") {
        FakePort port;
        port.panelsShown = true;
        Fixture f(withPort(port));
        CHECK(canonical(f.ok(f.authed(), "engine.open_control_panel")) == R"({"opened":true})");
        CHECK(port.panels == 1);
    }
}

TEST_CASE("engine.capabilities lists engine.open_control_panel with features deviceConfig and deviceControlPanel",
          "[protocol][transport][devices][device_config]") {
    const auto capabilities = [](Fixture& f) { return f.ok(f.authed(), "engine.capabilities"); };
    {
        Fixture f;
        const Value none = capabilities(f);
        const auto& methods = at(none, "methods").asArray();
        CHECK(std::any_of(methods.begin(), methods.end(),
                          [](const Value& m) { return m.asString() == "engine.open_control_panel"; }));
        CHECK_FALSE(at(at(none, "features"), "deviceConfig").asBool());
        CHECK_FALSE(at(at(none, "features"), "deviceControlPanel").asBool());
    }
    FakePort port;
    Fixture f(withPort(port));
    CHECK(at(at(capabilities(f), "features"), "deviceConfig").asBool());
    CHECK_FALSE(at(at(capabilities(f), "features"), "deviceControlPanel").asBool());
    port.panelsShown = true;
    CHECK(at(at(capabilities(f), "features"), "deviceControlPanel").asBool());
}

TEST_CASE("a configured selection and engine.open_control_panel: a duplicate requestId is cached and a stale "
          "expectedRevision runs nothing",
          "[protocol][transport][devices][device_config]") {
    FakePort port;
    port.panelsShown = true;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const Value configured(Object{{"id", Value("fake")}, {"bufferFrames", Value(512)}});

    for (const auto& [name, method, params] : std::vector<std::tuple<std::string, std::string, Value>>{
             {"req_cfg", "engine.select_device", configured}, {"req_panel", "engine.open_control_panel", Value(Object{})}}) {
        INFO(method);
        const int calls = port.calls;
        const std::string request = f.request(name, method, params);
        f.transport.deliver(c, request);
        f.server.pump();
        f.transport.deliver(c, request);
        f.server.pump();
        CHECK(port.calls == calls + 1);
        const auto sent = f.transport.sent(c);
        REQUIRE(sent.size() >= 2);
        CHECK(sent[sent.size() - 1] == sent[sent.size() - 2]);

        f.transport.deliver(c, jcs::canonicalize(Value(Object{{"requestId", Value("stale_" + name)},
                                                              {"sessionId", Value(f.server.sessionId())},
                                                              {"method", Value(method)},
                                                              {"params", params},
                                                              {"expectedRevision", Value("rev_not_the_head")}})));
        f.server.pump();
        CHECK(errorCode(json::parse(f.transport.sent(c).back())) == "revision_mismatch");
        CHECK(port.calls == calls + 1);
    }
    CHECK(port.configured.size() == 1);
    CHECK(port.panels == 1);
}

// ---- the main output pair, the test tone and the input meters (m5c-engine-io) -------

namespace {

Value firstOf(Value value) {
    return Value(Object{{"first", std::move(value)}});
}

Value meters(bool on) {
    return Value(Object{{"enabled", Value(on)}});
}

}  // namespace

TEST_CASE("engine.set_main_output and engine.test_tone take an integer first at or above 0 and nothing else",
          "[protocol][transport][io]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    for (const std::string method : {"engine.set_main_output", "engine.test_tone"}) {
        INFO(method);
        for (const Value& bad : {Value(-1), Value(1.5), Value("2"), Value(true), Value(nullptr), Value(3e10)}) {
            CHECK(errorCode(f.call(c, method, firstOf(bad))) == "invalid_params");
        }
        CHECK(errorCode(f.call(c, method)) == "invalid_params");  // no first
        CHECK(errorCode(f.call(c, method, Value(Object{{"first", Value(0)}, {"pair", Value(2)}}))) ==
              "invalid_params");
    }
    CHECK(errorCode(f.call(c, "engine.input_meters")) == "invalid_params");
    CHECK(errorCode(f.call(c, "engine.input_meters", Value(Object{{"enabled", Value(1)}}))) == "invalid_params");
    CHECK(errorCode(f.call(c, "engine.input_meters", Value(Object{{"enabled", Value(true)}, {"x", Value(1)}}))) ==
          "invalid_params");
    CHECK(port.calls == 0);  // refused before the port
}

TEST_CASE("engine.set_main_output answers the effective and the wanted pair", "[protocol][transport][io]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    CHECK(canonical(f.ok(c, "engine.set_main_output", firstOf(Value(2)))) == R"({"mainOutput":{"first":2,"wanted":2}})");
    CHECK(canonical(f.ok(c, "engine.set_main_output", firstOf(Value(4)))) == R"({"mainOutput":{"first":0,"wanted":4}})");
    CHECK(port.mainCalls == std::vector<int>{2, 4});
    port.refusal = "no_device";
    CHECK(errorCode(f.call(c, "engine.set_main_output", firstOf(Value(0)))) == "no_device");
}

TEST_CASE("engine.set_main_output and engine.test_tone refuse a first above 255, up to the top of int, before the port",
          "[protocol][transport][io]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    constexpr int top = std::numeric_limits<std::int32_t>::max();
    for (const std::string method : {"engine.set_main_output", "engine.test_tone"}) {
        INFO(method);
        for (const double first : {256.0, 65'536.0, static_cast<double>(top - 1), static_cast<double>(top),
                                   2147483648.0, 4294967296.0, 1e300}) {
            CAPTURE(first);
            CHECK(errorCode(f.call(c, method, firstOf(Value(first)))) == "invalid_params");
        }
    }
    CHECK(port.calls == 0);
    // 255 is the last first channel the port is asked about.
    CHECK(canonical(f.ok(c, "engine.set_main_output", firstOf(Value(255)))) ==
          R"({"mainOutput":{"first":0,"wanted":255}})");
    CHECK(f.ok(c, "engine.test_tone", firstOf(Value(255))).kind() == Value::Kind::object);
    CHECK(port.mainCalls == std::vector<int>{255});
    CHECK(port.toneCalls == std::vector<int>{255});
}

TEST_CASE("engine.test_tone answers its pair and its length, or the port's refusal", "[protocol][transport][io]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    CHECK(canonical(f.ok(c, "engine.test_tone", firstOf(Value(2)))) ==
          R"({"channels":2,"durationMs":1000,"first":2})");
    CHECK(port.toneCalls == std::vector<int>{2});
    CHECK(port.toneChannels == std::vector<int>{2});  // a pair unless asked otherwise
    for (const std::string code : {"no_device", "invalid_params", "invalid_state"}) {
        INFO(code);
        port.refusal = code;
        CHECK(errorCode(f.call(c, "engine.test_tone", firstOf(Value(0)))) == code);
    }
}

TEST_CASE("engine.test_tone takes channels 1 or 2 and answers it", "[protocol][transport][io]") {
    FakePort port;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const auto tone = [](Value first, Value channels) {
        return Value(Object{{"first", std::move(first)}, {"channels", std::move(channels)}});
    };
    CHECK(canonical(f.ok(c, "engine.test_tone", tone(Value(3), Value(1)))) ==
          R"({"channels":1,"durationMs":1000,"first":3})");
    CHECK(canonical(f.ok(c, "engine.test_tone", tone(Value(2), Value(2)))) ==
          R"({"channels":2,"durationMs":1000,"first":2})");
    CHECK(port.toneCalls == std::vector<int>{3, 2});
    CHECK(port.toneChannels == std::vector<int>{1, 2});
    const int served = port.calls;
    for (const Value& bad : {Value(0), Value(3), Value(-1), Value(1.5), Value("1"), Value(true), Value(nullptr),
                             Value(2147483648.0), Value(1e300)}) {
        CHECK(errorCode(f.call(c, "engine.test_tone", tone(Value(0), bad))) == "invalid_params");
    }
    CHECK(errorCode(f.call(c, "engine.test_tone", tone(Value(256), Value(1)))) == "invalid_params");
    CHECK(port.calls == served);  // refused before the port
    // The main output is a pair: it takes no channels.
    CHECK(errorCode(f.call(c, "engine.set_main_output", tone(Value(0), Value(2)))) == "invalid_params");
}

TEST_CASE("the three methods are not_supported without a port and on a port that does not serve them",
          "[protocol][transport][io]") {
    const auto check = [](Fixture& f) {
        const ConnectionId c = f.authed();
        CHECK(errorCode(f.call(c, "engine.set_main_output", firstOf(Value(0)))) == "not_supported");
        CHECK(errorCode(f.call(c, "engine.test_tone", firstOf(Value(0)))) == "not_supported");
        CHECK(errorCode(f.call(c, "engine.input_meters", meters(true))) == "not_supported");
        CHECK(errorCode(f.call(c, "engine.input_meters", meters(false))) == "not_supported");
    };
    {
        Fixture f;
        check(f);
    }
    FakePort port;
    port.io = false;
    Fixture f(withPort(port));
    check(f);
}

TEST_CASE("engine.status and engine.select_device carry the outputs opened and the main output pair",
          "[protocol][transport][io]") {
    FakePort port;
    protocol::DeviceInfo device{"fake", 48'000, 256, 0, 0};
    device.outputChannels = 4;
    device.mainOutput = protocol::MainOutput{0, 2};
    port.reported.device = device;
    Fixture f(withPort(port));
    const ConnectionId c = f.authed();
    const Value status = f.ok(c, "engine.status");
    const Value& reported = at(status, "device");
    CHECK(at(reported, "outputChannels").asNumber() == 4);
    CHECK(canonical(at(reported, "mainOutput")) == R"({"first":0,"wanted":2})");
    const Value selected = f.ok(c, "engine.select_device", Value(Object{{"id", Value("fake")}}));
    CHECK(at(selected, "outputChannels").asNumber() == 0);
    CHECK(canonical(at(selected, "mainOutput")) == R"({"first":0,"wanted":0})");
}

TEST_CASE("input meters run while any connection asks; a close counts as enabled false",
          "[protocol][transport][io]") {
    FakePort port;
    std::optional<session::Session> opened;
    ServerOptions options = withPort(port);
    options.openSession = [&](const std::filesystem::path& path) -> session::Session& {
        opened.emplace(session::Session::open(path));
        return *opened;
    };
    Fixture f(options);
    const ConnectionId a = f.authed();
    const ConnectionId b = f.authed();
    CHECK(canonical(f.ok(a, "engine.input_meters", meters(true))) == R"({"channels":2,"enabled":true})");
    CHECK(canonical(f.ok(b, "engine.input_meters", meters(true))) == R"({"channels":2,"enabled":true})");
    CHECK(canonical(f.ok(a, "engine.input_meters", meters(true))) == R"({"channels":2,"enabled":true})");
    CHECK(port.meterCalls == std::vector<bool>{true});  // on once

    SECTION("the last close turns them off once") {
        f.transport.disconnect(a);
        f.server.pump();
        CHECK(port.meterCalls == std::vector<bool>{true});  // b still asks
        f.transport.disconnect(b);
        f.server.pump();
        CHECK(port.meterCalls == std::vector<bool>{true, false});
    }
    SECTION("enabled false from the last asker turns them off once") {
        CHECK(canonical(f.ok(a, "engine.input_meters", meters(false))) == R"({"channels":2,"enabled":false})");
        CHECK(canonical(f.ok(a, "engine.input_meters", meters(false))) == R"({"channels":2,"enabled":false})");
        CHECK(port.meterCalls == std::vector<bool>{true});
        CHECK(canonical(f.ok(b, "engine.input_meters", meters(false))) == R"({"channels":0,"enabled":false})");
        CHECK(port.meterCalls == std::vector<bool>{true, false});
        f.transport.disconnect(b);
        f.server.pump();
        CHECK(port.meterCalls == std::vector<bool>{true, false});  // b no longer asked
    }
    SECTION("session.open keeps the askers") {
        const std::filesystem::path other = f.dir.bundle().parent_path() / "Other.siann";
        {
            const session::Session created = session::Session::create(
                other, model::Document::create("Other", 48'000), "tester", "2026-11-04T00:00:00Z");
        }
        const std::u8string path = other.u8string();
        f.ok(a, "session.open", Value(Object{{"path", Value(std::string(path.begin(), path.end()))}}));
        CHECK(port.meterCalls == std::vector<bool>{true});
        f.transport.disconnect(a);
        f.server.pump();
        f.transport.disconnect(b);
        f.server.pump();
        CHECK(port.meterCalls == std::vector<bool>{true, false});
    }
}

TEST_CASE("engine.capabilities lists the three methods with features mainOutput, testTone and inputMeters",
          "[protocol][transport][io]") {
    const auto capabilities = [](Fixture& f) { return f.ok(f.authed(), "engine.capabilities"); };
    {
        Fixture f;
        const Value none = capabilities(f);
        const auto& methods = at(none, "methods").asArray();
        for (const std::string method : {"engine.set_main_output", "engine.test_tone", "engine.input_meters"}) {
            INFO(method);
            CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == method; }));
        }
        for (const std::string feature : {"mainOutput", "testTone", "inputMeters"}) {
            CHECK_FALSE(at(at(none, "features"), feature.c_str()).asBool());
        }
    }
    FakePort port;
    Fixture f(withPort(port));
    for (const std::string feature : {"mainOutput", "testTone", "inputMeters"}) {
        INFO(feature);
        CHECK(at(at(capabilities(f), "features"), feature.c_str()).asBool());
    }
    port.io = false;
    CHECK_FALSE(at(at(capabilities(f), "features"), "testTone").asBool());
}
