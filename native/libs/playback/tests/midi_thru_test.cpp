// MIDI input to an instrument in the live graph (m6b-midi-input; spec, "MIDI", MIDI
// input): a FakeMidiDevice, the engine's driver and the instrument layout of
// siann_test_plugin, which adds 1 to its input at the sample of each note-on and counts
// the keys that are down in "heldNotes". The device and the clock are the test's.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <memory>
#include <string>
#include <vector>

#include "support/live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/fake_midi_device.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/plugin_instances.hpp"
#include "siann/realtime/midi_inbox.hpp"

using namespace live_rig;
using realtime::MidiInbox;

namespace {

constexpr std::int64_t kSecond = 1'000'000'000;
std::int64_t thruClock = 0;
std::int64_t clockNanos() noexcept {
    return thruClock;
}

struct InstrumentLayout {
    InstrumentLayout() { set("instrument"); }
    ~InstrumentLayout() { set(""); }
    InstrumentLayout(const InstrumentLayout&) = delete;
    InstrumentLayout& operator=(const InstrumentLayout&) = delete;
    static void set(const char* value) {
#if defined(_WIN32)
        _putenv_s("SIANN_TEST_PLUGIN_LAYOUT", value);
#else
        setenv("SIANN_TEST_PLUGIN_LAYOUT", value, 1);
#endif
    }
};

const host::PluginRegistry& registry() {
    static const host::PluginRegistry approved = [] {
        host::PluginRegistry r;
        r.addScanned("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin");
        r.setProbed("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin", "org.siann.test-plugin");
        r.approve("clap", SIANN_TEST_PLUGIN_CLAP, true);
        return r;
    }();
    return approved;
}

// A session of instrument tracks alone: "trk_keys" hears port 0, all channels, and
// monitors its input.
struct ThruFixture {
    TempDir dir;
    Session session;
    InstrumentLayout layout;
    host::ClapPluginHost host;

    ThruFixture() : session(Session::create(dir.path() / "Song.siann", Document::create("Song", 48'000), "test", "t0")) {
        instrument("keys");
    }

    void exec(const std::string& json) { session.commit({cmd(json)}, "test", "t"); }
    const Document& doc() const { return session.history().head().document; }

    void instrument(const std::string& name) {
        exec(R"({"op":"track.add","trackId":"trk_)" + name + R"(","name":"K","channels":2,"kind":"instrument"})");
        exec(R"({"op":"plugin.insert","trackId":"trk_)" + name + R"(","index":0,"slotId":"slt_)" + name +
             R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
             jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})");
        input(name, 0, 0);
        monitor("input", name);
    }
    void input(const std::string& name, int port, int channel) {
        exec(R"({"op":"track.set_midi_input","trackId":"trk_)" + name + R"(","input":{"port":)" + std::to_string(port) +
             R"(,"channel":)" + std::to_string(channel) + "}}");
    }
    void monitor(const std::string& mode, const std::string& name = "keys") {
        exec(R"({"op":"track.set_monitor","trackId":"trk_)" + name + R"(","monitor":")" + mode + R"("})");
    }
    // A clip of one note from `tick` for `length` ticks.
    void note(const std::string& clipId, std::int64_t tick, std::int64_t length, int key) {
        exec(R"({"op":"midi_clip.place","clipId":")" + clipId +
             R"(","trackId":"trk_keys","position":{"domain":"music","value":")" + std::to_string(tick) +
             R"("},"length":")" + std::to_string(length) + R"(","events":[["0",144,)" + std::to_string(key) +
             R"(,100],[")" + std::to_string(length) + R"(",128,)" + std::to_string(key) + ",0]]}");
    }

    PlaybackOptions options() {
        PlaybackOptions o = testOptions();
        o.playOnStart = false;
        o.callbackClock = &clockNanos;
        o.pluginHosts = playback::PluginHosts{{"clap", &host}};
        o.pluginRegistry = &registry();
        return o;
    }
};

// The engine with a fake MIDI input open on port 0.
struct Thru {
    ThruFixture& f;
    std::shared_ptr<MidiInbox> inbox;
    host::FakeMidiDevice midi;
    Live live;
    int callbacks = 0;

    explicit Thru(ThruFixture& fixture, std::size_t capacity = MidiInbox::kDefaultCapacity)
        : f(fixture), inbox(std::make_shared<MidiInbox>(capacity)), live(fixture.session, fixture.options()) {
        live.engine.setMidiInput(0, inbox);
        midi.setOnLost([this] { live.engine.setMidiInput(0, nullptr); });
        midi.open("fake", [box = inbox](const host::MidiInputEvent& event) { box->push(event); });
        pump(3);  // past the first graph's rise
    }

    static std::int64_t timeOf(int callback) { return kSecond + std::int64_t{callback} * kBlock * kSecond / 48'000; }

    void pump(int blocks) {
        for (int b = 0; b < blocks; ++b) {
            thruClock = timeOf(callbacks++);
            const auto violations = rt::allocationViolations();
            live.device.pumpAll(1, live.out);
            CHECK(rt::allocationViolations() == violations);
            f.host.runMainThreadCallbacks();
            live.engine.tick();
            live.engine.butler().runOnce();
            live.engine.tick();
        }
    }
    void update() {
        live.engine.update(f.doc());
        pump(4);
        REQUIRE_FALSE(live.engine.driver().transitionInFlight());
    }
    // Until the transport rolls.
    void play() {
        live.engine.transport().play();
        for (int i = 0; i < 64 && !live.engine.driver().playing(); ++i) {
            pump(1);
        }
        REQUIRE(live.engine.driver().playing());
    }
    // A message played `frame` samples into the period before the next callback, so it
    // sounds at that offset of its block.
    void send(std::uint8_t status, std::uint8_t key, int frame, std::uint8_t velocity = 100) {
        midi.send(host::MidiInputEvent{timeOf(callbacks - 1) + std::int64_t{frame} * kSecond / 48'000,
                                       {status, key, velocity}, 3});
    }
    // The offsets of the impulses in the last block.
    std::vector<int> impulses() const {
        std::vector<int> at;
        const std::vector<float>& out = live.out[0];
        for (int i = 0; i < kBlock; ++i) {
            if (out[out.size() - kBlock + static_cast<std::size_t>(i)] > 0.5f) {
                at.push_back(i);
            }
        }
        return at;
    }
    double heldNotes(const std::string& slotId = "slt_keys") {
        host::PluginInstance* instance = live.engine.plugins().instance(slotId);
        REQUIRE(instance != nullptr);
        const auto parameters = instance->control().parameters();
        for (std::size_t i = 0; i < parameters.size(); ++i) {
            if (parameters[i].name == "heldNotes") {
                return std::round(instance->control().getParameter(static_cast<int>(i)) *
                                  static_cast<double>(host::HeldNotes::kKeys));
            }
        }
        FAIL("no heldNotes parameter");
        return -1.0;
    }
};

using Offsets = std::vector<int>;

}  // namespace

TEST_CASE("thru: an instrument track with a midiInput gets the input's events and its impulses land at their offsets",
          "[playback][midi][thru]") {
    ThruFixture f;
    Thru rig(f);
    SECTION("stopped") {}
    SECTION("rolling") {
        rig.play();
        rig.pump(3);
    }
    rig.send(0x90, 60, 17);
    rig.send(0x90, 64, 200);
    rig.pump(1);
    CHECK(rig.impulses() == Offsets{17, 200});
    CHECK(rig.heldNotes() == 2.0);
    rig.send(0x80, 60, 0);
    rig.send(0x90, 64, 40, 0);
    rig.send(0x90, 65, 41);
    rig.pump(1);
    CHECK(rig.impulses() == Offsets{41});
    CHECK(rig.heldNotes() == 1.0);
    CHECK(rig.inbox->lateEvents() == 0);
    CHECK(rig.live.engine.driver().midiEventsDropped() == 0);
}

TEST_CASE("thru: a start keeps the level of the input", "[playback][midi][thru]") {
    ThruFixture f;
    Thru rig(f);
    rig.live.engine.transport().play();
    for (int i = 0; i < 8; ++i) {
        rig.send(0x90, 60, 10);
        rig.pump(1);
        INFO("block " << i);
        CHECK(rig.live.out[0][rig.live.out[0].size() - kBlock + 10] == 1.0f);
    }
    CHECK(rig.live.engine.driver().playing());
}

TEST_CASE("thru: the channel filter drops other channels; channel 0 takes all", "[playback][midi][thru]") {
    ThruFixture f;
    SECTION("all") {
        Thru rig(f);
        rig.send(0x90, 60, 10);
        rig.send(0x92, 60, 20);
        rig.pump(1);
        CHECK(rig.impulses() == Offsets{10, 20});
        CHECK(rig.heldNotes() == 2.0);
    }
    SECTION("channel 3") {
        f.input("keys", 0, 3);
        Thru rig(f);
        rig.send(0x90, 60, 10);
        rig.send(0x92, 60, 20);
        rig.pump(1);
        CHECK(rig.impulses() == Offsets{20});
        CHECK(rig.heldNotes() == 1.0);
    }
}

TEST_CASE("thru: input events are merged with the clip's events in offset order", "[playback][midi][thru]") {
    ThruFixture f;
    f.note("mcl_1", 0, 1'920, 40);  // sounds from the start
    for (int i = 0; i < 40; ++i) {
        f.note("mcl_r" + std::to_string(i), 100 + i * 20, 10, 50);  // every 250 samples
    }
    Thru rig(f);
    rig.play();
    rig.pump(12);
    const std::int64_t start = rig.live.engine.driver().playhead();
    rig.send(0x90, 60, 3);
    rig.send(0x90, 61, 251);
    rig.pump(1);
    // The clip's impulses in [start, start + 256), and the two played ones.
    Offsets expected{3, 251};
    for (int i = 0; i < 40; ++i) {
        const std::int64_t at = (100 + i * 20) * 25 / 2;  // 12.5 samples a tick at 120 BPM
        if (at >= start && at < start + kBlock) {
            expected.push_back(static_cast<int>(at - start));
        }
    }
    std::sort(expected.begin(), expected.end());
    REQUIRE(expected.size() >= 3);
    CHECK(rig.impulses() == expected);
    CHECK(rig.heldNotes() >= 3.0);
}

TEST_CASE("thru: monitor off passes nothing; auto passes while stopped and armed and while capturing, and nothing otherwise",
          "[playback][midi][thru]") {
    ThruFixture f;
    const auto passes = [](Thru& rig) {
        rig.send(0x90, 60, 30);
        rig.send(0x80, 60, 31);
        rig.pump(1);
        return rig.impulses() == Offsets{30};
    };
    SECTION("off") {
        f.monitor("off");
        Thru rig(f);
        rig.live.engine.monitorGate("trk_keys").armed = true;
        rig.live.engine.monitorGate("trk_keys").capturing = true;
        CHECK_FALSE(passes(rig));
        rig.play();
        CHECK_FALSE(passes(rig));
    }
    SECTION("auto") {
        f.monitor("auto");
        Thru rig(f);
        graph::MonitorGate& gate = rig.live.engine.monitorGate("trk_keys");
        CHECK_FALSE(passes(rig));
        gate.armed = true;
        CHECK(passes(rig));
        rig.play();
        rig.pump(3);
        CHECK_FALSE(passes(rig));
        gate.capturing = true;
        CHECK(passes(rig));
        gate.capturing = false;
        CHECK_FALSE(passes(rig));
    }
    CHECK(f.doc().track("trk_keys") != nullptr);
}

TEST_CASE("thru: a track whose port is not open, or without midiInput, gets nothing and counts nothing",
          "[playback][midi][thru]") {
    ThruFixture f;
    SECTION("another port") { f.input("keys", 1, 0); }
    SECTION("a port past the last one") { f.input("keys", 2'147'483'647, 0); }
    SECTION("no midiInput") { f.exec(R"({"op":"track.set_midi_input","trackId":"trk_keys","input":null})"); }
    Thru rig(f);
    rig.send(0x90, 60, 30);
    rig.pump(2);
    CHECK(rig.impulses().empty());
    CHECK(rig.heldNotes() == 0.0);
    CHECK(rig.inbox->drops() == 0);
    CHECK(rig.inbox->lateEvents() == 0);
    CHECK(rig.live.engine.driver().midiEventsDropped() == 0);
}

TEST_CASE("thru: a key held from the input survives a stop and a locate; the clip's keys are released",
          "[playback][midi][thru]") {
    ThruFixture f;
    f.note("mcl_1", 0, 19'200, 40);
    Thru rig(f);
    rig.play();
    rig.pump(4);
    rig.send(0x90, 60, 30);
    rig.pump(1);
    REQUIRE(rig.heldNotes() == 2.0);
    SECTION("stop") { rig.live.engine.transport().stop(); }
    SECTION("locate") { rig.live.engine.transport().locate(1'000'000); }
    SECTION("a graph swap") {
        f.exec(R"({"op":"midi_clip.remove","clipId":"mcl_1"})");
        rig.live.engine.update(f.doc());
    }
    rig.pump(6);
    CHECK(rig.heldNotes() == 1.0);
    rig.send(0x80, 60, 0);
    rig.pump(1);
    CHECK(rig.heldNotes() == 0.0);
}

TEST_CASE("a mode change to off releases the input's keys", "[playback][midi][thru]") {
    ThruFixture f;
    Thru rig(f);
    rig.send(0x90, 60, 30);
    rig.pump(1);
    REQUIRE(rig.heldNotes() == 1.0);
    SECTION("stopped: the graph that no longer monitors still runs the block that ends them") { f.monitor("off"); }
    SECTION("no midiInput any more") {
        f.exec(R"({"op":"track.set_midi_input","trackId":"trk_keys","input":null})");
    }
    SECTION("another port") { f.input("keys", 5, 0); }
    rig.update();
    CHECK(rig.heldNotes() == 0.0);
}

TEST_CASE("thru: a full inbox, a closed and a lost device leave no note sounding on the tracks they feed",
          "[playback][midi][thru][overflow]") {
    ThruFixture f;
    f.instrument("other");
    f.input("other", 1, 0);
    Thru rig(f, 4);
    const auto second = std::make_shared<MidiInbox>(4);
    rig.live.engine.setMidiInput(1, second);
    rig.pump(1);
    second->push(host::MidiInputEvent{Thru::timeOf(rig.callbacks - 1), {0x90, 70, 100}, 3});
    rig.send(0x90, 60, 5);
    rig.send(0x90, 61, 6);
    rig.pump(1);
    REQUIRE(rig.heldNotes() == 2.0);
    REQUIRE(rig.heldNotes("slt_other") == 1.0);
    SECTION("overflow") {
        for (int i = 0; i < 4; ++i) {
            rig.send(0x90, static_cast<std::uint8_t>(62 + i), i);
        }
        rig.send(0x80, 60, 10);  // the note-off that finds no room
        rig.pump(1);
        CHECK(rig.inbox->drops() == 1);
        CHECK(second->drops() == 0);
    }
    SECTION("closed") {
        rig.live.engine.setMidiInput(0, nullptr);
        rig.midi.close();
        rig.pump(1);
    }
    SECTION("lost") {
        rig.midi.lose();
        rig.pump(1);
    }
    CHECK(rig.heldNotes() == 0.0);
    CHECK(rig.heldNotes("slt_other") == 1.0);
}

TEST_CASE("thru: an instrument track with a midiInput costs one node more while it monitors",
          "[playback][midi][thru]") {
    ThruFixture f;
    Live live(f.session, f.options());
    const auto with = live.engine.estimateCost(f.doc());
    f.monitor("off");
    CHECK(live.engine.estimateCost(f.doc()).nodes == with.nodes - 1);
    f.monitor("auto");
    f.exec(R"({"op":"track.set_midi_input","trackId":"trk_keys","input":null})");
    CHECK(live.engine.estimateCost(f.doc()).nodes == with.nodes - 1);
}
