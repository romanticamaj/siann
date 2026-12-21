// The engine host's MIDI inputs (m6b-midi-input; spec, "MIDI", MIDI input, and
// Protocol v0 item 42): what a client selects is opened on its port, fed to the
// instrument tracks of that port, kept across session.open and a device change, and
// closed when it is lost. FakeMidiDevices in place of the system's.

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "live_rig.hpp"
#include "siann/engine_app/engine_host.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/host/fake_midi_device.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/protocol/transport_port.hpp"
#include "siann/rt/realtime_thread.hpp"

using namespace siann;
using Catch::Approx;
using engine_app::EngineHost;
using engine_app::EngineHostOptions;
using live_rig::kBlock;
using protocol::MidiInputDescription;

namespace {

constexpr std::int64_t kSecond = 1'000'000'000;
std::int64_t hostClock = 0;
std::int64_t clockNanos() noexcept {
    return hostClock;
}

void setLayout(const char* value) {
#if defined(_WIN32)
    _putenv_s("SIANN_TEST_PLUGIN_LAYOUT", value);
#else
    setenv("SIANN_TEST_PLUGIN_LAYOUT", value, 1);
#endif
}

std::string codeOf(const std::function<void()>& call) {
    try {
        call();
    } catch (const protocol::TransportPortError& error) {
        return error.code();
    }
    return "none";
}

std::optional<int> portOf(const std::vector<MidiInputDescription>& inputs, const std::string& id) {
    for (const MidiInputDescription& input : inputs) {
        if (input.id == id) {
            return input.port;
        }
    }
    FAIL("no input " << id);
    return std::nullopt;
}

// Instrument track "trk_keys" hears port 0, "trk_pads" port 1.
struct Rig {
    live_rig::Fixture fixture;
    std::shared_ptr<host::FakeMidiDevices> midi = std::make_shared<host::FakeMidiDevices>(
        std::vector<host::MidiDeviceInfo>{{"keys", "Keys"}, {"pads", "Pads"}, {"held", "Held elsewhere"}});
    std::vector<std::string> diagnostics;
    std::unique_ptr<EngineHost> host;
    host::ManualAudioDevice* device = nullptr;
    int callbacks = 0;

    explicit Rig(std::size_t inboxCapacity = 1'024, bool withMidi = true) {
        setLayout("instrument");
        midi->refuseToOpen("held");
        for (const std::string name : {"keys", "pads"}) {
            fixture.exec(R"({"op":"track.add","trackId":"trk_)" + name +
                         R"(","name":"K","channels":2,"kind":"instrument"})");
            fixture.exec(R"({"op":"plugin.insert","trackId":"trk_)" + name + R"(","index":0,"slotId":"slt_)" + name +
                         R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
                         jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})");
            fixture.exec(R"({"op":"track.set_midi_input","trackId":"trk_)" + name + R"(","input":{"port":)" +
                         (name == "keys" ? "0" : "1") + R"(,"channel":0}})");
            fixture.exec(R"({"op":"track.set_monitor","trackId":"trk_)" + name + R"(","monitor":"input"})");
        }
        auto owned = std::make_unique<host::ManualAudioDevice>();
        device = owned.get();
        EngineHostOptions options;
        options.device = std::move(owned);
        options.deviceId = "manual";
        options.bufferFrames = kBlock;
        options.playback = live_rig::testOptions();
        options.playback.callbackClock = &clockNanos;
        options.pluginDirs = {std::filesystem::path(SIANN_TEST_PLUGIN_CLAP).parent_path().string()};
        options.diagnostic = [this](const std::string& line) { diagnostics.push_back(line); };
        options.midiInboxCapacity = inboxCapacity;
        if (withMidi) {
            options.midiDevices = midi;
        }
        host = std::make_unique<EngineHost>(fixture.session, std::move(options));
        host->approve("clap", SIANN_TEST_PLUGIN_CLAP, true);
        host->rebind(fixture.session);  // the graph again, now that its plugin may load
        pump(4);
    }
    ~Rig() {
        host.reset();
        setLayout("");
    }

    static std::int64_t timeOf(int callback) { return kSecond + std::int64_t{callback} * kBlock * kSecond / 48'000; }
    // siann_rt_alloc_guard: the callbacks allocate nothing.
    void pump(int blocks) {
        const std::uint64_t violations = rt::allocationViolations();
        for (int b = 0; b < blocks; ++b) {
            hostClock = timeOf(callbacks++);
            device->pump(1);
            host->tick();
            host->playback().butler().runOnce();
            host->tick();
        }
        CHECK(rt::allocationViolations() == violations);
    }
    void play(const std::string& id, std::uint8_t status, std::uint8_t key) {
        host::FakeMidiDevice* const from = midi->device(id);
        REQUIRE(from != nullptr);
        from->send(host::MidiInputEvent{timeOf(callbacks - 1) + 1'000, {status, key, 100}, 3});
    }
    double heldNotes(const std::string& slotId) {
        host::PluginInstance* const instance = host->playback().plugins().instance(slotId);
        REQUIRE(instance != nullptr);
        const auto parameters = instance->control().parameters();
        for (std::size_t i = 0; i < parameters.size(); ++i) {
            if (parameters[i].name == "heldNotes") {
                return instance->control().getParameter(static_cast<int>(i)) * 2'048.0;
            }
        }
        FAIL("no heldNotes parameter");
        return -1.0;
    }
};

}  // namespace

TEST_CASE("the host lists its MIDI inputs, opens the selected ones on their ports and closes the rest",
          "[engine][host][midi]") {
    Rig rig;
    CHECK(rig.host->midiInputs() ==
          std::vector<MidiInputDescription>{
              {"keys", "Keys", std::nullopt}, {"pads", "Pads", std::nullopt}, {"held", "Held elsewhere", std::nullopt}});
    const auto both = rig.host->selectMidiInputs({"pads", "keys"});
    CHECK(portOf(both, "pads") == 0);
    CHECK(portOf(both, "keys") == 1);
    CHECK_FALSE(portOf(both, "held").has_value());
    host::FakeMidiDevice* const pads = rig.midi->device("pads");
    REQUIRE(pads != nullptr);
    CHECK(pads->isOpen());

    // "pads" stays open, the same device on another port.
    rig.host->selectMidiInputs({"keys", "pads"});
    CHECK(rig.midi->device("pads") == pads);
    CHECK(portOf(rig.host->midiInputs(), "pads") == 1);
    const protocol::EngineStatus status = rig.host->status();
    REQUIRE(status.midiInputs.size() == 2);
    CHECK(status.midiInputs[0].id == "keys");
    CHECK(status.midiInputs[0].name == "Keys");
    CHECK(status.midiInputs[0].port == 0);
    CHECK(status.midiInputs[1].id == "pads");

    rig.host->selectMidiInputs({});
    CHECK(rig.midi->device("keys") == nullptr);
    CHECK(rig.midi->device("pads") == nullptr);
    CHECK(rig.host->status().midiInputs.empty());
}

TEST_CASE("a MIDI input's keys reach the instrument track of its port", "[engine][host][midi]") {
    Rig rig;
    rig.host->selectMidiInputs({"keys", "pads"});
    rig.pump(1);
    rig.play("keys", 0x90, 60);
    rig.play("pads", 0x90, 60);
    rig.play("pads", 0x90, 61);
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(1.0));
    CHECK(rig.heldNotes("slt_pads") == Approx(2.0));

    rig.host->selectMidiInputs({"keys"});  // closing one ends its notes only
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(1.0));
    CHECK(rig.heldNotes("slt_pads") == Approx(0.0));
}

TEST_CASE("an unknown MIDI input is not_found and one that does not open device_open_failed; neither changes a thing",
          "[engine][host][midi]") {
    Rig rig;
    rig.host->selectMidiInputs({"keys"});
    host::FakeMidiDevice* const keys = rig.midi->device("keys");
    for (const auto& [ids, code] : std::vector<std::pair<std::vector<std::string>, std::string>>{
             {{"pads", "nope"}, "not_found"}, {{"pads", "held"}, "device_open_failed"}}) {
        INFO(code);
        CHECK(codeOf([&rig, &list = ids] { rig.host->selectMidiInputs(list); }) == code);
        CHECK(rig.midi->device("keys") == keys);
        CHECK(keys->isOpen());
        CHECK(rig.midi->device("pads") == nullptr);
        CHECK(portOf(rig.host->midiInputs(), "keys") == 0);
        CHECK(rig.host->status().midiInputs.size() == 1);
    }
}

TEST_CASE("a lost MIDI input is closed, its notes end and its port stays empty", "[engine][host][midi]") {
    Rig rig;
    rig.host->selectMidiInputs({"keys", "pads"});
    rig.pump(1);
    rig.play("keys", 0x90, 60);
    rig.play("pads", 0x90, 60);
    rig.pump(1);
    REQUIRE(rig.heldNotes("slt_keys") == Approx(1.0));
    rig.midi->device("keys")->lose();
    CHECK_FALSE(portOf(rig.host->midiInputs(), "keys").has_value());
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));
    CHECK(rig.heldNotes("slt_pads") == Approx(1.0));
    CHECK(rig.midi->device("keys") == nullptr);
    CHECK(portOf(rig.host->midiInputs(), "pads") == 1);
    CHECK(rig.host->status().midiInputs.size() == 1);
    CHECK_FALSE(rig.diagnostics.empty());
    rig.host->selectMidiInputs({"keys", "pads"});  // plugged in again
    CHECK(portOf(rig.host->midiInputs(), "keys") == 0);
}

TEST_CASE("engine.status counts a MIDI input's drops and late events", "[engine][host][midi]") {
    Rig rig(4);
    rig.host->selectMidiInputs({"pads", "keys"});
    rig.pump(2);
    rig.midi->device("keys")->send(host::MidiInputEvent{Rig::timeOf(0), {0xB0, 1, 1}, 3});  // long past
    for (int i = 0; i < 6; ++i) {
        rig.play("keys", 0xB0, 1);
    }
    rig.pump(1);
    const protocol::EngineStatus status = rig.host->status();
    REQUIRE(status.midiInputs.size() == 2);
    CHECK(status.midiInputs[1].midiInboxDrops == 3);
    CHECK(status.midiInputs[1].midiLateEvents == 1);
    CHECK(status.midiInputs[0].midiInboxDrops == 0);
    CHECK(status.midiInputs[0].midiLateEvents == 0);
}

TEST_CASE("open MIDI inputs outlive session.open", "[engine][host][midi]") {
    Rig rig;
    rig.host->selectMidiInputs({"keys"});
    host::FakeMidiDevice* const keys = rig.midi->device("keys");
    rig.host->rebind(rig.fixture.session);
    rig.pump(4);
    CHECK(rig.midi->device("keys") == keys);
    CHECK(portOf(rig.host->midiInputs(), "keys") == 0);
    rig.play("keys", 0x90, 60);
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(1.0));
    rig.host->shutdown();
    CHECK(rig.midi->device("keys") == nullptr);
}

TEST_CASE("a host without MIDI devices lists none and knows no id", "[engine][host][midi]") {
    Rig rig(1'024, false);
    CHECK(rig.host->midiInputs().empty());
    CHECK(rig.host->selectMidiInputs({}).empty());
    CHECK(codeOf([&rig] { rig.host->selectMidiInputs({"fake"}); }) == "not_found");
}

// m6b-midi-record (spec, "MIDI recording", The window): the MIDI capture window
// starts one MIDI record offset after R, but thru is not gated by it when there
// is no punch-in, pre-roll or count-in: monitoring carries on from stopped into
// recording, as an audio track's.
TEST_CASE("auto thru of an armed instrument track carries on across a record start",
          "[engine][host][midi][record][monitor]") {
    Rig rig;
    rig.fixture.exec(R"({"op":"track.set_monitor","trackId":"trk_keys","monitor":"auto"})");
    rig.host->auditionPort()->mainCommitted();
    rig.host->selectMidiInputs({"keys"});
    rig.pump(4);
    rig.play("keys", 0x90, 59);
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));  // auto, not armed
    rig.host->arm("trk_keys", true);
    rig.pump(1);
    rig.play("keys", 0x90, 60);  // held while record is pressed
    rig.pump(1);
    REQUIRE(rig.heldNotes("slt_keys") == Approx(1.0));

    const std::int64_t from = rig.host->playback().driver().playhead();
    rig.host->record(true);
    rig.play("keys", 0x90, 64);  // in the first callback after the press
    int rolled = 0;  // callbacks since the transport rolls
    for (int i = 0; i < 200 && rolled < 6; ++i) {
        if (rolled == 1) {
            rig.play("keys", 0x90, 67);  // in the second rolling callback
        }
        rig.pump(1);
        if (rolled > 0 || rig.host->playback().driver().playhead() > from) {
            ++rolled;
        }
        INFO("callback " << i << ", rolling for " << rolled);
        CHECK(rig.heldNotes("slt_keys") == Approx(rolled >= 2 ? 3.0 : 2.0));
    }
    REQUIRE(rolled == 6);
    REQUIRE(rig.host->recordState().takes.size() == 1);
    CHECK(rig.host->recordState().takes[0].kind == "midi");
    rig.host->record(false);  // playback goes on: the track plays its clips, its notes end
    rig.pump(2);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));
}

// With a punch-in thru follows the capture window, as audio monitoring does: the
// track plays its clips up to the punch and takes the keyboard from there.
TEST_CASE("auto thru of an armed instrument track waits for a punch-in", "[engine][host][midi][record][monitor]") {
    constexpr std::int64_t kLeft = 8 * kBlock;
    Rig rig;
    rig.fixture.exec(R"({"op":"track.set_monitor","trackId":"trk_keys","monitor":"auto"})");
    rig.fixture.exec(R"({"op":"session.set_locators","left":")" + std::to_string(kLeft) + R"(","right":")" +
                     std::to_string(kLeft + 100 * kBlock) + R"("})");
    rig.host->auditionPort()->mainCommitted();
    rig.host->selectMidiInputs({"keys"});
    rig.pump(4);
    rig.host->setPunch(true, false);
    rig.host->arm("trk_keys", true);
    rig.pump(1);
    rig.play("keys", 0x90, 60);
    rig.pump(1);
    REQUIRE(rig.heldNotes("slt_keys") == Approx(1.0));  // stopped and armed

    rig.host->record(true);
    const auto playhead = [&rig] { return rig.host->playback().driver().playhead(); };
    for (int i = 0; i < 200 && playhead() < 2 * kBlock; ++i) {
        rig.pump(1);
    }
    REQUIRE(playhead() >= 2 * kBlock);
    REQUIRE(playhead() < kLeft);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));  // rolling before the punch
    rig.play("keys", 0x90, 62);
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));
    // Past the punch by more than any MIDI record offset of this rig.
    for (int i = 0; i < 200 && playhead() < kLeft + 8 * kBlock; ++i) {
        rig.pump(1);
    }
    rig.play("keys", 0x90, 64);
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(1.0));
    rig.host->record(false);
}
