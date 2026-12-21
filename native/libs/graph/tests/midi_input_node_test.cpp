// MidiInputNode and the list a PluginNode makes of a track's clips and its input
// (architecture spec, "MIDI", MIDI input; m6b-midi-input). Every block here runs on a
// thread marked realtime, where an allocation counts.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <memory>
#include <stdexcept>
#include <vector>

#include "plugin_double.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/midi_input_node.hpp"
#include "siann/graph/midi_source.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using namespace siann::graph;
using siann::test::DoublePlugin;

namespace {

struct Got {
    int offset = 0;
    int status = 0;
    int data1 = 0;
    int data2 = 0;
    friend bool operator==(const Got&, const Got&) = default;
};

// source -> input -> plugin, as a live instrument track has them.
struct Rig {
    DoublePlugin plugin;
    MidiInputKeys keys;  // the instance table's: it outlives a graph
    host::HeldNotes clipKeys;
    MonitorGate gate;
    std::unique_ptr<PreparedGraph> graph;
    MidiInputNode* input = nullptr;
    std::vector<host::BlockEvent> events;
    MidiInputBlock block;

    Rig() {
        plugin.midiInput = true;
        plugin.setParameterCount(4);
    }

    void build(MonitorInputMode mode = MonitorInputMode::input, int port = 0, int channel = 0,
               std::vector<FlatMidiEvent> clip = {}, bool withInput = true) {
        GraphBuilder b;
        auto source = std::make_unique<MidiSourceNode>(2, std::move(clip));
        auto node = std::make_unique<PluginNode>(plugin, 2, 48'000, false, nullptr, nullptr, nullptr, &clipKeys, &keys);
        REQUIRE(node->setMidiSource(*source));
        NodeId previous = b.add(std::move(source), "midi");
        if (withInput) {
            auto in = std::make_unique<MidiInputNode>(2, port, channel, mode, &gate);
            input = in.get();
            REQUIRE(node->setMidiInput(*in));
            const NodeId id = b.add(std::move(in), "input");
            b.connect(previous, id);
            previous = id;
        }
        const NodeId slot = b.add(std::move(node), "plugin");
        b.connect(previous, slot);
        b.setOutput(slot);
        graph = std::move(b).compile(1'024);
    }

    // `list` arrives on `port` in the next block.
    void send(std::vector<host::BlockEvent> list, int port = 0) {
        events = std::move(list);
        block = MidiInputBlock{};
        block.ports[static_cast<std::size_t>(port)] = {events.data(), events.size()};
    }
    std::vector<Got> process(std::int64_t start, int frames = 256, bool rolling = true) {
        ProcessContext context{start, frames};
        context.rolling = rolling;
        context.midiInput = &block;
        const auto before = rt::allocationViolations();
        {
            const rt::ScopedRealtimeThread realtime;
            graph->process(context);
        }
        CHECK(rt::allocationViolations() == before);
        block = MidiInputBlock{};
        std::vector<Got> out;
        for (std::size_t i = 0; i < plugin.receivedCount; ++i) {
            const host::BlockEvent& event = plugin.received[i];
            if (event.kind == host::BlockEventKind::midi) {
                out.push_back(Got{event.sampleOffset, host::midiStatus(event), host::midiData1(event),
                                  host::midiData2(event)});
            } else {
                out.push_back(Got{event.sampleOffset, 0, static_cast<int>(event.data0), 0});
            }
        }
        return out;
    }
};

}  // namespace

TEST_CASE("MidiInputNode passes its port's events of its channel; channel 0 passes all", "[graph][midi][input]") {
    const std::vector<host::BlockEvent> played{host::midiEvent(3, 0x90, 60, 100), host::midiEvent(5, 0x94, 61, 90),
                                               host::midiEvent(9, 0xB4, 1, 64), host::midiEvent(9, 0xE0, 0, 64)};
    Rig rig;
    SECTION("all") {
        rig.build();
        rig.send(played);
        CHECK(rig.process(0) == std::vector<Got>{{3, 0x90, 60, 100}, {5, 0x94, 61, 90}, {9, 0xB4, 1, 64}, {9, 0xE0, 0, 64}});
        CHECK(rig.keys.held.count() == 2);
    }
    SECTION("channel 5") {
        rig.build(MonitorInputMode::input, 0, 5);
        rig.send(played);
        CHECK(rig.process(0) == std::vector<Got>{{5, 0x94, 61, 90}, {9, 0xB4, 1, 64}});
    }
    SECTION("another port") {
        rig.build(MonitorInputMode::input, 1);
        rig.send(played);
        CHECK(rig.process(0).empty());
    }
    SECTION("a port past the last one, and a block without input") {
        rig.build(MonitorInputMode::input, 2'000'000'000);
        rig.send(played);
        CHECK(rig.process(0).empty());
        ProcessContext context{256, 256};
        rig.graph->process(context);
        CHECK(rig.plugin.receivedCount == 0);
    }
}

TEST_CASE("at one offset the parameters come first, then the clip's events, then the input's", "[graph][midi][input]") {
    Rig rig;
    rig.build(MonitorInputMode::input, 0, 0, {{10, 0x90, 40, 1}, {20, 0x90, 41, 1}, {20, 0x80, 40, 0}, {90, 0x80, 41, 0}});
    rig.graph->setParameter(2, 3, 0.5, 0);
    rig.send({host::midiEvent(0, 0x91, 70, 1), host::midiEvent(20, 0x91, 71, 1), host::midiEvent(21, 0x91, 72, 1)});
    CHECK(rig.process(0) == std::vector<Got>{{0, 0, 3, 0},
                                             {0, 0x91, 70, 1},
                                             {10, 0x90, 40, 1},
                                             {20, 0x90, 41, 1},
                                             {20, 0x80, 40, 0},
                                             {20, 0x91, 71, 1},
                                             {21, 0x91, 72, 1},
                                             {90, 0x80, 41, 0}});
}

TEST_CASE("the node follows its monitor mode, and ends its keys when it stops passing", "[graph][midi][input]") {
    const host::BlockEvent on = host::midiEvent(7, 0x90, 60, 100);
    Rig rig;
    rig.build(MonitorInputMode::automatic);
    rig.send({on});
    CHECK(rig.process(0, 256, false).empty());  // stopped, not armed
    rig.gate.armed = true;
    rig.send({on});
    CHECK(rig.process(0, 256, false) == std::vector<Got>{{7, 0x90, 60, 100}});
    rig.send({host::midiEvent(1, 0x90, 64, 100)});
    CHECK(rig.process(0) == std::vector<Got>{{0, 0x80, 60, 0}});  // rolls without capturing
    CHECK_FALSE(rig.keys.held.any());
    rig.gate.capturing = true;
    rig.send({on});
    CHECK(rig.process(256) == std::vector<Got>{{7, 0x90, 60, 100}});

    // A punch: the frames of the capture window only, and the keys end where it ends.
    rig.gate.captureUntil = 600;
    rig.send({host::midiEvent(87, 0x90, 61, 1), host::midiEvent(88, 0x90, 62, 1)});
    CHECK(rig.process(512) == std::vector<Got>{{87, 0x90, 61, 1}, {88, 0x80, 60, 0}, {88, 0x80, 61, 0}});
    rig.gate.captureFrom = 1'000;
    rig.gate.captureUntil = 5'000;
    rig.send({host::midiEvent(231, 0x90, 63, 1), host::midiEvent(232, 0x90, 64, 1)});
    CHECK(rig.process(768) == std::vector<Got>{{232, 0x90, 64, 1}});

    // No gate: auto never passes.
    MidiInputNode alone(2, 0, 0, MonitorInputMode::automatic, nullptr);
    CHECK(alone.events().empty());
}

TEST_CASE("the input's keys end when the track's port, channel or node changes", "[graph][midi][input]") {
    Rig rig;
    rig.build();
    rig.send({host::midiEvent(0, 0x90, 60, 100), host::midiEvent(0, 0x92, 61, 100)});
    REQUIRE(rig.process(0).size() == 2);
    const std::vector<Got> ended{{0, 0x80, 60, 0}, {0, 0x82, 61, 0}};
    SECTION("the same input in the next graph keeps them") {
        rig.build();
        CHECK(rig.process(256).empty());
        CHECK(rig.keys.held.count() == 2);
    }
    SECTION("another port") {
        rig.build(MonitorInputMode::input, 1);
        CHECK(rig.process(256) == ended);
    }
    SECTION("another channel") {
        rig.build(MonitorInputMode::input, 0, 1);
        CHECK(rig.process(256) == ended);
    }
    SECTION("no input node") {
        rig.build(MonitorInputMode::input, 0, 0, {}, false);
        CHECK(rig.process(256) == ended);
        CHECK(rig.process(512).empty());
    }
}

TEST_CASE("an all-notes-off ends the channel's keys before it, at its own offset", "[graph][midi][input]") {
    Rig rig;
    rig.build();
    rig.send({host::midiEvent(0, 0x90, 60, 100), host::midiEvent(0, 0x90, 64, 100), host::midiEvent(0, 0x91, 60, 100)});
    rig.process(0);
    rig.send({host::midiEvent(33, 0xB0, 123, 0), host::midiEvent(34, 0xB1, 7, 100)});
    CHECK(rig.process(256) == std::vector<Got>{{33, 0x80, 60, 0}, {33, 0x80, 64, 0}, {33, 0xB0, 123, 0}, {34, 0xB1, 7, 100}});
    CHECK(rig.keys.held.count() == 1);
}

TEST_CASE("a stop and a locate end the clip's keys and leave the input's", "[graph][midi][input]") {
    Rig rig;
    rig.build(MonitorInputMode::input, 0, 0, {{0, 0x90, 40, 1}, {9'000, 0x80, 40, 0}});
    rig.send({host::midiEvent(0, 0x90, 60, 100)});
    REQUIRE(rig.process(0).size() == 2);
    SECTION("stop") { CHECK(rig.process(256, 256, false) == std::vector<Got>{{0, 0x80, 40, 0}}); }
    SECTION("locate") {
        rig.graph->locate(1, 20'000);
        CHECK(rig.process(20'000) == std::vector<Got>{{0, 0x80, 40, 0}});
    }
    CHECK(rig.keys.held.count() == 1);
    CHECK_FALSE(rig.clipKeys.any());
}

TEST_CASE("a merged block holds 2048 events, note-offs before the rest, and counts what it drops", "[graph][midi][input]") {
    constexpr int limit = host::kMaxBlockOutputEvents;
    Rig rig;
    std::vector<FlatMidiEvent> clip;
    for (int i = 0; i < 1'500; ++i) {
        clip.push_back({i / 10, 0xB0, 1, 1});
    }
    rig.build(MonitorInputMode::input, 0, 0, clip);
    std::vector<host::BlockEvent> played;
    for (int i = 0; i < 700; ++i) {
        played.push_back(host::midiEvent(i / 10, 0xE1, 0, 1));
    }
    for (int key = 0; key < 100; ++key) {
        rig.keys.held.press(host::noteKey(0x90, static_cast<std::uint8_t>(key)));
        played.push_back(host::midiEvent(200, 0x80, static_cast<std::uint8_t>(key), 0));
    }
    rig.keys.port = 0;
    rig.keys.channel = 0;
    rig.send(played);
    const std::vector<Got> got = rig.process(0);
    REQUIRE(got.size() == static_cast<std::size_t>(limit));
    CHECK(std::count_if(got.begin(), got.end(), [](const Got& g) { return g.status == 0x80; }) == 100);
    CHECK(std::is_sorted(got.begin(), got.end(), [](const Got& a, const Got& b) { return a.offset < b.offset; }));
    CHECK(rig.graph->takeDroppedMidi() == static_cast<std::uint64_t>(1'500 + 800 - limit));
    CHECK(rig.graph->takeDroppedMidi() == 0);
    CHECK_FALSE(rig.keys.held.any());

    // The input alone: a place stays for the note-off of every key that is down.
    played.clear();
    for (int i = 0; i < limit + 10; ++i) {
        played.push_back(host::midiEvent(0, 0x90, static_cast<std::uint8_t>(i % 128), 1));
    }
    for (int key = 0; key < 128; ++key) {
        played.push_back(host::midiEvent(1, 0x80, static_cast<std::uint8_t>(key), 0));
    }
    rig.build();
    rig.send(played);
    CHECK(rig.process(1'024).size() == static_cast<std::size_t>(limit));
    CHECK_FALSE(rig.keys.held.any());
    CHECK(rig.graph->takeDroppedMidi() == 138);
}

TEST_CASE("a graph with a MidiInputNode monitors, one without does not", "[graph][midi][input]") {
    Rig rig;
    rig.build();
    CHECK(rig.graph->monitors());
    CHECK(rig.graph->monitorPathLatency() == 0);
    rig.build(MonitorInputMode::input, 0, 0, {}, false);
    CHECK_FALSE(rig.graph->monitors());

    DoublePlugin effect;  // takes no MIDI
    PluginNode node(effect, 2, 48'000, false);
    MidiInputNode input(2, 0, 0, MonitorInputMode::input, nullptr);
    CHECK_FALSE(node.setMidiInput(input));
    CHECK_THROWS_AS(MidiInputNode(2, -1, 0, MonitorInputMode::input, nullptr), std::invalid_argument);
    CHECK_THROWS_AS(MidiInputNode(2, 0, 17, MonitorInputMode::input, nullptr), std::invalid_argument);
}
