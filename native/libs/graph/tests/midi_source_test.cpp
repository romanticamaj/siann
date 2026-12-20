#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <fstream>
#include <iterator>
#include <memory>
#include <string>
#include <vector>

#include "plugin_double.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/midi_source.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/hash/json.hpp"
#include "siann/rt/realtime_thread.hpp"

// MidiSourceNode and the events a PluginNode hands its instance (architecture spec,
// "MIDI", MIDI playback; m6b-midi-graph). Every block here runs on a thread marked
// realtime, where an allocation counts.

using namespace siann;
using namespace siann::graph;
using siann::test::DoublePlugin;

namespace {

// An event the instance got: the block it came in, its offset and its bytes.
struct Got {
    std::int64_t block = 0;
    int offset = 0;
    int status = 0;
    int data1 = 0;
    int data2 = 0;
    friend bool operator==(const Got&, const Got&) = default;
};

std::vector<Got> midiOf(const DoublePlugin& plugin, std::int64_t block) {
    std::vector<Got> out;
    for (std::size_t i = 0; i < plugin.receivedCount; ++i) {
        const host::BlockEvent& event = plugin.received[i];
        if (event.kind == host::BlockEventKind::midi) {
            out.push_back(Got{block, event.sampleOffset, host::midiStatus(event), host::midiData1(event),
                              host::midiData2(event)});
        }
    }
    return out;
}

// A source before an instrument, as an instrument track has them.
struct Rig {
    std::unique_ptr<PreparedGraph> graph;
    MidiSourceNode* source = nullptr;
    PluginNode* node = nullptr;
    NodeId slot = 0;

    void process(std::int64_t start, int frames, bool rolling = true) {
        ProcessContext context{start, frames};
        context.rolling = rolling;
        const auto before = rt::allocationViolations();
        {
            const rt::ScopedRealtimeThread realtime;
            graph->process(context);
        }
        CHECK(rt::allocationViolations() == before);
    }
};

Rig build(DoublePlugin& plugin, std::vector<FlatMidiEvent> events, int block, host::HeldNotes* held = nullptr,
          bool attach = true) {
    plugin.midiInput = true;
    GraphBuilder b;
    auto source = std::make_unique<MidiSourceNode>(2);
    auto node = std::make_unique<PluginNode>(plugin, 2, 48'000, false, nullptr, nullptr, nullptr, held);
    Rig rig;
    rig.source = source.get();
    rig.node = node.get();
    if (attach) {
        REQUIRE(node->setMidiSource(*source));
        source->setEvents(std::move(events));
    }
    const NodeId from = b.add(std::move(source), "midi");
    rig.slot = b.add(std::move(node), "instrument");
    b.connect(from, rig.slot);
    b.setOutput(rig.slot);
    rig.graph = std::move(b).compile(block);
    return rig;
}

FlatMidiEvent on(std::int64_t sample, int key, int velocity = 100) {
    return {sample, 0x90, static_cast<std::uint8_t>(key), static_cast<std::uint8_t>(velocity)};
}
FlatMidiEvent off(std::int64_t sample, int key) {
    return {sample, 0x80, static_cast<std::uint8_t>(key), 0};
}

json::Value fixture() {
    std::ifstream in(std::string(SIANN_FIXTURES_DIR) + "/midi/playback.json", std::ios::binary);
    REQUIRE(in);
    return json::parse(std::string(std::istreambuf_iterator<char>(in), {}));
}

std::uint8_t byte(const json::Value& value) {
    return static_cast<std::uint8_t>(value.asNumber());
}

}  // namespace

TEST_CASE("MidiSourceNode gives every event at its offset, as the reference does", "[graph][midi]") {
    const json::Value file = fixture();
    std::vector<FlatMidiEvent> events;
    for (const json::Value& row : file.find("events")->asArray()) {
        const json::Array& e = row.asArray();
        events.push_back({static_cast<std::int64_t>(e[0].asNumber()), byte(e[1]), byte(e[2]), byte(e[3])});
    }
    REQUIRE(events.size() > 20);
    for (const int block : {64, 256, 1024}) {
        INFO("block " << block);
        std::vector<Got> expected;
        for (const json::Value& row : file.find("blocks")->find(std::to_string(block))->asArray()) {
            const json::Array& e = row.asArray();
            expected.push_back(Got{static_cast<std::int64_t>(e[0].asNumber()), static_cast<int>(e[1].asNumber()),
                                   byte(e[2]), byte(e[3]), byte(e[4])});
        }
        DoublePlugin plugin;
        host::HeldNotes held;
        Rig rig = build(plugin, events, block, &held);
        std::vector<Got> got;
        const std::int64_t last = events.back().sample / block;
        for (std::int64_t b = 0; b <= last; ++b) {
            rig.process(b * block, block);
            const std::vector<Got> part = midiOf(plugin, b);
            got.insert(got.end(), part.begin(), part.end());
        }
        CHECK(got == expected);
        CHECK(held.count() == 0);  // every note, cut ones included, got its note-off
        CHECK(rig.graph->takeDroppedMidi() == 0);
    }
}

TEST_CASE("The source's audio is silence and it adds no latency", "[graph][midi]") {
    DoublePlugin plugin;
    Rig rig = build(plugin, {on(0, 60), off(100, 60)}, 256);
    rig.process(0, 256);
    for (int i = 0; i < 256; ++i) {
        REQUIRE(rig.graph->output().channel(0)[i] == 0.0f);
    }
    CHECK(rig.source->latency() == 0);
    CHECK(rig.graph->holdsMidi());
}

TEST_CASE("A block that does not continue the last one ends the sounding notes first", "[graph][midi]") {
    DoublePlugin plugin;
    Rig rig = build(plugin, {on(10, 60), on(20, 64), on(300, 67), off(600, 60), off(600, 64), off(600, 67)}, 256);
    rig.process(0, 256);
    CHECK(midiOf(plugin, 0) == std::vector<Got>{{0, 10, 0x90, 60, 100}, {0, 20, 0x90, 64, 100}});
    SECTION("a cycle wrap: the notes of the range start again after their ends") {
        rig.process(0, 256);
        CHECK(midiOf(plugin, 1) == std::vector<Got>{{1, 0, 0x80, 60, 0},
                                                    {1, 0, 0x80, 64, 0},
                                                    {1, 10, 0x90, 60, 100},
                                                    {1, 20, 0x90, 64, 100}});
    }
    SECTION("a locate into the notes does not sound them") {
        rig.graph->locate(1, 256);
        rig.process(256, 256);
        CHECK(midiOf(plugin, 1) ==
              std::vector<Got>{{1, 0, 0x80, 60, 0}, {1, 0, 0x80, 64, 0}, {1, 44, 0x90, 67, 100}});
    }
    SECTION("a stop: the note-offs alone, once") {
        rig.process(256, 256, false);
        CHECK(midiOf(plugin, 1) == std::vector<Got>{{1, 0, 0x80, 60, 0}, {1, 0, 0x80, 64, 0}});
        rig.process(256, 256, false);
        CHECK(midiOf(plugin, 2).empty());
        rig.process(256, 256);  // it goes on where it stood
        CHECK(midiOf(plugin, 3) == std::vector<Got>{{3, 44, 0x90, 67, 100}});
    }
}

TEST_CASE("The next graph ends what a muted or removed clip left sounding", "[graph][midi]") {
    DoublePlugin plugin;
    host::HeldNotes held;  // the instance table's
    Rig first = build(plugin, {on(10, 60), off(2'000, 60)}, 256, &held);
    first.process(0, 256);
    REQUIRE(held.count() == 1);
    SECTION("the clip is muted or removed: no events") {
        Rig second = build(plugin, {}, 256, &held);
        second.process(256, 256);
        CHECK(midiOf(plugin, 1) == std::vector<Got>{{1, 0, 0x80, 60, 0}});
        CHECK(held.count() == 0);
    }
    SECTION("the same clip: the note is not started in its middle") {
        Rig second = build(plugin, {on(10, 60), on(300, 62), off(2'000, 60), off(2'000, 62)}, 256, &held);
        second.process(256, 256);
        CHECK(midiOf(plugin, 1) == std::vector<Got>{{1, 0, 0x80, 60, 0}, {1, 44, 0x90, 62, 100}});
    }
    SECTION("a recompiled graph shares the nodes and does the same") {
        const auto second = first.graph->recompile();
        second->process(ProcessContext{256, 256});
        CHECK(midiOf(plugin, 1) == std::vector<Got>{{1, 0, 0x80, 60, 0}});
    }
    SECTION("the plugin is no longer the track's instrument: its node ends the notes") {
        Rig second = build(plugin, {}, 256, &held, false);
        second.process(256, 256);
        CHECK(midiOf(plugin, 1) == std::vector<Got>{{1, 0, 0x80, 60, 0}});
        second.process(512, 256);
        CHECK(midiOf(plugin, 2).empty());
    }
}

TEST_CASE("Parameter values go before the MIDI of the same offset", "[graph][midi][param]") {
    DoublePlugin plugin;
    plugin.sampleAccurate = true;
    Rig rig = build(plugin, {on(0, 60), on(100, 61), off(200, 60), off(200, 61)}, 256);
    rig.node->setLanes({ParameterLane{
        5, AutomationCurve(std::vector<AutomationPoint>{{0, 0}, {100, 1'000'000}}, AutomationDomain::normalized)}});
    rig.graph->setParameter(rig.slot, 3, 0.5, 0);
    rig.process(0, 256);
    std::vector<std::pair<int, host::BlockEventKind>> order;
    for (std::size_t i = 0; i < plugin.receivedCount; ++i) {
        order.emplace_back(plugin.received[i].sampleOffset, plugin.received[i].kind);
    }
    const auto value = host::BlockEventKind::parameterValue;
    const auto midi = host::BlockEventKind::midi;
    CHECK(order == std::vector<std::pair<int, host::BlockEventKind>>{
                       {0, value}, {0, value}, {0, midi}, {100, value}, {100, midi}, {200, midi}, {200, midi}});
}

TEST_CASE("A block with too many events loses the rest, counted, and no note-off", "[graph][midi]") {
    const auto limit = static_cast<std::size_t>(host::kMaxBlockOutputEvents);
    DoublePlugin plugin;
    SECTION("controllers and notes") {
        // 60 sounds from the block before. 3000 controllers stand before its end, and
        // a short note and a long one after them.
        std::vector<FlatMidiEvent> events{on(0, 60)};
        for (int i = 0; i < 3'000; ++i) {
            events.push_back({1'024 + i / 100, 0xB0, 1, static_cast<std::uint8_t>(i % 128)});
        }
        events.push_back(off(1'100, 60));
        events.push_back(on(1'200, 62));
        events.push_back(off(1'210, 62));
        events.push_back(on(1'300, 64));
        events.push_back(off(3'000, 64));
        host::HeldNotes held;
        Rig rig = build(plugin, events, 1'024, &held);
        rig.process(0, 1'024);
        CHECK(rig.graph->takeDroppedMidi() == 0);
        rig.process(1'024, 1'024);
        const std::vector<Got> got = midiOf(plugin, 1);
        CHECK(got.size() == limit);
        CHECK(got.back() == Got{1, 76, 0x80, 60, 0});
        CHECK(held.count() == 0);
        // What went: 2047 controllers and the note-off.
        CHECK(rig.graph->takeDroppedMidi() == 3'004 - limit);
        CHECK(rig.graph->takeDroppedMidi() == 0);
        rig.process(2'048, 1'024);
        CHECK(midiOf(plugin, 2) == std::vector<Got>{{2, 952, 0x80, 64, 0}});  // its note-off harms nothing
    }
    SECTION("notes: none that started hangs") {
        std::vector<FlatMidiEvent> events;
        for (int i = 0; i < 1'500; ++i) {
            const auto channel = static_cast<std::uint8_t>(i / 128);
            events.push_back({0, static_cast<std::uint8_t>(0x90 | channel), static_cast<std::uint8_t>(i % 128), 100});
        }
        for (int i = 0; i < 1'500; ++i) {
            const auto channel = static_cast<std::uint8_t>(i / 128);
            events.push_back({900, static_cast<std::uint8_t>(0x80 | channel), static_cast<std::uint8_t>(i % 128), 0});
        }
        host::HeldNotes held;
        Rig rig = build(plugin, events, 1'024, &held);
        rig.process(0, 1'024);
        const std::vector<Got> got = midiOf(plugin, 0);
        CHECK(got.size() == limit);
        CHECK(std::count_if(got.begin(), got.end(), [](const Got& e) { return (e.status & 0xF0) == 0x90; }) == 1'024);
        CHECK(held.count() == 0);
        CHECK(rig.graph->takeDroppedMidi() == 3'000 - limit);
    }
}

TEST_CASE("An instance without a MIDI input gets none and has no source", "[graph][midi]") {
    DoublePlugin plugin;
    MidiSourceNode source(2);
    PluginNode node(plugin, 2, 48'000, false);
    CHECK_FALSE(node.setMidiSource(source));
}
