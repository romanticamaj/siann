// No hanging notes (m6b-midi-graph; spec, "MIDI", MIDI playback, and "Latency model",
// A stopped engine): a stop, a locate, a cycle wrap and a graph swap each end what
// sounds in the instrument first. siann_test_plugin's instrument layout counts the keys
// that are down in "heldNotes"; everything runs on a manual device, whose callback is
// marked realtime, so an allocation on the way counts.

#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <string>
#include <vector>

#include "plugin_double.hpp"
#include "siann/graph/graph.hpp"
#include "siann/graph/midi_source.hpp"
#include "siann/graph/nodes.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/realtime/graph_driver.hpp"
#include "siann/rt/realtime_thread.hpp"
#include "support/streaming_rig.hpp"

using namespace siann;
using namespace siann::realtime_test;
using realtime::GraphDriver;

namespace {

using Events = std::vector<graph::FlatMidiEvent>;

GraphDriver::Options driverOptions() {
    return GraphDriver::Options{kBlock, std::chrono::milliseconds(500), GraphDriver::kDefaultMeterCapacity, {}};
}

// An instrument track alone: source, instrument; the held notes are the caller's, as
// the instance table's outlive a graph.
std::unique_ptr<graph::PreparedGraph> instrumentGraph(host::PluginInstance& instance, host::HeldNotes& held,
                                                      Events events) {
    graph::GraphBuilder b;
    auto source = std::make_unique<graph::MidiSourceNode>(2);
    auto node = std::make_unique<graph::PluginNode>(instance, 2, 48'000, true, nullptr, nullptr, nullptr, &held);
    REQUIRE(node->setMidiSource(*source));
    source->setEvents(std::move(events));
    const graph::NodeId from = b.add(std::move(source), "midi");
    const graph::NodeId to = b.add(std::move(node), "instrument");
    b.connect(from, to);
    b.setOutput(to);
    return std::move(b).compile(kBlock);
}

struct NotesRig {
    host::ClapPluginHost host;
    std::unique_ptr<host::PluginInstance> instance;
    int heldIndex = -1;
    host::HeldNotes held;
    GraphDriver driver{driverOptions()};
    host::ManualAudioDevice device;
    std::vector<std::vector<float>> out{2};

    // Two notes sound from frame 500 on.
    static Events events() {
        return {{500, 0x90, 60, 100}, {500, 0x93, 64, 100}, {100'000, 0x80, 60, 0}, {100'000, 0x83, 64, 0}};
    }

    NotesRig() {
        setLayout("instrument");
        host::PluginDescriptor descriptor;
        descriptor.format = "clap";
        descriptor.uid = "org.siann.test-plugin";
        descriptor.path = SIANN_TEST_PLUGIN_CLAP;
        instance = host.instantiate(descriptor, 48'000, kBlock);
        setLayout("");
        const auto parameters = instance->control().parameters();
        for (std::size_t i = 0; i < parameters.size(); ++i) {
            if (parameters[i].name == "heldNotes") {
                heldIndex = static_cast<int>(i);
            }
        }
        REQUIRE(heldIndex >= 0);
        driver.publish(instrumentGraph(*instance, held, events()));
        driver.start(device, config());
        driver.play();
        pump(8);  // frames 0 to 511: the notes are on
        REQUIRE(heldNotes() == 2.0);
        REQUIRE(out[0][500] > 0.0f);
    }
    ~NotesRig() { driver.stop(); }

    static void setLayout(const char* value) {
#if defined(_WIN32)
        _putenv_s("SIANN_TEST_PLUGIN_LAYOUT", value);
#else
        setenv("SIANN_TEST_PLUGIN_LAYOUT", value, 1);
#endif
    }

    void pump(int blocks) {
        const auto before = rt::allocationViolations();
        for (int b = 0; b < blocks; ++b) {
            device.pumpAll(1, out);
            driver.poll();
        }
        CHECK(rt::allocationViolations() == before);
    }

    double heldNotes() const {
        return std::round(instance->control().getParameter(heldIndex) * static_cast<double>(host::HeldNotes::kKeys));
    }
};

}  // namespace

TEST_CASE("No note hangs after a stop, a locate, a cycle wrap or a graph swap", "[midi][driver][rt]") {
    NotesRig rig;
    SECTION("stop") {
        rig.driver.pause();
        rig.pump(1);
        CHECK(rig.heldNotes() == 0.0);
        CHECK(rig.driver.playhead() == 512);
        CHECK(silent(slice(rig.out[0], 512, kBlock)));
    }
    SECTION("locate while playing") {
        REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 20'000, false, {}}));
        rig.pump(1);  // the duck, still in the old place
        CHECK(rig.heldNotes() == 2.0);
        rig.pump(1);
        CHECK(rig.heldNotes() == 0.0);
        CHECK(rig.driver.playhead() == 20'000 + kBlock);
    }
    SECTION("locate after a stop, before any block") {
        rig.driver.pause();
        REQUIRE(rig.driver.pushLocate(realtime::TransportCommand{1, 20'000, true, {}}));
        rig.pump(2);
        CHECK(rig.heldNotes() == 0.0);
    }
    SECTION("cycle wrap inside a block") {
        REQUIRE(rig.driver.pushCycle(realtime::CycleCommand{true, 10, 700, 1}));
        rig.pump(3);  // 512 to 703: the last block wraps at 700
        CHECK(rig.driver.cycleWraps() == 1);
        CHECK(rig.heldNotes() == 0.0);
        rig.pump(8);  // the range's notes sound again
        CHECK(rig.heldNotes() == 2.0);
    }
    SECTION("graph swap") {
        rig.driver.publish(instrumentGraph(*rig.instance, rig.held, NotesRig::events()));
        rig.pump(1);  // the old graph ducks
        CHECK(rig.heldNotes() == 2.0);
        rig.pump(1);
        CHECK(rig.heldNotes() == 0.0);
        rig.pump(2);
        CHECK(rig.heldNotes() == 0.0);  // and the notes are not started in their middle
    }
    SECTION("a swap picked up by the block after a stop") {
        rig.driver.publish(instrumentGraph(*rig.instance, rig.held, {}));
        rig.driver.pause();
        rig.pump(3);
        CHECK(rig.heldNotes() == 0.0);
    }
    SECTION("the device stops and starts with the transport stopped") {
        rig.driver.stop();
        rig.driver.pause();
        rig.driver.start(rig.device, config());
        rig.pump(1);
        CHECK(rig.heldNotes() == 0.0);
    }
}

TEST_CASE("A stopped graph with MIDI processes one more block, an audio graph none", "[midi][driver][rt]") {
    test::DoublePlugin plugin;
    plugin.midiInput = true;
    host::HeldNotes held;
    GraphDriver driver(driverOptions());
    host::ManualAudioDevice device;
    std::vector<std::vector<float>> out(2);
    int more = 1;
    SECTION("with MIDI") { driver.publish(instrumentGraph(plugin, held, {{0, 0x90, 60, 100}, {9'000, 0x80, 60, 0}})); }
    SECTION("without") {
        more = 0;
        graph::GraphBuilder b;
        const graph::NodeId bus = b.add(std::make_unique<graph::BusNode>(2), "bus");
        const graph::NodeId slot = b.add(std::make_unique<graph::PluginNode>(plugin, 2, 48'000, true), "plugin");
        b.connect(bus, slot);
        b.setOutput(slot);
        driver.publish(std::move(b).compile(kBlock));
    }
    driver.start(device, config());
    driver.play();
    device.pumpAll(4, out);
    CHECK(plugin.calls.load() == 4);
    driver.pause();
    device.pumpAll(5, out);
    CHECK(plugin.calls.load() == 4 + more);
    driver.play();
    device.pumpAll(1, out);
    CHECK(plugin.calls.load() == 5 + more);
    driver.stop();
}

TEST_CASE("The driver counts the MIDI events full blocks lost since the device started", "[midi][driver]") {
    test::DoublePlugin plugin;
    plugin.midiInput = true;
    host::HeldNotes held;
    Events events;
    for (int i = 0; i < 3'000; ++i) {
        events.push_back({10, 0xB0, 1, static_cast<std::uint8_t>(i % 128)});
    }
    GraphDriver driver(driverOptions());
    host::ManualAudioDevice device;
    std::vector<std::vector<float>> out(2);
    driver.publish(instrumentGraph(plugin, held, events));
    driver.start(device, config());
    CHECK(driver.midiEventsDropped() == 0);
    driver.play();
    device.pumpAll(2, out);
    CHECK(driver.midiEventsDropped() == static_cast<std::uint64_t>(3'000 - host::kMaxBlockOutputEvents));
    driver.stop();
    driver.start(device, config());
    CHECK(driver.midiEventsDropped() == 0);
    driver.stop();
}
