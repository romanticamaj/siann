// The realtime channel (m3-events-sync): meters and playhead as binary
// latest-wins frames on their own connections, never behind commands. The
// meters come from a real GraphDriver and ControlDispatcher pumped by a
// ManualAudioDevice (as in siann-realtime's meters_test); the binary links the
// realtime allocation guard.

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <cstdint>
#include <cstring>
#include <fstream>
#include <limits>
#include <map>
#include <memory>
#include <optional>
#include <sstream>
#include <string>
#include <vector>

#include "support/protocol_fixture.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/protocol/realtime_channel.hpp"
#include "siann/realtime/control_dispatcher.hpp"
#include "siann/realtime/graph_driver.hpp"

using namespace siann;
using namespace siann::protocol::testing;
using protocol::ConnectionId;
using protocol::MeterFrame;
using protocol::MeterPublisher;
using realtime::ControlDispatcher;
using realtime::GraphDriver;

namespace {

constexpr int kBlock = 64;
constexpr std::int64_t kNow = 1'700'000'000'123'456;

class ConstantNode final : public graph::Node {
public:
    int outputChannels() const override { return 2; }
    void process(const graph::ProcessContext& context, std::span<const graph::AudioBufferView>,
                 const graph::AudioBufferView& output) noexcept override {
        for (int c = 0; c < 2; ++c) {
            for (int i = 0; i < context.frames; ++i) {
                output.channel(c)[i] = c == 0 ? 1.0f : 0.5f;
            }
        }
    }
};

// constant source -> fader(gain) -> track meter -> master bus -> master meter.
struct MeteredGraph {
    std::unique_ptr<graph::PreparedGraph> graph;
    graph::NodeId fader = 0;
    graph::NodeId trackMeter = 0;
    graph::NodeId masterMeter = 0;

    std::map<std::string, graph::NodeId> slots() const { return {{"track:trk_1", fader}}; }
    std::map<std::string, graph::NodeId> meterSlots() const {
        return {{"track:trk_1", trackMeter}, {"master", masterMeter}};
    }
};

MeteredGraph meteredGraph(std::int32_t gainMilliDb) {
    graph::GraphBuilder b;
    MeteredGraph g;
    const auto source = b.add(std::make_unique<ConstantNode>(), "source");
    g.fader = b.add(std::make_unique<graph::TrackFaderNode>(2, gainMilliDb, 0, false), "fader");
    g.trackMeter = b.add(std::make_unique<graph::MeterNode>(2), "track.meter");
    const auto master = b.add(std::make_unique<graph::BusNode>(2), "master");
    g.masterMeter = b.add(std::make_unique<graph::MeterNode>(2), "master.meter");
    b.connect(source, g.fader);
    b.connect(g.fader, g.trackMeter);
    b.connect(g.trackMeter, master);
    b.connect(master, g.masterMeter);
    b.setOutput(g.masterMeter);
    g.graph = std::move(b).compile(kBlock);
    return g;
}

host::AudioDeviceConfig config() {
    host::AudioDeviceConfig c;
    c.sampleRate = 48'000;
    c.bufferFrames = kBlock;
    c.outputChannels = 2;
    return c;
}

struct Rig {
    GraphDriver driver;
    ControlDispatcher dispatcher{driver};
    host::ManualAudioDevice device;
    std::uint64_t epoch = 0;
    std::map<std::string, graph::NodeId> meterSlots;

    Rig() : driver(GraphDriver::Options{kBlock, std::chrono::milliseconds(500), GraphDriver::kDefaultMeterCapacity, {}}) {
        MeteredGraph g = meteredGraph(-6'000);
        const auto slots = g.slots();
        meterSlots = g.meterSlots();
        epoch = driver.publish(std::move(g.graph));
        dispatcher.graphPublished(epoch, slots, meterSlots);
        driver.play();
        driver.start(device, config());
    }
    void pump(int count) {
        std::vector<float> out;
        device.pump(count, &out);
        driver.poll();
        dispatcher.tick();
    }
    ~Rig() { driver.stop(); }
};

// Reads the documented little-endian layout byte by byte, independently of
// protocol::decodeMeterFrame.
struct Reader {
    const std::string& bytes;
    std::size_t offset = 0;

    std::uint64_t unsignedValue(int size) {
        REQUIRE(offset + static_cast<std::size_t>(size) <= bytes.size());
        std::uint64_t value = 0;
        for (int i = 0; i < size; ++i) {
            value |= static_cast<std::uint64_t>(static_cast<unsigned char>(bytes[offset + static_cast<std::size_t>(i)]))
                     << (8 * i);
        }
        offset += static_cast<std::size_t>(size);
        return value;
    }
    std::int64_t signed64() { return static_cast<std::int64_t>(unsignedValue(8)); }
    float f32() {
        const auto bits = static_cast<std::uint32_t>(unsignedValue(4));
        float value = 0;
        std::memcpy(&value, &bits, sizeof value);
        return value;
    }
};

struct Decoded {
    std::string magic;
    unsigned version = 0;
    std::uint64_t epoch = 0;
    std::int64_t timestamp = 0;
    std::int64_t playhead = 0;
    unsigned playing = 0;
    struct Entry {
        unsigned index = 0;
        unsigned channels = 0;
        std::vector<float> peak;
        std::vector<float> rms;
    };
    std::vector<Entry> entries;
};

Decoded decodeByLayout(const std::string& bytes) {
    REQUIRE(bytes.size() >= 32);
    Decoded d;
    d.magic = bytes.substr(0, 4);
    Reader r{bytes, 4};
    d.version = static_cast<unsigned>(r.unsignedValue(1));
    d.epoch = r.unsignedValue(8);
    d.timestamp = r.signed64();
    d.playhead = r.signed64();
    d.playing = static_cast<unsigned>(r.unsignedValue(1));
    const auto count = r.unsignedValue(2);
    CHECK(r.offset == 32);
    for (std::uint64_t i = 0; i < count; ++i) {
        Decoded::Entry e;
        e.index = static_cast<unsigned>(r.unsignedValue(2));
        e.channels = static_cast<unsigned>(r.unsignedValue(1));
        for (unsigned c = 0; c < e.channels; ++c) {
            e.peak.push_back(r.f32());
        }
        for (unsigned c = 0; c < e.channels; ++c) {
            e.rms.push_back(r.f32());
        }
        d.entries.push_back(std::move(e));
    }
    CHECK(r.offset == bytes.size());
    return d;
}

bool within(float a, float b) {
    return std::abs(a - b) < 1e-6f;
}

MeterPublisher::Options publisherOptions(const Rig& rig) {
    MeterPublisher::Options options;
    options.playing = [&rig] { return rig.driver.playing(); };
    options.clockMicros = [] { return kNow; };
    return options;
}

std::string fromHex(const std::string& hex) {
    std::string out;
    for (std::size_t i = 0; i + 1 < hex.size(); i += 2) {
        out.push_back(static_cast<char>(std::stoi(hex.substr(i, 2), nullptr, 16)));
    }
    return out;
}

}  // namespace

TEST_CASE("the frame's playing flag and playhead come from the transport", "[protocol][realtime]") {
    Rig rig;
    Fixture f;
    const ConnectionId rt = f.realtimeAuthed();
    std::int64_t transportPosition = 96'000;
    bool transportPlaying = false;
    MeterPublisher::Options options = publisherOptions(rig);
    options.playing = [&transportPlaying] { return transportPlaying; };
    options.playhead = [&transportPosition] { return transportPosition; };
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), options);
    publisher.graphPublished(rig.epoch, rig.meterSlots);

    // No meter reading yet: a stopped transport still shows where it is.
    REQUIRE(publisher.tick());
    auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 1);
    Decoded d = decodeByLayout(frames[0]);
    CHECK(d.playhead == 96'000);
    CHECK(d.playing == 0);
    CHECK(d.entries.empty());

    rig.pump(2);
    REQUIRE(rig.dispatcher.meterPlayhead() == kBlock);
    transportPosition = 96'064;
    transportPlaying = true;
    REQUIRE(publisher.tick());
    frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 2);
    d = decodeByLayout(frames[1]);
    CHECK(d.playhead == 96'064);  // not the meter block's start
    CHECK(d.playing == 1);
    CHECK(d.entries.size() == 2);
}

TEST_CASE("meters and playhead are one binary frame on the realtime channel", "[protocol][realtime]") {
    Rig rig;
    Fixture f;
    const ConnectionId listener = f.authed(true);
    const ConnectionId rt = f.realtimeAuthed();
    REQUIRE(f.server.realtime().connections() == 1);
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));

    // The legend goes on the event channel after the graph publication.
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    f.server.pump();
    const auto events = f.events(listener);
    REQUIRE(events.size() == 1);
    CHECK(at(events[0], "type").asString() == "meters.legend");
    CHECK(at(events[0], "epoch").asString() == std::to_string(rig.epoch));
    std::vector<std::string> legend;
    for (const auto& entity : at(events[0], "entities").asArray()) {
        legend.push_back(entity.asString());
    }
    CHECK(legend == publisher.legend());
    CHECK(legend == std::vector<std::string>{"master", "track:trk_1"});

    CHECK_FALSE(publisher.tick());  // no meter sample yet
    CHECK(f.transport.binary(rt).empty());

    rig.pump(2);
    REQUIRE(publisher.tick());
    const auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 1);
    CHECK(f.transport.sent(rt).empty());  // never a text frame on the realtime channel

    const Decoded d = decodeByLayout(frames[0]);
    CHECK(d.magic == "SMTR");
    CHECK(d.version == 1);
    CHECK(d.epoch == rig.epoch);
    CHECK(d.timestamp == kNow);
    CHECK(d.playhead == rig.dispatcher.meterPlayhead());
    CHECK(d.playhead == kBlock);
    CHECK(d.playing == 1);
    REQUIRE(d.entries.size() == 2);
    for (const auto& entry : d.entries) {
        REQUIRE(entry.index < legend.size());
        const auto sample = rig.dispatcher.meter(legend[entry.index]);
        REQUIRE(sample.has_value());
        REQUIRE(entry.channels == static_cast<unsigned>(sample->reading.channels));
        for (std::size_t c = 0; c < entry.channels; ++c) {
            CHECK(within(entry.peak[c], sample->reading.peak[c]));
            CHECK(within(entry.rms[c], sample->reading.rms[c]));
        }
    }
    CHECK(d.entries[0].peak[0] > d.entries[0].peak[1]);  // left 1.0, right 0.5 before the fader

    // The decoder agrees with the layout.
    const auto decoded = protocol::decodeMeterFrame(frames[0]);
    REQUIRE(decoded.has_value());
    CHECK(decoded->epoch == rig.epoch);
    CHECK(decoded->playheadSamples == d.playhead);
    CHECK(decoded->entries.size() == 2);

    // No binary frame on the event channel.
    CHECK(f.transport.binary(listener).empty());
}

TEST_CASE("meter frames match the shared fixture byte for byte", "[protocol][realtime]") {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/protocol/meter-frames.json", std::ios::binary);
    REQUIRE(in.good());
    std::stringstream text;
    text << in.rdbuf();
    const Value fixture = json::parse(text.str());
    const auto& frames = at(fixture, "meterFrames").asArray();
    REQUIRE(frames.size() >= 3);
    for (const auto& item : frames) {
        INFO(at(item, "name").asString());
        const Value& spec = at(item, "frame");
        MeterFrame frame;
        frame.epoch = std::stoull(at(spec, "epoch").asString());
        frame.engineTimestampMicros = std::stoll(at(spec, "engineTimestampMicros").asString());
        frame.playheadSamples = std::stoll(at(spec, "playheadSamples").asString());
        frame.playing = at(spec, "playing").asBool();
        for (const auto& e : at(spec, "entries").asArray()) {
            protocol::MeterFrameEntry entry;
            entry.entityIndex = static_cast<std::uint16_t>(at(e, "entityIndex").asNumber());
            entry.channels = static_cast<std::uint8_t>(at(e, "channels").asNumber());
            for (const auto& v : at(e, "peak").asArray()) {
                entry.peak.push_back(static_cast<float>(v.asNumber()));
            }
            for (const auto& v : at(e, "rms").asArray()) {
                entry.rms.push_back(static_cast<float>(v.asNumber()));
            }
            frame.entries.push_back(std::move(entry));
        }
        const std::string bytes = fromHex(at(item, "hex").asString());
        CHECK(protocol::encodeMeterFrame(frame) == bytes);
        const auto decoded = protocol::decodeMeterFrame(bytes);
        REQUIRE(decoded.has_value());
        CHECK(protocol::encodeMeterFrame(*decoded) == bytes);
        // Truncated or extended frames are malformed.
        CHECK_FALSE(protocol::decodeMeterFrame(bytes.substr(0, bytes.size() - 1)).has_value());
        CHECK_FALSE(protocol::decodeMeterFrame(bytes + std::string(1, '\0')).has_value());
        std::string badMagic = bytes;
        badMagic[0] = 'X';
        CHECK_FALSE(protocol::decodeMeterFrame(badMagic).has_value());
    }
}

TEST_CASE("meter frames are latest wins and dropped while the socket is congested", "[protocol][realtime]") {
    Rig rig;
    Fixture f;
    const ConnectionId rt = f.realtimeAuthed();
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));
    publisher.graphPublished(rig.epoch, rig.meterSlots);

    // Ten blocks between two publisher ticks: one frame with the newest block.
    rig.pump(10);
    REQUIRE(publisher.tick());
    auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 1);
    CHECK(decodeByLayout(frames[0]).playhead == 9 * kBlock);

    // Congested: the frame is dropped and counted, never queued.
    f.transport.setBufferedAmount(rt, std::size_t{1} << 20);
    rig.pump(2);
    publisher.tick();
    CHECK(f.transport.binary(rt).size() == 1);
    CHECK(f.server.realtime().dropped(rt) == 1);

    // Uncongested again: the next tick sends the newest values, not the dropped ones.
    f.transport.setBufferedAmount(rt, 0);
    rig.pump(3);
    REQUIRE(publisher.tick());
    frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 2);
    CHECK(decodeByLayout(frames[1]).playhead == 14 * kBlock);
    CHECK(decodeByLayout(frames[1]).playhead == rig.dispatcher.meterPlayhead());
    CHECK(f.server.realtime().sent(rt) == 2);
    CHECK(f.server.realtime().dropped(rt) == 1);
}

TEST_CASE("meters never queue behind commands", "[protocol][realtime]") {
    Rig rig;
    Fixture f;
    const ConnectionId listener = f.authed(true);
    const ConnectionId operatorConnection = f.authed(false);
    const ConnectionId rt = f.realtimeAuthed();
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    f.server.pump();
    REQUIRE(f.events(listener).size() == 1);

    // The event socket holds its writes; a backlog of commits builds up.
    f.transport.setBufferedAmount(listener, std::size_t{1} << 30);
    for (int i = 0; i < 100; ++i) {
        f.commit(operatorConnection, Array{trackAdd("trk_" + std::to_string(i))});
    }
    REQUIRE(f.server.events().queued(listener) == 100);

    rig.pump(2);
    REQUIRE(publisher.tick());
    CHECK(f.transport.binary(rt).size() == 1);
    CHECK(f.server.events().queued(listener) == 100);
    CHECK(f.events(listener).size() == 1);

    // Each kind stays on its own channel.
    CHECK(f.transport.sent(rt).empty());
    CHECK(f.transport.binary(listener).empty());
    CHECK(f.transport.binary(operatorConnection).empty());
}

TEST_CASE("realtime connections need the token and get only binary frames", "[protocol][realtime]") {
    Rig rig;
    Fixture f;
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));
    publisher.graphPublished(rig.epoch, rig.meterSlots);

    const ConnectionId silent = *f.transport.connectRealtime().connection;  // never authenticates
    const ConnectionId wrong = *f.transport.connectRealtime().connection;
    f.transport.deliver(wrong, canonical(Value(Object{{"type", Value("auth")}, {"token", Value("nope")}})));
    CHECK(f.transport.closed(wrong));
    CHECK(f.transport.closeCode(wrong) == 1008);
    CHECK(f.transport.sent(wrong).empty());

    const ConnectionId chatty = f.realtimeAuthed();
    f.transport.deliver(chatty, f.request("q1", "session.inspect", Value(Object{})));
    CHECK(f.transport.closed(chatty));
    CHECK(f.transport.sent(chatty).empty());

    const ConnectionId good = f.realtimeAuthed();
    CHECK(f.server.realtime().connections() == 1);
    rig.pump(2);
    REQUIRE(publisher.tick());
    CHECK(f.transport.binary(good).size() == 1);
    CHECK(f.transport.binary(silent).empty());
    CHECK(f.transport.sent(silent).empty());
    CHECK(f.transport.sent(good).empty());
}

namespace {

// The legend a client needs to decode meter frames, as the `meters` snapshot
// of the auth reply and of session.sync: {epoch, entities}, or null.
std::vector<std::string> legendOf(const Value& meters) {
    std::vector<std::string> out;
    for (const auto& entity : at(meters, "entities").asArray()) {
        out.push_back(entity.asString());
    }
    return out;
}

Value authReply(const Fixture& f, ConnectionId connection) {
    return json::parse(f.transport.sent(connection)[0]);
}

}  // namespace

TEST_CASE("a client that connects after the graph publication gets the legend", "[protocol][realtime]") {
    Rig rig;
    Fixture f;
    // Before any graph: no legend, also not in a sync.
    const ConnectionId early = f.authed(false);
    CHECK(at(authReply(f, early), "meters").kind() == Value::Kind::null);
    CHECK(at(f.ok(early, "session.sync"), "meters").kind() == Value::Kind::null);

    // The engine publishes its graph at open; the UI connects afterwards.
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    f.server.pump();

    for (const bool subscribed : {true, false}) {
        INFO("events: " << subscribed);
        const ConnectionId late = f.authed(subscribed);
        const Value meters = at(authReply(f, late), "meters");
        REQUIRE(meters.kind() == Value::Kind::object);
        CHECK(at(meters, "epoch").asString() == std::to_string(rig.epoch));
        CHECK(legendOf(meters) == publisher.legend());
        // The legend was published before the reply's seq, so no event repeats it.
        f.server.pump();
        CHECK(f.events(late).empty());

        // session.sync carries the same legend, so a client that lost the
        // meters.legend event in a gap recovers it with the sync.
        const Value sync = f.ok(late, "session.sync");
        CHECK(canonical(at(sync, "meters")) == canonical(meters));
    }

    // A realtime connection opened now decodes the frames with that legend.
    const ConnectionId late = f.authed(false);
    const Value meters = at(authReply(f, late), "meters");
    const ConnectionId rt = f.realtimeAuthed();
    rig.pump(2);
    REQUIRE(publisher.tick());
    const auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 1);
    const Decoded d = decodeByLayout(frames[0]);
    CHECK(std::to_string(d.epoch) == at(meters, "epoch").asString());
    const auto legend = legendOf(meters);
    REQUIRE(d.entries.size() == legend.size());
    for (const auto& entry : d.entries) {
        REQUIRE(entry.index < legend.size());
        const auto sample = rig.dispatcher.meter(legend[entry.index]);
        REQUIRE(sample.has_value());
        REQUIRE(entry.channels >= 1);
        CHECK(within(entry.peak[0], sample->reading.peak[0]));
    }

    // A newer graph is an event above the reply's seq; later replies and syncs carry it.
    const ConnectionId listener = f.authed(true);
    const std::uint64_t replySeq = std::stoull(at(authReply(f, listener), "seq").asString());
    publisher.graphPublished(rig.epoch + 1, std::map<std::string, graph::NodeId>{{"master", 0}});
    f.server.pump();
    const auto events = f.events(listener);
    REQUIRE(events.size() == 1);
    CHECK(at(events[0], "type").asString() == "meters.legend");
    CHECK(std::stoull(at(events[0], "seq").asString()) == replySeq + 1);
    const ConnectionId later = f.authed(false);
    const Value newer = at(authReply(f, later), "meters");
    CHECK(at(newer, "epoch").asString() == std::to_string(rig.epoch + 1));
    CHECK(legendOf(newer) == std::vector<std::string>{"master"});
    CHECK(canonical(at(f.ok(later, "session.sync"), "meters")) == canonical(newer));
}

// m5b-engine-record: the input meters of armed tracks follow the graph's entities
// in the legend, as "input:<trackId>", and every frame carries them, also while
// the transport is stopped.
TEST_CASE("armed tracks' input meters join the legend and the frames while stopped",
          "[protocol][realtime][input]") {
    Rig rig;
    Fixture f;
    const ConnectionId listener = f.authed(true);
    const ConnectionId rt = f.realtimeAuthed();
    MeterPublisher::Options options = publisherOptions(rig);
    options.playing = [] { return false; };
    options.playhead = [] { return std::int64_t{4'800}; };
    options.inputMeter = [](const std::string& trackId) -> std::optional<graph::MeterReading> {
        if (trackId != "trk_in") {
            return std::nullopt;
        }
        graph::MeterReading reading;
        reading.channels = 1;
        reading.peak[0] = 0.5f;
        reading.rms[0] = 0.25f;
        return reading;
    };
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), options);
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    const std::vector<std::string> graphLegend = publisher.legend();
    f.server.pump();

    publisher.setInputs({"trk_in"});
    f.server.pump();
    std::vector<std::string> expected = graphLegend;
    expected.push_back("input:trk_in");
    CHECK(publisher.legend() == expected);
    std::vector<Value> legends;
    for (Value& event : f.events(listener)) {
        if (at(event, "type").asString() == "meters.legend") {
            legends.push_back(std::move(event));
        }
    }
    REQUIRE(legends.size() == 2);
    CHECK(at(legends[1], "epoch").asString() == std::to_string(rig.epoch));  // the same epoch
    CHECK(legendOf(legends[1]) == expected);
    // The same armed set again publishes nothing.
    publisher.setInputs({"trk_in"});
    f.server.pump();
    CHECK(f.events(listener).size() == 2);

    // Stopped, before any graph meter reading: the input meter is in the frame.
    REQUIRE(publisher.tick());
    const auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 1);
    const Decoded d = decodeByLayout(frames[0]);
    CHECK(d.playing == 0);
    REQUIRE(d.entries.size() == 1);
    CHECK(d.entries[0].index == graphLegend.size());
    REQUIRE(d.entries[0].channels == 1);
    CHECK(d.entries[0].peak[0] == 0.5f);
    CHECK(d.entries[0].rms[0] == 0.25f);

    // Disarmed: the legend shrinks back.
    publisher.setInputs({});
    CHECK(publisher.legend() == graphLegend);
}

// m5b-engine-buses-sends: a bus meter is legend entry bus:<id>; the graph's keys
// come in byte order, so the buses precede the master and the tracks.
TEST_CASE("the meter legend lists every bus as bus:<id> in key order", "[protocol][realtime][buses]") {
    Rig rig;
    Fixture f;
    const ConnectionId listener = f.authed(true);
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));
    std::map<std::string, graph::NodeId> slots = rig.meterSlots;
    slots.emplace("bus:b2", rig.meterSlots.at("track:trk_1"));
    slots.emplace("bus:b1", rig.meterSlots.at("master"));
    publisher.graphPublished(rig.epoch, slots);
    f.server.pump();
    const auto events = f.events(listener);
    REQUIRE(events.size() == 1);
    std::vector<std::string> legend;
    for (const auto& entity : at(events[0], "entities").asArray()) {
        legend.push_back(entity.asString());
    }
    CHECK(legend == std::vector<std::string>{"bus:b1", "bus:b2", "master", "track:trk_1"});
    CHECK(publisher.legend() == legend);
}

// ---- the loudness frame (m5b-engine-load-loudness, Protocol v0 item 31) ---------

namespace {

float fixtureValue(const Value& value) {
    if (value.kind() == Value::Kind::string) {
        REQUIRE(value.asString() == "-Infinity");
        return -std::numeric_limits<float>::infinity();
    }
    return static_cast<float>(value.asNumber());
}

bool sameFloat(float a, float b) {
    return a == b || (std::isinf(a) && std::isinf(b) && (a < 0) == (b < 0));
}

}  // namespace

TEST_CASE("loudness frames match the shared fixture byte for byte", "[protocol][realtime][loudness]") {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/protocol/loudness-frames.json", std::ios::binary);
    REQUIRE(in.good());
    std::stringstream text;
    text << in.rdbuf();
    const Value fixture = json::parse(text.str());
    CHECK(at(fixture, "frameBytes").asNumber() == static_cast<double>(protocol::kLoudnessFrameBytes));
    const auto& frames = at(fixture, "loudnessFrames").asArray();
    REQUIRE(frames.size() >= 3);
    bool sawInfinity = false;
    for (const auto& item : frames) {
        INFO(at(item, "name").asString());
        const Value& spec = at(item, "frame");
        protocol::LoudnessFrame frame;
        frame.engineTimestampMicros = std::stoll(at(spec, "engineTimestampMicros").asString());
        frame.momentary = fixtureValue(at(spec, "momentary"));
        frame.shortTerm = fixtureValue(at(spec, "shortTerm"));
        frame.integrated = fixtureValue(at(spec, "integrated"));
        sawInfinity = sawInfinity || std::isinf(frame.integrated) || std::isinf(frame.momentary);
        const std::string bytes = fromHex(at(item, "hex").asString());
        REQUIRE(bytes.size() == protocol::kLoudnessFrameBytes);
        CHECK(protocol::encodeLoudnessFrame(frame) == bytes);
        const auto decoded = protocol::decodeLoudnessFrame(bytes);
        REQUIRE(decoded.has_value());
        CHECK(decoded->engineTimestampMicros == frame.engineTimestampMicros);
        CHECK(sameFloat(decoded->momentary, frame.momentary));
        CHECK(sameFloat(decoded->shortTerm, frame.shortTerm));
        CHECK(sameFloat(decoded->integrated, frame.integrated));
        CHECK(protocol::encodeLoudnessFrame(*decoded) == bytes);

        // Malformed: length, magic, version. Neither decoder takes the other's frame.
        CHECK_FALSE(protocol::decodeLoudnessFrame(bytes.substr(0, bytes.size() - 1)).has_value());
        CHECK_FALSE(protocol::decodeLoudnessFrame(bytes + std::string(1, '\0')).has_value());
        std::string badMagic = bytes;
        badMagic[0] = 'X';
        CHECK_FALSE(protocol::decodeLoudnessFrame(badMagic).has_value());
        std::string badVersion = bytes;
        badVersion[4] = 2;
        CHECK_FALSE(protocol::decodeLoudnessFrame(badVersion).has_value());
        CHECK_FALSE(protocol::decodeMeterFrame(bytes).has_value());
    }
    CHECK(sawInfinity);
    // A meter frame is not a loudness frame.
    CHECK_FALSE(protocol::decodeLoudnessFrame(protocol::encodeMeterFrame(MeterFrame{})).has_value());
}

TEST_CASE("the publisher sends SMTR then SLUD per tick with a subscriber", "[protocol][realtime][loudness]") {
    Rig rig;
    Fixture f;
    const ConnectionId rt = f.realtimeAuthed();
    int reads = 0;
    MeterPublisher::Options options = publisherOptions(rig);
    options.loudness = [&reads] {
        ++reads;
        return protocol::LoudnessReading{-23.5f, -24.25f, -std::numeric_limits<float>::infinity()};
    };
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), options);
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    rig.pump(2);

    // The SMTR frame is the one a publisher without loudness sends.
    MeterPublisher plain(rig.dispatcher, f.server.realtime(), f.server.events(), publisherOptions(rig));
    plain.graphPublished(rig.epoch, rig.meterSlots);
    REQUIRE(plain.tick());
    REQUIRE(f.transport.binary(rt).size() == 1);
    const std::string meterOnly = f.transport.binary(rt)[0];

    REQUIRE(publisher.tick());
    const auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 3);
    CHECK(frames[1] == meterOnly);
    CHECK(frames[1].substr(0, 4) == "SMTR");
    REQUIRE(frames[2].size() == 25);
    CHECK(frames[2].substr(0, 4) == "SLUD");
    // The documented layout, read byte by byte.
    Reader r{frames[2], 4};
    CHECK(r.unsignedValue(1) == 1);
    CHECK(r.signed64() == kNow);
    CHECK(r.f32() == -23.5f);
    CHECK(r.f32() == -24.25f);
    const float integrated = r.f32();
    CHECK((std::isinf(integrated) && integrated < 0));
    CHECK(frames[2].substr(21) == std::string("\x00\x00\x80\xff", 4));
    CHECK(reads == 1);

    REQUIRE(publisher.tick());
    CHECK(f.transport.binary(rt).size() == 5);
    CHECK(reads == 2);
}

TEST_CASE("with no subscriber the publisher never reads the loudness and sends no frame",
          "[protocol][realtime][loudness]") {
    Rig rig;
    Fixture f;
    int reads = 0;
    MeterPublisher::Options options = publisherOptions(rig);
    options.loudness = [&reads] {
        ++reads;
        return protocol::LoudnessReading{-20.0f, -20.0f, -20.0f};
    };
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), options);
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    rig.pump(2);
    for (int i = 0; i < 5; ++i) {
        publisher.tick();
    }
    CHECK(reads == 0);

    // A subscriber arrives: from the next tick on it gets both frames.
    const ConnectionId rt = f.realtimeAuthed();
    REQUIRE(publisher.tick());
    CHECK(reads == 1);
    const auto frames = f.transport.binary(rt);
    REQUIRE(frames.size() == 2);
    CHECK(frames[1].substr(0, 4) == "SLUD");
}

// m5c-engine-io (Protocol v0 item 46): the device inputs metered without arming are
// "device_input:<n>" after the armed tracks' entries, published with the same epoch.
TEST_CASE("device input meters follow the armed inputs in the legend and the frames", "[protocol][realtime][io]") {
    Rig rig;
    Fixture f;
    const ConnectionId listener = f.authed(true);
    const ConnectionId rt = f.realtimeAuthed();
    MeterPublisher::Options options = publisherOptions(rig);
    options.playing = [] { return false; };
    options.playhead = [] { return std::int64_t{0}; };
    options.inputMeter = [](const std::string&) -> std::optional<graph::MeterReading> {
        graph::MeterReading reading;
        reading.channels = 1;
        reading.peak[0] = 0.5f;
        reading.rms[0] = 0.25f;
        return reading;
    };
    std::vector<int> asked;
    options.deviceInputMeter = [&asked](int channel) -> std::optional<graph::MeterReading> {
        asked.push_back(channel);
        graph::MeterReading reading;
        reading.channels = 1;
        reading.peak[0] = 0.1f * static_cast<float>(channel + 1);
        reading.rms[0] = 0.05f * static_cast<float>(channel + 1);
        return reading;
    };
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), options);
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    const std::vector<std::string> graphLegend = publisher.legend();
    publisher.setInputs({"trk_in"});
    f.server.pump();
    const std::size_t before = f.events(listener).size();

    publisher.setDeviceInputs(3);
    f.server.pump();
    std::vector<std::string> expected = graphLegend;
    expected.push_back("input:trk_in");
    for (const char* entity : {"device_input:0", "device_input:1", "device_input:2"}) {
        expected.push_back(entity);
    }
    CHECK(publisher.legend() == expected);
    CHECK(publisher.epoch() == rig.epoch);
    const auto events = f.events(listener);
    REQUIRE(events.size() == before + 1);
    CHECK(at(events.back(), "type").asString() == "meters.legend");
    CHECK(at(events.back(), "epoch").asString() == std::to_string(rig.epoch));  // the same epoch
    CHECK(legendOf(events.back()) == expected);
    publisher.setDeviceInputs(3);  // the same count again publishes nothing
    f.server.pump();
    CHECK(f.events(listener).size() == before + 1);

    // An armed track joining keeps the device inputs after it.
    publisher.setInputs({"trk_in", "trk_two"});
    expected.insert(expected.begin() + static_cast<std::ptrdiff_t>(graphLegend.size()) + 1, "input:trk_two");
    CHECK(publisher.legend() == expected);

    REQUIRE(publisher.tick());
    const auto frames = f.transport.binary(rt);
    REQUIRE_FALSE(frames.empty());
    const Decoded d = decodeByLayout(frames.back());
    CHECK(asked == std::vector<int>{0, 1, 2});
    int devices = 0;
    for (const auto& entry : d.entries) {
        const std::string& entity = expected.at(entry.index);
        if (entity.rfind("device_input:", 0) == 0) {
            const int channel = std::stoi(entity.substr(13));
            REQUIRE(entry.channels == 1);
            CHECK(entry.peak[0] == 0.1f * static_cast<float>(channel + 1));
            CHECK(entry.rms[0] == 0.05f * static_cast<float>(channel + 1));
            ++devices;
        }
    }
    CHECK(devices == 3);

    // None: they leave the legend.
    publisher.setDeviceInputs(0);
    expected.resize(graphLegend.size() + 2);
    CHECK(publisher.legend() == expected);
}

TEST_CASE("device input meters wait for a legend and keep the graph's indexes on a new graph",
          "[protocol][realtime][io]") {
    Rig rig;
    Fixture f;
    MeterPublisher::Options options = publisherOptions(rig);
    options.deviceInputMeter = [](int) -> std::optional<graph::MeterReading> { return std::nullopt; };
    MeterPublisher publisher(rig.dispatcher, f.server.realtime(), f.server.events(), options);
    publisher.setDeviceInputs(2);  // before any graph: nothing to extend yet
    CHECK(publisher.legend().empty());
    publisher.graphPublished(rig.epoch, rig.meterSlots);
    const std::size_t graphEntries = rig.meterSlots.size();
    REQUIRE(publisher.legend().size() == graphEntries + 2);
    CHECK(publisher.legend()[graphEntries] == "device_input:0");
    CHECK(publisher.legend()[graphEntries + 1] == "device_input:1");
}
