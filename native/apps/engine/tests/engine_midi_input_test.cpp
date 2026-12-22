// The engine host's MIDI inputs (m6b-midi-input; spec, "MIDI", MIDI input, and
// Protocol v0 item 42): what a client selects is opened on its port, fed to the
// instrument tracks of that port, kept across session.open and a device change, and
// closed when it is lost. FakeMidiDevices in place of the system's.

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <algorithm>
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
        options.takeWorker = [](std::function<void()> work) { work(); };  // a take commits as its recording ends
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

namespace {

// What an armed auto track of the rig heard while a recording started: the fewest
// and the most notes its plugin held after a callback.
struct Heard {
    double least = 1e9;
    double most = -1.0;
    void note(double held) {
        least = std::min(least, held);
        most = std::max(most, held);
    }
};

// Auto on trk_keys, its input open, the track armed and a triad held, stopped.
void holdTriad(Rig& rig) {
    rig.fixture.exec(R"({"op":"track.set_monitor","trackId":"trk_keys","monitor":"auto"})");
    rig.host->auditionPort()->mainCommitted();
    rig.host->selectMidiInputs({"keys"});
    rig.pump(4);
    rig.host->arm("trk_keys", true);
    rig.pump(1);
    for (const int key : {60, 64, 67}) {
        rig.play("keys", 0x90, static_cast<std::uint8_t>(key));
    }
    rig.pump(1);
    REQUIRE(rig.heldNotes("slt_keys") == Approx(3.0));
}

// The keys of the note-ons in the one MIDI clip of `takeId`.
std::vector<int> keysRecorded(const Rig& rig, const std::string& takeId) {
    const model::MidiClip* clip = rig.fixture.doc().midiClip("mclp_" + takeId);
    REQUIRE(clip != nullptr);
    std::vector<int> keys;
    for (const model::MidiEvent& event : clip->events) {
        if ((event.status & 0xF0) == 0x90 && event.data2 > 0) {
            keys.push_back(event.data1);
        }
    }
    return keys;
}

}  // namespace

// Accepted by the maintainer, 2026-12-21 (spec, "MIDI recording", Thru across the
// record start): a count-in from stop does not close thru at R. The chord held
// through the count-in sounds on over R, with no note-off there, and the take is
// what it was: a key held over R is not in it.
TEST_CASE("auto thru of an armed instrument track stays open through a count-in and the record start",
          "[engine][host][midi][record][monitor][countin]") {
    Rig rig;
    holdTriad(rig);
    rig.host->setCountIn(true, 1);
    auto& driver = rig.host->playback().driver();
    const std::int64_t recordAt = driver.playhead();
    const std::int64_t past = recordAt + driver.latency().midiRecordOffsetFrames + 8 * kBlock;
    rig.host->record(true);
    Heard heard;
    bool counted = false;
    for (int i = 0; i < 4'000 && driver.playhead() < past; ++i) {
        if (driver.countingIn() && !counted) {
            counted = true;
            rig.play("keys", 0x90, 72);  // struck during the count-in
            rig.pump(1);
            heard = {};  // from the struck key on
            heard.note(rig.heldNotes("slt_keys"));
            continue;
        }
        rig.pump(1);
        heard.note(rig.heldNotes("slt_keys"));
    }
    REQUIRE(counted);
    REQUIRE(driver.playhead() >= past);
    CHECK(heard.least == Approx(4.0));  // no note-off at R, nor silence after it
    CHECK(heard.most == Approx(4.0));

    // The take: the key struck after R, none of those held over it.
    REQUIRE(rig.host->recordState().takes.size() == 1);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.play("keys", 0x90, 76);
    rig.pump(2);
    rig.play("keys", 0x80, 60);
    rig.pump(2);
    CHECK(rig.heldNotes("slt_keys") == Approx(4.0));
    rig.host->record(false);
    CHECK(keysRecorded(rig, takeId) == std::vector<int>{76});
    rig.pump(2);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));  // playing and not recording
}

// The same with a pre-roll from stop: the keyboard sounds while the bar before R
// plays, and on over R.
TEST_CASE("auto thru of an armed instrument track stays open through a pre-roll and the record start",
          "[engine][host][midi][record][monitor][preroll]") {
    constexpr std::int64_t kBar = 96'000;  // 120 BPM at 48 kHz
    constexpr std::int64_t kRecordAt = 2 * kBar;
    Rig rig;
    rig.host->locate(kRecordAt);
    rig.pump(4);
    holdTriad(rig);
    rig.host->setPreroll(true, 1);
    auto& driver = rig.host->playback().driver();
    const std::int64_t past = kRecordAt + driver.latency().midiRecordOffsetFrames + 8 * kBlock;
    CHECK(rig.host->record(true).position == kRecordAt - kBar);
    Heard heard;
    bool struck = false;
    for (int i = 0; i < 4'000 && driver.playhead() < past; ++i) {
        const std::int64_t playhead = driver.playhead();
        if (!struck && playhead > kRecordAt - kBar / 2 && playhead < kRecordAt - 8 * kBlock) {
            // Rolling through the pre-roll, the chord still held.
            CHECK(heard.least == Approx(3.0));
            CHECK(heard.most == Approx(3.0));
            struck = true;
            rig.play("keys", 0x90, 72);
            rig.pump(1);
            heard = {};
            heard.note(rig.heldNotes("slt_keys"));
            continue;
        }
        rig.pump(1);
        heard.note(rig.heldNotes("slt_keys"));
    }
    REQUIRE(struck);
    REQUIRE(driver.playhead() >= past);
    CHECK(heard.least == Approx(4.0));  // through the rest of the pre-roll and over R
    CHECK(heard.most == Approx(4.0));

    REQUIRE(rig.host->recordState().takes.size() == 1);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.play("keys", 0x90, 76);
    rig.pump(2);
    rig.host->record(false);
    CHECK(keysRecorded(rig, takeId) == std::vector<int>{76});
}

// Decided by Fable, delegated by the maintainer, 2026-12-22: with a punch-in too
// thru follows the record enable, not the capture window. From stop the chord held
// as record is pressed sounds on while the transport runs up to the punch and over
// it; the track plays its clips beside the keyboard, and the take starts at the punch.
TEST_CASE("auto thru of an armed instrument track does not wait for a punch-in",
          "[engine][host][midi][record][monitor][punch]") {
    constexpr std::int64_t kLeft = 60 * kBlock;
    Rig rig;
    rig.fixture.exec(R"({"op":"session.set_locators","left":")" + std::to_string(kLeft) + R"(","right":")" +
                     std::to_string(kLeft + 400 * kBlock) + R"("})");
    rig.host->setPunch(true, false);
    holdTriad(rig);
    auto& driver = rig.host->playback().driver();
    const std::int64_t past = kLeft + driver.latency().midiRecordOffsetFrames + 8 * kBlock;
    rig.host->record(true);
    Heard heard;
    bool struck = false;
    for (int i = 0; i < 4'000 && driver.playhead() < past; ++i) {
        const std::int64_t playhead = driver.playhead();
        if (!struck && playhead > 8 * kBlock && playhead < kLeft - 8 * kBlock) {
            CHECK(heard.least == Approx(3.0));  // rolling before the punch
            CHECK(heard.most == Approx(3.0));
            struck = true;
            rig.play("keys", 0x90, 72);
            rig.pump(1);
            heard = {};
            heard.note(rig.heldNotes("slt_keys"));
            continue;
        }
        rig.pump(1);
        heard.note(rig.heldNotes("slt_keys"));
    }
    REQUIRE(struck);
    REQUIRE(driver.playhead() >= past);
    CHECK(heard.least == Approx(4.0));
    CHECK(heard.most == Approx(4.0));

    REQUIRE(rig.host->recordState().takes.size() == 1);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.play("keys", 0x90, 76);
    rig.pump(2);
    rig.host->record(false);
    CHECK(keysRecorded(rig, takeId) == std::vector<int>{76});  // 72 was struck before the punch
}

// Record pressed while playing, before the punch: the keyboard is silent while the
// armed track only plays, and sounds from the press on, not from the punch.
TEST_CASE("auto thru of an armed instrument track opens when record is pressed while playing before a punch-in",
          "[engine][host][midi][record][monitor][punch]") {
    constexpr std::int64_t kLeft = 200 * kBlock;
    Rig rig;
    rig.fixture.exec(R"({"op":"track.set_monitor","trackId":"trk_keys","monitor":"auto"})");
    rig.fixture.exec(R"({"op":"session.set_locators","left":")" + std::to_string(kLeft) + R"(","right":")" +
                     std::to_string(kLeft + 400 * kBlock) + R"("})");
    rig.host->auditionPort()->mainCommitted();
    rig.host->selectMidiInputs({"keys"});
    rig.pump(4);
    rig.host->setPunch(true, false);
    rig.host->arm("trk_keys", true);
    auto& driver = rig.host->playback().driver();
    rig.host->play();
    for (int i = 0; i < 200 && driver.playhead() < 4 * kBlock; ++i) {
        rig.pump(1);
    }
    REQUIRE(driver.playhead() >= 4 * kBlock);
    rig.play("keys", 0x90, 60);
    rig.pump(2);
    CHECK(rig.heldNotes("slt_keys") == Approx(0.0));  // playing, armed, not recording

    rig.host->record(true);
    rig.pump(2);
    REQUIRE(driver.playhead() < kLeft - 16 * kBlock);
    rig.play("keys", 0x90, 62);
    rig.pump(1);
    CHECK(rig.heldNotes("slt_keys") == Approx(1.0));  // long before the punch
    Heard heard;
    const std::int64_t past = kLeft + driver.latency().midiRecordOffsetFrames + 8 * kBlock;
    for (int i = 0; i < 4'000 && driver.playhead() < past; ++i) {
        rig.pump(1);
        heard.note(rig.heldNotes("slt_keys"));
    }
    REQUIRE(driver.playhead() >= past);
    CHECK(heard.least == Approx(1.0));
    CHECK(heard.most == Approx(1.0));
    rig.host->record(false);
}
