// Recording through the engine host (m5b-engine-record; spec, "Recording",
// Protocol v0 items 22 and 27): device inputs, the armed set, transport.record
// committing one revision per recording, early ends and the loopback placement.
// A ManualAudioDevice with loopback and reported latencies runs every block on
// this thread; the recorders' writer is drained by the host's tick
// (writerThread false), so nothing here waits on a clock. The binary links
// siann_rt_alloc_guard: the capture path is checked for allocations.
// The takes of a recording are prepared by the fixture's take worker, inline, so
// a recording has committed when the call that ended it returns; the [commit]
// cases hold that worker instead (m6b-commit-off-thread).

#include <catch2/catch_test_macros.hpp>
#include <catch2/generators/catch_generators.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <future>
#include <limits>
#include <memory>
#include <optional>
#include <random>
#include <set>
#include <span>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/engine/offline.hpp"
#include "siann/engine_app/engine_host.hpp"
#include "siann/hash/json.hpp"
#include "siann/host/fake_midi_device.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/media/midi_take_file.hpp"
#include "siann/media/peaks.hpp"
#include "siann/media/wav_file_reader.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/protocol/bounce_port.hpp"
#include "siann/protocol/plugin_port.hpp"
#include "siann/protocol/record_port.hpp"
#include "siann/protocol/transport_port.hpp"
#include "siann/realtime/midi_capture.hpp"
#include "siann/realtime/recorder.hpp"
#include "siann/rt/realtime_thread.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"
#include "siann/session/takes.hpp"
#include "siann/time/tempo_map.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using engine_app::EngineHost;
using engine_app::EngineHostOptions;
using host::ManualAudioDevice;
using protocol::TransportPortError;

namespace {

namespace fs = std::filesystem;

constexpr int kBlock = 256;
constexpr std::int64_t kImpulseAt = 10'000;
// Loopback needs at least one buffer of round trip (as FakeAudioDevice).
constexpr int kInputLatency = 128;
constexpr int kOutputLatency = 256;

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-rec-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

command::Command cmd(const std::string& json) {
    return command::Command::fromJson(json::parse(json));
}

std::string addTrack(const std::string& id, int channels) {
    return R"({"op":"track.add","trackId":")" + id + R"(","name":")" + id + R"(","channels":)" +
           std::to_string(channels) + "}";
}

std::string setMonitor(const std::string& id, const std::string& mode) {
    return R"({"op":"track.set_monitor","trackId":")" + id + R"(","monitor":")" + mode + R"("})";
}

std::string setInput(const std::string& id, int port, int channels) {
    return R"({"op":"track.set_input","trackId":")" + id + R"(","input":{"port":)" + std::to_string(port) +
           R"(,"channels":)" + std::to_string(channels) + "}}";
}

// A source track playing a one-sample impulse at kImpulseAt, a mono and a stereo
// track to record on, and one track with no input.
struct RecordFixture {
    TempDir dir;
    session::Session session;

    RecordFixture()
        : session(session::Session::create(dir.path() / "Rec.siann", model::Document::create("Rec", 48'000), "test",
                                           "t0")) {
        media::AudioBuffer impulse;
        impulse.info = media::AudioInfo{1, 48'000, 100};
        impulse.samples.assign(100, 0.0f);
        impulse.samples[0] = 1.0f;
        const fs::path file = dir.path() / "impulse.wav";
        io::writeFileAtomic(file, media::encodeWavFloat32(impulse));
        session::importMedia(session, file, "med_imp", "test", "t");
        exec(addTrack("trk_src", 1));
        exec(R"({"op":"clip.place","clipId":"clp_imp","trackId":"trk_src","mediaId":"med_imp","position":{"domain":"audio","value":")" +
             std::to_string(kImpulseAt) + R"("},"sourceStart":"0","length":"100"})");
        exec(addTrack("trk_mono", 1));
        exec(setInput("trk_mono", 0, 1));
        exec(addTrack("trk_st", 2));
        exec(setInput("trk_st", 0, 2));
        exec(addTrack("trk_dry", 1));
    }

    void exec(const std::string& json) { session.commit({cmd(json)}, "test", "t"); }
    const model::Document& doc() const { return session.history().head().document; }
};

ManualAudioDevice::Options loopback(std::int64_t fixedRate = 0) {
    ManualAudioDevice::Options options;
    options.loopback = true;
    options.inputLatencyFrames = kInputLatency;
    options.outputLatencyFrames = kOutputLatency;
    options.fixedSampleRate = fixedRate;
    return options;
}

std::vector<protocol::DeviceDescription> listed() {
    protocol::DeviceDescription manual{"manual", "test", "manual", false, false};
    manual.inputChannels = 2;
    manual.outputChannels = 2;
    protocol::DeviceDescription other{"other", "test", "other", false, false};
    other.inputChannels = 2;
    other.outputChannels = 2;
    protocol::DeviceDescription mic{"mic", "test", "mic", false, false};
    mic.inputChannels = 1;
    mic.outputChannels = 0;
    protocol::DeviceDescription foreign{"elsewhere/in", "elsewhere", "in", false, false};
    foreign.inputChannels = 2;
    foreign.outputChannels = 0;
    return {manual, other, mic, foreign};
}

// What record.recover_take did with a take.
struct Recovered {
    const command::Revision* revision = nullptr;
    bool trashed = false;
};

// record.recover_take as the protocol server runs it: its check, the preparation
// its jobs worker does, and the commit on the command thread.
Recovered recoverOn(EngineHost& host, const fs::path& bundle, const std::string& takeId, bool accept,
                    const std::optional<std::string>& trackId = std::nullopt) {
    if (!accept) {
        host.discardPending(takeId);
        return {nullptr, true};
    }
    if (const command::Revision* committed = host.checkRecover(takeId, trackId)) {
        return {committed, false};
    }
    const command::Revision* revision =
        &host.commitRecovered(session::prepareTake(bundle, takeId), trackId, "user", "t");
    host.auditionPort()->mainCommitted();
    return {revision, false};
}

struct RecordRig {
    RecordFixture fixture;
    ManualAudioDevice* device = nullptr;
    std::vector<ManualAudioDevice*> made;
    std::unique_ptr<EngineHost> host;
    std::int64_t fixedRate = 0;
    int maxInputs = -1;  // the input channels the devices it makes open at most
    int inputLatency = kInputLatency;  // of the devices it makes
    // m5c-engine-device-config: the devices it makes report one buffer of latency
    // each way, and refuse a rate or a size `details` does not list.
    bool latencyFollowsBuffer = false;
    std::optional<host::AudioDeviceDetails> details;

    explicit RecordRig(const std::function<void(EngineHostOptions&)>& adjust = {}, std::int64_t rate = 0)
        : fixedRate(rate) {
        auto first = std::make_unique<ManualAudioDevice>(loopback(fixedRate));
        device = first.get();
        EngineHostOptions options;
        options.device = std::move(first);
        options.deviceId = "manual";
        options.bufferFrames = kBlock;
        options.playback.maxBlockFrames = kBlock;
        options.playback.fadeFrames = kBlock;
        options.playback.ringFrames = 8'192;
        options.playback.butler = realtime::Butler::Options{2'048, 512, std::chrono::microseconds(200)};
        options.playback.butlerThread = false;
        options.playback.capture.recorder.writerThread = false;  // the host's tick drains
        options.playback.capture.recorder.checkpointInterval = std::chrono::milliseconds(0);
        options.playback.capture.recorder.flushThread = false;  // and flushes: durableFrames moves in the tick
        options.listDevices = listed;
        options.deviceFactory = [this](const std::string&) -> std::unique_ptr<host::AudioDevice> {
            ManualAudioDevice::Options deviceOptions = loopback(fixedRate);
            deviceOptions.maxInputChannels = maxInputs;
            deviceOptions.inputLatencyFrames = inputLatency;
            // m5c-engine-device-config.
            deviceOptions.latencyFollowsBuffer = latencyFollowsBuffer;
            deviceOptions.details = details;
            deviceOptions.enforceDetails = details.has_value();
            auto one = std::make_unique<ManualAudioDevice>(deviceOptions);
            made.push_back(one.get());
            return one;
        };
        options.timestamp = [] { return std::string("2026-11-14T00:00:00Z"); };
        options.takeWorker = [](std::function<void()> work) { work(); };
        if (adjust) {
            adjust(options);
        }
        host = std::make_unique<EngineHost>(fixture.session, std::move(options));
    }

    // Selects the manual device with its own input and pumps that one from now on.
    void openInput() {
        host->selectDeviceWithInput("manual", std::string("manual"));
        device = made.back();
        frames = 0;
    }

    playback::PlaybackEngine& engine() { return host->playback(); }

    void service() {
        host->tick();
        engine().butler().runOnce();
        host->tick();
    }

    void settle() {
        for (int i = 0; i < 1'000 && engine().transport().pendingLocate(); ++i) {
            service();
        }
        REQUIRE_FALSE(engine().transport().pendingLocate());
    }

    void pump(int blocks, std::vector<float>* capture = nullptr) {
        for (int b = 0; b < blocks; ++b) {
            device->pump(1, capture);
            frames += kBlock;
            service();
        }
    }

    void pumpUntil(std::int64_t position, int limit = 10'000) {
        for (int i = 0; i < limit && host->transportState().position < position; ++i) {
            pump(1);
        }
        REQUIRE(host->transportState().position >= position);
    }

    // A commit made on the session directly, heard as the server's would be.
    void exec(const std::string& json) {
        fixture.exec(json);
        host->auditionPort()->mainCommitted();
        service();
    }

    Recovered recover(const std::string& takeId, bool accept,
                      const std::optional<std::string>& trackId = std::nullopt) {
        return recoverOn(*host, fixture.session.bundlePath(), takeId, accept, trackId);
    }

    std::size_t revisions() const { return fixture.session.history().revisions().size(); }

    // Device frames pumped on `device` since openInput() (an input generator's frame).
    std::int64_t frames = 0;
};

std::string codeOf(const std::function<void()>& call) {
    try {
        call();
    } catch (const TransportPortError& error) {
        return error.code();
    } catch (const session::SessionError& error) {
        return error.code();
    } catch (const command::CommandError& error) {
        return error.code();
    }
    return "none";
}

media::AudioBuffer readMedia(const RecordRig& rig, const model::Media& media) {
    std::ifstream in(session::mediaPath(rig.fixture.session.bundlePath(), media.contentHash), std::ios::binary);
    return media::decodeWav(std::string(std::istreambuf_iterator<char>(in), {}));
}

// Where the loudest sample of channel `channel` of a committed take lands on the
// timeline: the clip's position plus the sample's index in its media.
std::int64_t impulsePlacement(const RecordRig& rig, const std::string& takeId, int channel = 0) {
    const model::Document& doc = rig.fixture.doc();
    const model::Clip* clip = doc.clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    const model::Media* media = doc.media(clip->mediaId);
    REQUIRE(media != nullptr);
    const media::AudioBuffer audio = readMedia(rig, *media);
    std::int64_t best = -1;
    float peak = 0.0f;
    for (std::int64_t i = 0; i < audio.info.frames; ++i) {
        const float v = std::abs(audio.samples[static_cast<std::size_t>(i * audio.info.channels + channel)]);
        if (v > peak) {
            peak = v;
            best = i;
        }
    }
    REQUIRE(best >= 0);
    REQUIRE(peak > 0.1f);
    return clip->position.value + best;
}

std::vector<std::string> opsOf(const command::Revision& revision) {
    std::vector<std::string> ops;
    for (const command::Command& c : revision.commands) {
        ops.emplace_back(c.op());
    }
    std::sort(ops.begin(), ops.end());
    return ops;
}

}  // namespace

TEST_CASE("engine.devices carries channel counts and select_device opens an input", "[engine][record][input]") {
    RecordRig rig;
    const std::vector<protocol::DeviceDescription> devices = rig.host->devices();
    REQUIRE(devices.size() == 4);
    CHECK(devices[0].current);
    CHECK(devices[0].inputChannels == std::optional<int>(2));
    CHECK(devices[0].outputChannels == std::optional<int>(2));
    CHECK(devices[2].outputChannels == std::optional<int>(0));

    // Launched without an input: no input, and recording answers no_input.
    REQUIRE(rig.host->status().device.has_value());
    CHECK_FALSE(rig.host->status().device->input.has_value());
    CHECK(codeOf([&] { rig.host->arm("trk_mono", true); }) == "no_input");
    CHECK(codeOf([&] { rig.host->record(true); }) == "no_input");
    // Playback is unaffected.
    CHECK(rig.host->play().playing);
    rig.settle();
    rig.pump(4);
    CHECK(rig.host->transportState().position == 4 * kBlock);
    CHECK_FALSE(rig.host->locate(48'000).recording);
    rig.host->stop();

    const protocol::DeviceInfo opened = rig.host->selectDeviceWithInput("manual", std::string("manual"));
    REQUIRE(opened.input.has_value());
    CHECK(opened.input->id == "manual");
    CHECK(opened.input->channels == 2);
    CHECK(opened.input->latencyFrames == kInputLatency);
    rig.device = rig.made.back();
    const protocol::EngineStatus status = rig.host->status();
    REQUIRE(status.device.has_value());
    REQUIRE(status.device->input.has_value());
    CHECK(status.device->input->channels == 2);
    CHECK_FALSE(status.recording);
    CHECK(status.armed.empty());

    CHECK(codeOf([&] { rig.host->selectDeviceWithInput("manual", std::string("nope")); }) == "not_found");
    CHECK(codeOf([&] { rig.host->selectDeviceWithInput("manual", std::string("elsewhere/in")); }) ==
          "invalid_params");
    CHECK(codeOf([&] { rig.host->selectDeviceWithInput("mic", std::nullopt); }) == "not_found");  // no outputs
    CHECK(rig.host->status().device->input.has_value());  // the refusals changed nothing

    // Without inputId the input closes.
    rig.host->selectDeviceWithInput("manual", std::nullopt);
    rig.device = rig.made.back();
    CHECK_FALSE(rig.host->status().device->input.has_value());
}

TEST_CASE("arming needs an input that covers the track's, and follows the document", "[engine][record][arm]") {
    RecordRig rig;
    rig.openInput();
    CHECK(codeOf([&] { rig.host->arm("trk_dry", true); }) == "no_input");  // no input on the track
    CHECK(codeOf([&] { rig.host->arm("trk_missing", true); }) == "not_found");
    rig.exec(R"({"op":"track.add","trackId":"trk_keys","name":"Keys","channels":2,"kind":"instrument"})");
    CHECK(codeOf([&] { rig.host->arm("trk_keys", true); }) == "no_input");  // no midiInput
    rig.exec(setInput("trk_dry", 1, 2));  // channels 1 and 2 of a two-channel input
    CHECK(codeOf([&] { rig.host->arm("trk_dry", true); }) == "no_input");
    // The document allows a port up to INT32_MAX: port + channels must not overflow.
    for (const int port : {INT32_MAX, INT32_MAX - 1}) {
        INFO(port);
        rig.exec(setInput("trk_dry", port, 2));
        CHECK(codeOf([&] { rig.host->arm("trk_dry", true); }) == "no_input");
        rig.exec(setInput("trk_dry", port, 1));
        CHECK(codeOf([&] { rig.host->arm("trk_dry", true); }) == "no_input");
    }
    CHECK(rig.host->status().armed.empty());

    const protocol::RecordState armed = rig.host->arm("trk_mono", true);
    CHECK(armed.armed == std::vector<std::string>{"trk_mono"});
    CHECK_FALSE(armed.recording);
    CHECK(rig.host->status().armed == std::vector<std::string>{"trk_mono"});
    CHECK(rig.host->transportState().armed == std::vector<std::string>{"trk_mono"});
    CHECK(rig.host->arm("trk_mono", true).armed.size() == 1);  // idempotent
    rig.host->arm("trk_st", true);
    CHECK(rig.host->recordState().armed == std::vector<std::string>{"trk_mono", "trk_st"});

    // Kept across a selection whose input still covers the channels.
    rig.openInput();
    CHECK(rig.host->recordState().armed == std::vector<std::string>{"trk_mono", "trk_st"});
    // Cleared by a selection without an input.
    rig.host->selectDeviceWithInput("manual", std::nullopt);
    rig.device = rig.made.back();
    CHECK(rig.host->recordState().armed.empty());

    // Removing the track disarms it.
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->arm("trk_st", true);
    rig.exec(R"({"op":"track.remove","trackId":"trk_st"})");
    CHECK(rig.host->recordState().armed == std::vector<std::string>{"trk_mono"});
    // An undo that takes the input away disarms too.
    rig.exec(addTrack("trk_new", 1));
    rig.exec(setInput("trk_new", 1, 1));
    rig.host->arm("trk_new", true);
    rig.fixture.session.undo("test", "t");
    rig.host->auditionPort()->mainCommitted();
    rig.service();
    CHECK(rig.host->recordState().armed == std::vector<std::string>{"trk_mono"});
    rig.host->arm("trk_mono", false);
    CHECK(rig.host->recordState().armed.empty());
    CHECK(rig.host->arm("trk_mono", false).armed.empty());  // disarming twice is a no-op
}

TEST_CASE("transport.record needs an armed track, starts at the playhead and stop commits one revision",
          "[engine][record]") {
    const std::uint64_t violations = rt::allocationViolations();
    RecordRig rig;
    rig.openInput();
    CHECK(codeOf([&] { rig.host->record(true); }) == "nothing_armed");
    rig.host->arm("trk_mono", true);
    rig.host->locate(48'000);
    rig.settle();

    const std::size_t before = rig.revisions();
    const protocol::TransportState started = rig.host->record(true);
    CHECK(started.recording);
    CHECK(started.playing);
    CHECK(rig.host->record(true).recording);  // a no-op while recording
    CHECK(codeOf([&] { rig.host->arm("trk_st", true); }) == "invalid_state");
    rig.settle();
    rig.pump(10);
    const protocol::RecordState during = rig.host->recordState();
    CHECK(during.recording);
    REQUIRE(during.takes.size() == 1);
    CHECK(during.takes[0].trackId == "trk_mono");
    CHECK(during.takes[0].startFrame == std::optional<std::int64_t>(48'000 - (kInputLatency + kOutputLatency)));
    CHECK(during.takes[0].durableFrames > 0);
    CHECK_FALSE(during.takes[0].endedBy.has_value());
    CHECK(rig.revisions() == before);  // nothing committed while recording

    const protocol::TransportState ended = rig.host->record(false);
    CHECK_FALSE(ended.recording);
    CHECK(ended.playing);  // playback continues
    CHECK(rig.revisions() == before + 1);
    const command::Revision& revision = rig.fixture.session.history().head();
    CHECK(opsOf(revision) == std::vector<std::string>{"clip.place", "media.add"});
    const std::string takeId = during.takes[0].takeId;
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->trackId == "trk_mono");
    CHECK(clip->position.value == 48'000 - (kInputLatency + kOutputLatency));
    CHECK(rig.host->recordState().takes[0].endedBy == std::optional<std::string>("stop"));
    CHECK(session::pendingTakes(rig.fixture.session.bundlePath()).empty());
    CHECK(rig.host->record(false).playing);  // nothing recording: a no-op
    CHECK(rig.revisions() == before + 1);

    // A second recording, ended by transport.stop: one more revision, and stopped.
    rig.host->record(true);
    rig.settle();
    rig.pump(6);
    const protocol::TransportState stopped = rig.host->stop();
    CHECK_FALSE(stopped.playing);
    CHECK_FALSE(stopped.recording);
    CHECK(rig.revisions() == before + 2);
    CHECK(opsOf(rig.fixture.session.history().head()) == std::vector<std::string>{"clip.place", "media.add"});
    CHECK(rt::allocationViolations() == violations);

    // Undo removes the clip and the media reference and deletes no file.
    const model::Media* media = rig.fixture.doc().media(rig.fixture.doc().clip("clp_" + rig.host->recordState().takes[0].takeId)->mediaId);
    REQUIRE(media != nullptr);
    const fs::path file = session::mediaPath(rig.fixture.session.bundlePath(), media->contentHash);
    rig.fixture.session.undo("test", "t");
    CHECK(fs::exists(file));
}

TEST_CASE("a recorded impulse lands within one sample of where it was played", "[engine][record][latency]") {
    SECTION("mono") {
        RecordRig rig;
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        rig.pumpUntil(kImpulseAt + 4'000);
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        rig.host->record(false);
        CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
    }
    SECTION("stereo") {
        RecordRig rig;
        rig.openInput();
        rig.host->arm("trk_st", true);
        rig.host->record(true);
        rig.settle();
        rig.pumpUntil(kImpulseAt + 4'000);
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        rig.host->stop();
        CHECK(std::llabs(impulsePlacement(rig, takeId, 0) - kImpulseAt) <= 1);
        CHECK(std::llabs(impulsePlacement(rig, takeId, 1) - kImpulseAt) <= 1);
    }
    SECTION("through device-side SRC") {
        RecordRig rig({}, 44'100);
        rig.openInput();
        CHECK(rig.engine().resampling().active);
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        rig.pumpUntil(kImpulseAt + 8'000);
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        rig.host->record(false);
        CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
    }
}

// m5b-engine-monitoring: the latency model's formula is the same in every mode.
// The recorded track monitors its own input below unity (loopback plus
// monitoring is a decaying echo train), so its loudest sample is the impulse.
TEST_CASE("a take recorded while monitoring lands within one sample in every mode",
          "[engine][record][latency][monitor]") {
    const std::string mode = GENERATE(std::string("off"), std::string("auto"), std::string("input"));
    INFO("monitor " << mode);
    RecordRig rig;
    rig.openInput();
    rig.exec(setMonitor("trk_mono", mode));
    rig.exec(R"({"op":"track.set_gain","trackId":"trk_mono","gainMilliDb":-12000})");
    rig.host->arm("trk_mono", true);
    rig.host->record(true);
    rig.settle();
    rig.pumpUntil(kImpulseAt + 4'000);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.host->record(false);
    CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
}

TEST_CASE("engine.status reports the monitored round trip, null without an input", "[engine][monitor][latency]") {
    SECTION("the device terms, and nothing without an input") {
        RecordRig rig;
        REQUIRE(rig.host->status().device.has_value());
        CHECK_FALSE(rig.host->status().monitorRoundTripFrames.has_value());
        rig.openInput();
        CHECK(rig.host->status().monitorRoundTripFrames == std::optional<std::int64_t>(kInputLatency + kOutputLatency));
        rig.exec(setMonitor("trk_mono", "input"));
        CHECK(rig.host->status().monitorRoundTripFrames == std::optional<std::int64_t>(kInputLatency + kOutputLatency));
    }
    SECTION("plus the SRC terms through device-side SRC") {
        RecordRig rig({}, 44'100);
        rig.openInput();
        rig.exec(setMonitor("trk_mono", "input"));
        const realtime::LatencyReport report = rig.engine().driver().latency();
        CHECK(report.srcMonitorFifoFrames > 0);
        CHECK(rig.host->status().monitorRoundTripFrames ==
              std::optional<std::int64_t>(report.inputLatencyFrames + report.outputLatencyFrames +
                                          report.srcOutputLatencyFrames +
                                          report.srcMonitorFifoFrames));
    }
}

// Closes follow-up "Before M6a: fader gestures" 4: a stopped engine meters a
// monitored input.
TEST_CASE("a monitored track's meter shows its input while the transport is stopped", "[engine][monitor][meter]") {
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator([](int, std::int64_t) { return 0.5f; });
    rig.pump(4);
    CHECK_FALSE(rig.engine().dispatcher().meter("track:trk_mono").has_value());  // off: no graph runs
    rig.exec(setMonitor("trk_mono", "input"));
    rig.pump(8);
    CHECK_FALSE(rig.host->transportState().playing);
    const auto meter = rig.engine().dispatcher().meter("track:trk_mono");
    REQUIRE(meter.has_value());
    CHECK(meter->reading.peak[0] > 0.3f);  // 0.5 at the mono strip's centre pan
    CHECK(rig.host->transportState().position == 0);
}

TEST_CASE("auto monitoring follows arming: the input while stopped and armed", "[engine][monitor]") {
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator([](int, std::int64_t) { return 0.5f; });
    rig.exec(setMonitor("trk_mono", "auto"));
    rig.pump(8);
    auto meter = rig.engine().dispatcher().meter("track:trk_mono");
    REQUIRE(meter.has_value());
    CHECK(meter->reading.peak[0] == 0.0f);  // unarmed
    rig.host->arm("trk_mono", true);
    rig.pump(8);
    meter = rig.engine().dispatcher().meter("track:trk_mono");
    REQUIRE(meter.has_value());
    CHECK(meter->reading.peak[0] > 0.3f);
    rig.host->arm("trk_mono", false);
    rig.pump(8);
    CHECK(rig.engine().dispatcher().meter("track:trk_mono")->reading.peak[0] == 0.0f);
}

TEST_CASE("two armed tracks commit one revision with a media.add and a clip.place each", "[engine][record]") {
    RecordRig rig;
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->arm("trk_st", true);
    const std::size_t before = rig.revisions();
    rig.host->record(true);
    rig.settle();
    rig.pump(8);
    const protocol::RecordState during = rig.host->recordState();
    REQUIRE(during.takes.size() == 2);
    rig.host->record(false);
    CHECK(rig.revisions() == before + 1);
    CHECK(opsOf(rig.fixture.session.history().head()) ==
          std::vector<std::string>{"clip.place", "clip.place", "media.add", "media.add"});
    for (const protocol::RecordTakeState& take : during.takes) {
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + take.takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->trackId == take.trackId);
        const model::Media* media = rig.fixture.doc().media(clip->mediaId);
        REQUIRE(media != nullptr);
        CHECK(media->channels == (take.trackId == "trk_st" ? 2 : 1));
    }
}

TEST_CASE("an early end is named and what was captured is still committed", "[engine][record][early]") {
    SECTION("overflow: the take ends, the recording goes on") {
        RecordRig rig([](EngineHostOptions& options) { options.playback.capture.recorder.ringFrames = kBlock; });
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        const std::size_t before = rig.revisions();
        rig.device->pump(3);  // nothing drains between these: the second block does not fit
        rig.service();
        const protocol::RecordState during = rig.host->recordState();
        CHECK(during.recording);
        REQUIRE(during.takes.size() == 2);
        CHECK(during.takes[0].endedBy == std::optional<std::string>("overflow"));
        CHECK(during.takes[0].overflows > 0);
        CHECK_FALSE(during.takes[1].endedBy.has_value());
        CHECK(rig.revisions() == before);
        rig.host->record(false);
        const protocol::RecordState ended = rig.host->recordState();
        CHECK(ended.takes[0].endedBy == std::optional<std::string>("overflow"));
        CHECK(rig.revisions() == before + 1);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + ended.takes[0].takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->length == kBlock);
    }
    SECTION("device") {
        RecordRig rig;
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        rig.pump(5);
        const std::size_t before = rig.revisions();
        rig.device->reportLost();
        rig.service();
        const protocol::RecordState ended = rig.host->recordState();
        CHECK_FALSE(ended.recording);
        CHECK(ended.takes[0].endedBy == std::optional<std::string>("device"));
        CHECK(rig.revisions() == before + 1);
        CHECK(rig.fixture.doc().clip("clp_" + ended.takes[0].takeId) != nullptr);
        CHECK_FALSE(rig.host->status().device.has_value());
    }
    SECTION("disk") {
        struct FullDisk final : realtime::TakeWriter {
            FullDisk(const fs::path& file, int channels, std::int64_t rate) : inner(file, channels, rate) {}
            void append(const host::AudioBufferView& source, int frames) override {
                if (inner.frames() + frames > 2 * kBlock) {
                    throw std::runtime_error("no space left on the device");
                }
                inner.append(source, frames);
            }
            std::int64_t checkpoint() override { return inner.writeHeader(); }
            void flush() override { inner.sync(); }
            void close() override { inner.close(); }
            std::int64_t frames() const noexcept override { return inner.frames(); }
            media::WavStreamWriter inner;
        };
        RecordRig rig([](EngineHostOptions& options) {
            options.playback.capture.recorder.writerFactory = [](const fs::path& file, int channels, std::int64_t rate) {
                return std::make_unique<FullDisk>(file, channels, rate);
            };
        });
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        const std::size_t before = rig.revisions();
        rig.pump(6);
        const protocol::RecordState ended = rig.host->recordState();
        CHECK_FALSE(ended.recording);
        CHECK(ended.takes[0].endedBy == std::optional<std::string>("disk"));
        CHECK(rig.revisions() == before + 1);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + ended.takes[0].takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->length == 2 * kBlock);
    }
}


TEST_CASE("shutdown during a recording leaves its takes pending", "[engine][record][shutdown]") {
    RecordRig rig;
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->record(true);
    rig.settle();
    rig.pump(4);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    const std::size_t before = rig.revisions();
    rig.host->shutdown();
    CHECK(rig.revisions() == before);
    const std::vector<session::TakeManifest> pending = session::pendingTakes(rig.fixture.session.bundlePath());
    REQUIRE(pending.size() == 1);
    CHECK(pending[0].takeId == takeId);
    CHECK(pending[0].startPosition.has_value());
}

TEST_CASE("record.recover_take commits or trashes a pending take, idempotently", "[engine][record][recover]") {
    RecordRig rig;
    // Two takes a crash left behind.
    for (const std::string id : {"take_keep", "take_drop"}) {
        session::TakeManifest m;
        m.takeId = id;
        m.trackId = "trk_mono";
        m.channels = 1;
        m.sampleRate = 48'000;
        m.recordOffset = 96;
        const fs::path audio = session::beginTake(rig.fixture.session, m);
        session::markTakeStart(rig.fixture.session.bundlePath(), id, 1'000);
        media::WavStreamWriter writer(audio, 1, 48'000);
        std::vector<float> data(500, 0.25f);
        float* p[1] = {data.data()};
        writer.append(host::AudioBufferView{p, 1, 500}, 500);
        writer.close();
    }
    CHECK(rig.host->pendingTakes().size() == 2);
    const std::size_t before = rig.revisions();
    const Recovered kept = rig.recover("take_keep", true);
    REQUIRE(kept.revision != nullptr);
    CHECK(rig.revisions() == before + 1);
    CHECK(rig.fixture.doc().clip("clp_take_keep") != nullptr);
    const Recovered again = rig.recover("take_keep", true);
    REQUIRE(again.revision != nullptr);
    CHECK(again.revision->envelope.id == kept.revision->envelope.id);
    CHECK(rig.revisions() == before + 1);

    const Recovered dropped = rig.recover("take_drop", false);
    CHECK(dropped.trashed);
    CHECK(dropped.revision == nullptr);
    CHECK(rig.recover("take_drop", false).trashed);
    CHECK(fs::exists(rig.fixture.session.bundlePath() / "trash" / "take_drop.wav"));
    CHECK(rig.host->pendingTakes().empty());
    CHECK(codeOf([&] { rig.recover("take_none", true); }) == "take_not_found");
}

TEST_CASE("an armed track's input meter is read while stopped", "[engine][record][meters]") {
    RecordRig rig;
    rig.openInput();
    rig.host->arm("trk_mono", true);
    CHECK_FALSE(rig.host->inputMeter("trk_st").has_value());  // not armed
    rig.device->setInputGenerator([](int, std::int64_t) { return 0.5f; });
    rig.pump(3);
    const std::optional<graph::MeterReading> reading = rig.host->inputMeter("trk_mono");
    REQUIRE(reading.has_value());
    REQUIRE(reading->channels == 1);
    CHECK(reading->peak[0] == 0.5f);
}

TEST_CASE("an input reports the channels the device opened, and none opened is no input",
          "[engine][record][input]") {
    // A listing that does not count inputs (as a JUCE build's): the host asks for
    // up to 32, and the device opens the ones it has.
    RecordRig rig([](EngineHostOptions& options) {
        options.listDevices = [] {
            std::vector<protocol::DeviceDescription> out = listed();
            protocol::DeviceDescription unsaid{"unsaid", "test", "unsaid", false, false};
            unsaid.outputChannels = 2;
            out.push_back(unsaid);
            return out;
        };
    });

    SECTION("an output-only device named as its own input opens no input") {
        rig.maxInputs = 0;
        const protocol::DeviceInfo opened = rig.host->selectDeviceWithInput("unsaid", std::string("unsaid"));
        rig.device = rig.made.back();
        CHECK_FALSE(opened.input.has_value());
        REQUIRE(rig.host->status().device.has_value());
        CHECK_FALSE(rig.host->status().device->input.has_value());
        CHECK(rig.host->devices().back().inputChannels == std::optional<int>(0));
        CHECK(codeOf([&] { rig.host->arm("trk_mono", true); }) == "no_input");
        CHECK(codeOf([&] { rig.host->record(true); }) == "no_input");
        CHECK(rig.host->recordState().armed.empty());
        // Playback is unaffected.
        CHECK(rig.host->play().playing);
        rig.settle();
        rig.pump(2);
        CHECK(rig.host->transportState().position == 2 * kBlock);
    }
    SECTION("a device with one input opens one, whatever was asked") {
        rig.maxInputs = 1;
        const protocol::DeviceInfo opened = rig.host->selectDeviceWithInput("unsaid", std::string("unsaid"));
        rig.device = rig.made.back();
        REQUIRE(opened.input.has_value());
        CHECK(opened.input->channels == 1);
        CHECK(rig.host->status().device->input->channels == 1);
        CHECK(rig.host->devices().back().inputChannels == std::optional<int>(1));
        CHECK(codeOf([&] { rig.host->arm("trk_st", true); }) == "no_input");  // needs two
        CHECK(rig.host->arm("trk_mono", true).armed == std::vector<std::string>{"trk_mono"});
    }
}

TEST_CASE("a take recorded through a latent insert on the monitored path lands where it was played",
          "[engine][record][latency][plugin]") {
    // m5b-engine-monitoring: in every mode, the recorded track monitoring itself
    // below unity while the latent insert sits on another track.
    const std::string mode = GENERATE(std::string("off"), std::string("auto"), std::string("input"));
    INFO("monitor " << mode);
    RecordRig rig([](EngineHostOptions& options) {
        options.pluginDirs = {fs::path(SIANN_TEST_PLUGIN_CLAP).parent_path().string()};
    });
    rig.openInput();
    // siann_test_plugin reports 64 frames of latency: the impulse's track, and so
    // the master the performer hears, plays 64 frames late.
    REQUIRE(rig.host->approve("clap", SIANN_TEST_PLUGIN_CLAP, true).approved);
    protocol::PluginInstantiateRequest request;
    request.slotId = "slt_1";
    request.trackId = "trk_src";
    request.index = 0;
    request.descriptor = protocol::PluginDescriptorInfo{"clap", "", "", SIANN_TEST_PLUGIN_CLAP};
    const protocol::PluginInstantiateResult loaded = rig.host->instantiate(request);
    REQUIRE(loaded.latencyFrames == 64);
    json::Object descriptor{{"format", json::Value(loaded.descriptor.format)},
                            {"uid", json::Value(loaded.descriptor.uid)},
                            {"name", json::Value(loaded.descriptor.name)},
                            {"path", json::Value(loaded.descriptor.path)}};
    const json::Value insert(json::Object{{"op", json::Value("plugin.insert")},
                                          {"trackId", json::Value("trk_src")},
                                          {"index", json::Value(0)},
                                          {"slotId", json::Value("slt_1")},
                                          {"descriptor", json::Value(std::move(descriptor))},
                                          {"stateBlob", json::Value(nullptr)}});
    rig.fixture.session.commit({command::Command::fromJson(insert)}, "test", "t");
    rig.host->settle(*rig.fixture.doc().pluginSlot("slt_1"), true);
    rig.host->auditionPort()->mainCommitted();
    for (int i = 0; i < 200; ++i) {
        rig.pump(1);
        const graph::PreparedGraph* live = rig.engine().driver().liveGraph();
        if (live != nullptr && live->totalLatency() == 64) {
            break;
        }
    }
    REQUIRE(rig.engine().driver().liveGraph() != nullptr);
    REQUIRE(rig.engine().driver().liveGraph()->totalLatency() == 64);
    rig.exec(setMonitor("trk_mono", mode));
    rig.exec(R"({"op":"track.set_gain","trackId":"trk_mono","gainMilliDb":-12000})");
    // The monitored round trip leaves the other track's insert out.
    CHECK(rig.host->status().monitorRoundTripFrames == std::optional<std::int64_t>(kInputLatency + kOutputLatency));

    rig.host->arm("trk_mono", true);
    rig.host->record(true);
    rig.settle();
    rig.pumpUntil(kImpulseAt + 4'000);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.host->record(false);
    CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
    rig.host->shutdown();
}

TEST_CASE("transport.locate while recording ends the take and commits it first", "[engine][record][locate]") {
    RecordRig rig;
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->record(true);
    rig.settle();
    rig.pumpUntil(kImpulseAt + 4'000);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    const std::size_t before = rig.revisions();

    const protocol::TransportState located = rig.host->locate(96'000);
    CHECK_FALSE(located.recording);
    CHECK(located.playing);  // playback goes on, from the new position
    CHECK(rig.revisions() == before + 1);
    const protocol::RecordState ended = rig.host->recordState();
    REQUIRE(ended.takes.size() == 1);
    CHECK(ended.takes[0].endedBy == std::optional<std::string>("stop"));
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    const std::int64_t length = clip->length;
    CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);

    // Nothing after the jump reaches the committed take.
    rig.settle();
    rig.pump(8);
    CHECK(rig.fixture.doc().clip("clp_" + takeId)->length == length);
    CHECK(rig.host->transportState().position >= 96'000);
    CHECK(rig.revisions() == before + 1);
    CHECK_FALSE(rig.engine().driver().captureActive());
}

TEST_CASE("the armed set follows a new head with no tick in between", "[engine][record][arm]") {
    // As the protocol server runs the requests of one pump: a commit on main, then
    // transport.record, with no host tick between them.
    SECTION("a removed track is no longer armed") {
        RecordRig rig;
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.fixture.exec(R"({"op":"track.remove","trackId":"trk_mono"})");
        CHECK(rig.host->transportState().armed.empty());
        CHECK(rig.host->status().armed.empty());
        CHECK(rig.host->recordState().armed.empty());
        CHECK(codeOf([&] { rig.host->record(true); }) == "nothing_armed");
        CHECK_FALSE(rig.host->transportState().recording);
    }
    SECTION("a cleared input is no longer armed") {
        RecordRig rig;
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.host->arm("trk_st", true);
        rig.fixture.exec(R"({"op":"track.set_input","trackId":"trk_mono","input":null})");
        CHECK(rig.host->transportState().armed == std::vector<std::string>{"trk_st"});
        const protocol::TransportState started = rig.host->record(true);
        CHECK(started.recording);
        CHECK(started.armed == std::vector<std::string>{"trk_st"});
        const protocol::RecordState during = rig.host->recordState();
        REQUIRE(during.takes.size() == 1);
        CHECK(during.takes[0].trackId == "trk_st");
        rig.host->stop();
    }
    SECTION("an input changed from mono to stereo records two channels") {
        RecordRig rig;
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.fixture.exec(setInput("trk_mono", 0, 2));
        rig.device->setInputGenerator([](int channel, std::int64_t) { return channel == 0 ? 0.25f : 0.5f; });
        rig.host->record(true);
        rig.settle();
        rig.pump(6);
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        rig.host->record(false);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
        REQUIRE(clip != nullptr);
        const model::Media* media = rig.fixture.doc().media(clip->mediaId);
        REQUIRE(media != nullptr);
        CHECK(media->channels == 2);
        const media::AudioBuffer audio = readMedia(rig, *media);
        REQUIRE(audio.info.channels == 2);
        REQUIRE(audio.info.frames > 0);
        const std::size_t last = static_cast<std::size_t>(audio.info.frames - 1) * 2;
        CHECK(audio.samples[last] == 0.25f);
        CHECK(audio.samples[last + 1] == 0.5f);
    }
}

TEST_CASE("a device that opens fewer inputs than asked records and meters through device-side SRC",
          "[engine][record][input][src]") {
    // A listing that counts no inputs (as a JUCE build's): up to 32 are asked, the
    // device opens one, and it runs at 44.1 kHz under a 48 kHz session.
    RecordRig rig(
        [](EngineHostOptions& options) {
            options.listDevices = [] {
                std::vector<protocol::DeviceDescription> out = listed();
                protocol::DeviceDescription unsaid{"unsaid", "test", "unsaid", false, false};
                unsaid.outputChannels = 2;
                out.push_back(unsaid);
                return out;
            };
        },
        44'100);
    rig.maxInputs = 1;
    const protocol::DeviceInfo opened = rig.host->selectDeviceWithInput("unsaid", std::string("unsaid"));
    rig.device = rig.made.back();
    REQUIRE(opened.input.has_value());
    CHECK(opened.input->channels == 1);
    CHECK(rig.engine().resampling().active);
    rig.host->arm("trk_mono", true);

    rig.pump(4);  // stopped: the armed input is metered
    CHECK(rig.host->inputMeter("trk_mono").has_value());

    rig.host->record(true);
    rig.settle();
    rig.pumpUntil(kImpulseAt + 8'000);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    CHECK(rig.host->recordState().takes[0].durableFrames > 0);
    rig.host->record(false);
    CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
}

// ---- a recording's tracks while it runs (m5b-engine-record) -------------------
//
// While recording, a new head of main may not remove a track being recorded or
// change its input: command, plan apply, merge, undo and redo are all refused
// with track_recording, and nothing is committed. Other changes go through.

namespace {

// Starts recording trk_mono and trk_st, with some audio captured.
std::vector<protocol::RecordTakeState> startTwoTakes(RecordRig& rig) {
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->arm("trk_st", true);
    rig.host->record(true);
    rig.settle();
    rig.pump(8);
    std::vector<protocol::RecordTakeState> takes = rig.host->recordState().takes;
    REQUIRE(takes.size() == 2);
    return takes;
}

std::string takeOn(const std::vector<protocol::RecordTakeState>& takes, const std::string& trackId) {
    for (const protocol::RecordTakeState& take : takes) {
        if (take.trackId == trackId) {
            return take.takeId;
        }
    }
    FAIL("no take on " << trackId);
    return {};
}

}  // namespace

TEST_CASE("removing or re-routing a track being recorded is refused while recording", "[engine][record][guard]") {
    RecordRig rig;
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    const std::size_t before = rig.revisions();

    CHECK(codeOf([&] { rig.fixture.exec(R"({"op":"track.remove","trackId":"trk_st"})"); }) == "track_recording");
    CHECK(codeOf([&] { rig.fixture.exec(setInput("trk_mono", 1, 1)); }) == "track_recording");
    CHECK(codeOf([&] { rig.fixture.exec(R"({"op":"track.set_input","trackId":"trk_mono","input":null})"); }) ==
          "track_recording");
    CHECK(rig.revisions() == before);
    CHECK(rig.host->recordState().recording);

    // What leaves the recorded tracks and their inputs as they are goes through.
    // A block after each commit acknowledges its graph: two commits in a row with
    // no block between can outlast the driver's ack watchdog on a slow machine.
    rig.exec(R"({"op":"track.rename","trackId":"trk_mono","name":"Vox"})");
    rig.pump(1);
    rig.exec(R"({"op":"track.remove","trackId":"trk_dry"})");
    CHECK(rig.revisions() == before + 2);
    rig.pump(4);

    rig.host->record(false);
    CHECK(rig.revisions() == before + 3);
    for (const std::string trackId : {"trk_mono", "trk_st"}) {
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeOn(takes, trackId));
        REQUIRE(clip != nullptr);
        CHECK(clip->trackId == trackId);
    }
    CHECK(session::pendingTakes(rig.fixture.session.bundlePath()).empty());
    // Stopped, the track can go.
    rig.exec(R"({"op":"track.remove","trackId":"trk_st"})");
    CHECK(rig.fixture.doc().track("trk_st") == nullptr);
}

TEST_CASE("an undo or redo that would remove or re-route a track being recorded is refused",
          "[engine][record][guard]") {
    SECTION("undo of the track's own add") {
        RecordRig rig;
        rig.fixture.session.commit({cmd(addTrack("trk_new", 1)), cmd(setInput("trk_new", 1, 1))}, "test", "t");
        rig.host->auditionPort()->mainCommitted();
        rig.openInput();
        rig.host->arm("trk_new", true);
        rig.host->record(true);
        rig.settle();
        rig.pump(6);
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        const std::size_t before = rig.revisions();
        CHECK(codeOf([&] { rig.fixture.session.undo("test", "t"); }) == "track_recording");
        CHECK(rig.revisions() == before);
        CHECK(rig.fixture.doc().track("trk_new") != nullptr);
        rig.host->record(false);
        REQUIRE(rig.fixture.doc().clip("clp_" + takeId) != nullptr);
        CHECK(rig.fixture.doc().clip("clp_" + takeId)->trackId == "trk_new");
        // Stopped: undo takes the recording away, then the track.
        rig.fixture.session.undo("test", "t");
        rig.fixture.session.undo("test", "t");
        CHECK(rig.fixture.doc().track("trk_new") == nullptr);
    }
    SECTION("redo of an input change") {
        RecordRig rig;
        rig.exec(setInput("trk_mono", 0, 2));
        rig.fixture.session.undo("test", "t");  // back to {0, 1}
        rig.host->auditionPort()->mainCommitted();
        rig.openInput();
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        rig.pump(6);
        const std::size_t before = rig.revisions();
        CHECK(codeOf([&] { rig.fixture.session.redo("test", "t"); }) == "track_recording");
        CHECK(rig.revisions() == before);
        rig.host->stop();
        CHECK(rig.revisions() == before + 1);
        CHECK(rig.fixture.doc().track("trk_mono")->input == std::optional<model::TrackInput>(model::TrackInput{0, 1}));
    }
}

TEST_CASE("a track removed on a path that did not refuse it: the other takes commit, its take stays recoverable",
          "[engine][record][orphan]") {
    RecordRig rig;
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    const std::string monoTake = takeOn(takes, "trk_mono");
    const std::string orphan = takeOn(takes, "trk_st");
    // A path past the guard (none is known): the session's guard is taken away.
    rig.fixture.session.setHeadGuard({});
    rig.fixture.exec(R"({"op":"track.remove","trackId":"trk_st"})");
    rig.pump(4);
    const std::size_t before = rig.revisions();
    rig.host->record(false);

    CHECK(rig.revisions() == before + 1);
    CHECK(opsOf(rig.fixture.session.history().head()) == std::vector<std::string>{"clip.place", "media.add"});
    REQUIRE(rig.fixture.doc().clip("clp_" + monoTake) != nullptr);
    CHECK(rig.fixture.doc().clip("clp_" + orphan) == nullptr);
    const std::vector<protocol::PendingTake> pending = rig.host->pendingTakes();
    REQUIRE(pending.size() == 1);
    CHECK(pending[0].takeId == orphan);
    CHECK(pending[0].trackId == "trk_st");

    SECTION("recovered onto a new track when its own is gone and none is named") {
        const Recovered result = rig.recover(orphan, true);
        REQUIRE(result.revision != nullptr);
        const model::Track* track = rig.fixture.doc().track("trk_" + orphan);
        REQUIRE(track != nullptr);
        CHECK(track->channels == 2);
        CHECK(rig.fixture.doc().clip("clp_" + orphan)->trackId == "trk_" + orphan);
        CHECK(rig.host->pendingTakes().empty());
        // A repeat answers the same revision.
        CHECK(rig.recover(orphan, true).revision == result.revision);
    }
    SECTION("recovered onto a track the client names") {
        CHECK(codeOf([&] { rig.recover(orphan, true, std::string("trk_none")); }) ==
              "not_found");
        CHECK(rig.host->pendingTakes().size() == 1);
        const Recovered result =
            rig.recover(orphan, true, std::string("trk_dry"));
        REQUIRE(result.revision != nullptr);
        CHECK(rig.fixture.doc().clip("clp_" + orphan)->trackId == "trk_dry");
    }
    SECTION("trashed") {
        CHECK(rig.recover(orphan, false).trashed);
        CHECK(rig.host->pendingTakes().empty());
    }
}

// ---- punch, pre-roll and count-in (m5b-engine-punch-count-in) --------------------
//
// Spec, "Recording" (punch, pre-roll and count-in) and "Click". The punch range is
// the document's locators. With an input generator the device's input frame d is
// known for every captured sample: the transport starts at device frame `started`
// at playhead P, so stamp s is device frame started + s - P, and a take sample at
// timeline t has stamp t + recordOffset.

namespace {

constexpr std::int64_t kOffset = kInputLatency + kOutputLatency;  // the record offset, no latent insert
constexpr std::int64_t kBar = 96'000;                             // 120 BPM at 48 kHz

std::string setLocators(std::int64_t left, std::int64_t right) {
    return R"({"op":"session.set_locators","left":")" + std::to_string(left) + R"(","right":")" +
           std::to_string(right) + R"("})";
}

// Every device frame distinct and exact in float.
float ramp(int channel, std::int64_t frame) {
    const float v = static_cast<float>(frame % 65'536 + 1) / 65'536.0f;
    return channel == 0 ? v : -v;
}

// Pumps one block at a time until the playhead leaves `from`; returns the device
// frame the transport started at (mid-callback after a count-in).
std::int64_t pumpUntilStarted(RecordRig& rig, std::int64_t from, std::vector<float>* capture = nullptr,
                              int limit = 4'000) {
    for (int i = 0; i < limit; ++i) {
        rig.pump(1, capture);
        const std::int64_t position = rig.engine().driver().playhead();
        if (position != from) {
            return rig.frames - (position - from);
        }
    }
    FAIL("the transport never started");
    return -1;
}

// Pumps until the recording has ended on its own (the punch-out, on the host's tick).
void pumpUntilEnded(RecordRig& rig, std::vector<float>* capture = nullptr, int limit = 4'000) {
    for (int i = 0; i < limit && rig.host->recordState().recording; ++i) {
        rig.pump(1, capture);
    }
    REQUIRE_FALSE(rig.host->recordState().recording);
}

media::AudioBuffer takeAudio(const RecordRig& rig, const model::Clip& clip) {
    const model::Media* media = rig.fixture.doc().media(clip.mediaId);
    REQUIRE(media != nullptr);
    return readMedia(rig, *media);
}

}  // namespace

TEST_CASE("a take recorded with punch in and out holds exactly the frames between the locators",
          "[engine][record][punch]") {
    const std::uint64_t violations = rt::allocationViolations();
    SECTION("generated input, compared sample by sample") {
        constexpr std::int64_t kLeft = 30'011;
        constexpr std::int64_t kRight = 50'027;
        constexpr std::int64_t kFrom = 20'000;
        RecordRig rig;
        rig.openInput();
        rig.device->setInputGenerator(&ramp);
        rig.exec(setLocators(kLeft, kRight));
        const protocol::TransportState punched = rig.host->setPunch(true, true);
        CHECK(punched.punch == protocol::PunchState{true, true});
        rig.host->arm("trk_mono", true);
        rig.host->locate(kFrom);
        rig.settle();
        rig.pump(1);
        const std::size_t before = rig.revisions();

        CHECK(rig.host->record(true).recording);
        rig.settle();
        const std::int64_t started = pumpUntilStarted(rig, kFrom);
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        pumpUntilEnded(rig);

        // Ended by the punch-out as record(false) ends it: one revision, playback on.
        const protocol::RecordState ended = rig.host->recordState();
        REQUIRE(ended.takes.size() == 1);
        CHECK(ended.takes[0].endedBy == std::optional<std::string>("stop"));
        CHECK(rig.revisions() == before + 1);
        CHECK(rig.host->transportState().playing);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->position.value == kLeft);
        CHECK(clip->length == kRight - kLeft);
        const media::AudioBuffer audio = takeAudio(rig, *clip);
        REQUIRE(audio.info.frames == kRight - kLeft);
        for (std::int64_t j = 0; j < audio.info.frames; ++j) {
            const std::int64_t deviceFrame = started + (kLeft + kOffset + j) - kFrom;
            if (audio.samples[static_cast<std::size_t>(j)] != ramp(0, deviceFrame)) {
                FAIL("take sample " << j << " is not the input at device frame " << deviceFrame);
            }
        }
    }
    SECTION("a non-zero record offset through the loopback device") {
        // The impulse plays at kImpulseAt and comes back kOffset frames later.
        constexpr std::int64_t kLeft = 8'003;
        constexpr std::int64_t kRight = 12'005;
        RecordRig rig;
        rig.openInput();
        rig.exec(setLocators(kLeft, kRight));
        rig.host->setPunch(true, true);
        rig.host->arm("trk_mono", true);
        rig.host->record(true);
        rig.settle();
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        pumpUntilEnded(rig);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->position.value == kLeft);
        CHECK(clip->length == kRight - kLeft);
        CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
    }
    CHECK(rt::allocationViolations() == violations);
}

TEST_CASE("auto monitoring switches at the punch frames", "[engine][record][punch][monitor]") {
    constexpr std::int64_t kLeft = 30'011;
    constexpr std::int64_t kRight = 40'027;
    constexpr std::int64_t kFrom = 20'000;
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator(&ramp);
    rig.exec(setLocators(kLeft, kRight));
    rig.exec(setMonitor("trk_mono", "auto"));
    rig.host->setPunch(true, true);
    rig.host->arm("trk_mono", true);
    rig.host->locate(kFrom);
    rig.settle();
    rig.pump(1);
    rig.host->record(true);
    rig.settle();
    std::vector<float> out;
    const std::int64_t first = rig.frames;  // out[0] is this device frame
    const std::int64_t started = pumpUntilStarted(rig, kFrom, &out);
    pumpUntilEnded(rig, &out);
    rig.pump(4, &out);

    // The input crossfades in at the first captured frame and back out at the first
    // frame after the last, both inside a block.
    const std::int64_t switchIn = started + kLeft + kOffset - kFrom - first;
    const std::int64_t switchBack = started + kRight + kOffset - kFrom - first;
    REQUIRE((first + switchIn) % kBlock != 0);
    REQUIRE((first + switchBack) % kBlock != 0);
    REQUIRE(static_cast<std::int64_t>(out.size()) > switchBack + kBlock);
    const auto gainAt = [&](std::int64_t i) {
        return out[static_cast<std::size_t>(i)] / ramp(0, first + i);
    };
    const float full = gainAt((switchIn + switchBack) / 2);
    REQUIRE(full > 0.1f);
    const float fade = static_cast<float>(kBlock);  // options.playback.fadeFrames
    CHECK(out[static_cast<std::size_t>(switchIn - 1)] == 0.0f);
    CHECK(std::fabs(gainAt(switchIn) - full / fade) < 1e-4f);
    CHECK(std::fabs(gainAt(switchIn + 9) - full * 10.0f / fade) < 1e-4f);
    CHECK(std::fabs(gainAt(switchBack - 1) - full) < 1e-4f);
    CHECK(std::fabs(gainAt(switchBack) - full * (fade - 1.0f) / fade) < 1e-4f);
}

TEST_CASE("playback runs on after the punch-out and one revision is committed", "[engine][record][punch]") {
    constexpr std::int64_t kRight = 20'003;
    constexpr std::int64_t kFrom = 1'000;
    RecordRig rig;
    rig.openInput();
    rig.exec(setLocators(5'000, kRight));
    rig.host->setPunch(false, true);  // punch out only: capture starts at the playhead, as before
    rig.host->arm("trk_mono", true);
    rig.host->locate(kFrom);
    rig.settle();
    rig.pump(1);
    const std::size_t before = rig.revisions();
    rig.host->record(true);
    rig.settle();
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    pumpUntilEnded(rig);
    CHECK(rig.revisions() == before + 1);
    const std::int64_t at = rig.host->transportState().position;
    rig.pump(20);
    CHECK(rig.host->transportState().playing);
    CHECK(rig.host->transportState().position == at + 20 * kBlock);
    CHECK(rig.revisions() == before + 1);
    CHECK_FALSE(rig.engine().driver().captureActive());
    CHECK(rig.host->recordState().armed == std::vector<std::string>{"trk_mono"});
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == kFrom - kOffset);
    CHECK(clip->position.value + clip->length == kRight);
}

TEST_CASE("pre-roll starts bars before the record position, clamped at 0, and the take starts at the record position",
          "[engine][record][preroll]") {
    const auto [from, expectedStart] = GENERATE(std::pair<std::int64_t, std::int64_t>{100'000, 100'000 - kBar},
                                                std::pair<std::int64_t, std::int64_t>{50'000, 0});
    INFO("record position " << from);
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator(&ramp);
    CHECK(rig.host->setPreroll(true, 1).preroll == protocol::BarsState{true, 1});
    rig.host->arm("trk_mono", true);
    rig.host->locate(from);
    rig.settle();
    rig.pump(1);
    const protocol::TransportState started = rig.host->record(true);
    CHECK(started.recording);
    CHECK(started.position == expectedStart);
    rig.settle();
    const std::int64_t startFrame = pumpUntilStarted(rig, expectedStart);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.pumpUntil(from + 10'000);
    rig.host->record(false);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == from);
    const media::AudioBuffer audio = takeAudio(rig, *clip);
    REQUIRE(audio.info.frames > 0);
    // Its first sample is the input that landed at the record position.
    CHECK(audio.samples[0] == ramp(0, startFrame + (from + kOffset) - expectedStart));
}

TEST_CASE("a one-bar count-in then four bars gives a four-bar take that starts at the record position",
          "[engine][record][countin]") {
    constexpr std::int64_t kFrom = 48'000;
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator(&ramp);
    rig.exec(setLocators(kFrom, kFrom + 4 * kBar));
    rig.host->setPunch(false, true);
    CHECK(rig.host->setCountIn(true, 1).countIn == protocol::BarsState{true, 1});
    rig.host->arm("trk_mono", true);
    rig.host->locate(kFrom);
    rig.settle();
    rig.pump(1);
    const std::int64_t requested = rig.frames;
    rig.host->record(true);
    rig.settle();
    rig.pump(8);
    // Held at the record position: the start is on its way.
    CHECK(rig.engine().driver().countingIn());
    CHECK(rig.host->transportState().playing);
    CHECK(rig.host->transportState().position == kFrom);
    const std::int64_t started = pumpUntilStarted(rig, kFrom);
    // One bar of count-in from the callback the start reached the audio thread in.
    CHECK(started == requested + kBar);  // 120 BPM: four beats of exactly 24000 frames
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    pumpUntilEnded(rig);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == kFrom);
    CHECK(clip->length == 4 * kBar);
    const media::AudioBuffer audio = takeAudio(rig, *clip);
    CHECK(audio.samples[0] == ramp(0, started + kOffset));
}

TEST_CASE("punch in, pre-roll and count-in combine: playback starts at P or S, the take at R",
          "[engine][record][punch][preroll][countin]") {
    // Spec, "Recording" (b), (f) and (g): R = left with punch in and P < left, else
    // P; pre-roll starts playback at S, computed from R; without pre-roll playback
    // starts at the playhead P; a count-in holds the transport where playback starts.
    struct Combination {
        bool punchIn;
        bool preroll;
        bool countIn;
    };
    const Combination c = GENERATE(Combination{true, false, true}, Combination{true, true, false},
                                   Combination{false, true, true}, Combination{true, true, true});
    INFO("punch in " << c.punchIn << ", pre-roll " << c.preroll << ", count-in " << c.countIn);
    constexpr std::int64_t kFrom = 120'000;  // P
    constexpr std::int64_t kLeft = 150'000;  // on a tick, so S is exact
    const std::int64_t recordAt = c.punchIn ? kLeft : kFrom;
    const std::int64_t playFrom = c.preroll ? recordAt - kBar : kFrom;
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator(&ramp);
    rig.exec(setLocators(kLeft, kLeft + 4 * kBar));
    rig.host->setPunch(c.punchIn, false);
    rig.host->setPreroll(c.preroll, 1);
    rig.host->setCountIn(c.countIn, 1);
    rig.host->arm("trk_mono", true);
    rig.host->locate(kFrom);
    rig.settle();
    rig.pump(1);
    const std::int64_t requested = rig.frames;
    CHECK(rig.host->record(true).position == playFrom);
    rig.settle();
    if (c.countIn) {
        rig.pump(8);
        // Held where playback starts from, not at R.
        CHECK(rig.engine().driver().countingIn());
        CHECK(rig.host->transportState().position == playFrom);
    }
    const std::int64_t started = pumpUntilStarted(rig, playFrom);
    if (c.countIn) {
        CHECK(started == requested + kBar);
    }
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.pumpUntil(recordAt + kOffset + 10'000);
    rig.host->record(false);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == recordAt);
    const media::AudioBuffer audio = takeAudio(rig, *clip);
    REQUIRE(audio.info.frames > 0);
    // Its first sample is the input that landed at R, with playback from playFrom.
    CHECK(audio.samples[0] == ramp(0, started + (recordAt + kOffset) - playFrom));
}

TEST_CASE("the count-in click is not in the take and not in an offline render", "[engine][record][countin][click]") {
    constexpr std::int64_t kFrom = 60'000;  // the source's impulse is long past
    RecordRig rig;
    rig.openInput();  // loopback: whatever the device puts out comes back in
    rig.host->setCountIn(true, 1);
    CHECK_FALSE(rig.host->transportState().click.enabled);  // the metronome is off
    rig.host->arm("trk_mono", true);
    rig.host->locate(kFrom);
    rig.settle();
    rig.pump(1);
    const command::Revision before = rig.fixture.session.history().head();
    rig.host->record(true);
    rig.settle();
    std::vector<float> out;
    pumpUntilStarted(rig, kFrom, &out);
    float clickPeak = 0.0f;
    for (const float v : out) {
        clickPeak = std::max(clickPeak, std::fabs(v));
    }
    CHECK(clickPeak > 0.01f);  // the count-in sounded at the device output
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.pumpUntil(kFrom + kBar);
    rig.host->record(false);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == kFrom);
    const media::AudioBuffer audio = takeAudio(rig, *clip);
    REQUIRE(audio.info.frames > 0);
    float takePeak = 0.0f;
    for (const float v : audio.samples) {
        takePeak = std::max(takePeak, std::fabs(v));
    }
    CHECK(takePeak == 0.0f);

    // The committed session renders as it did before the recording.
    const fs::path bundle = rig.fixture.session.bundlePath();
    const model::Document& after = rig.fixture.doc();
    const engine::RenderOptions range{0, kFrom + kBar, kBlock};
    const media::AudioBuffer rendered = engine::renderOffline(after, engine::loadMedia(after, bundle), range);
    const media::AudioBuffer plain = engine::renderOffline(before.document, engine::loadMedia(before.document, bundle), range);
    CHECK(rendered.samples == plain.samples);
}

TEST_CASE("punch without locators records as before", "[engine][record][punch]") {
    RecordRig rig;
    rig.openInput();
    rig.host->setPunch(true, true);
    rig.host->arm("trk_mono", true);
    rig.host->locate(48'000);
    rig.settle();
    rig.host->record(true);
    rig.settle();
    rig.pump(200);  // no right locator: nothing ends it
    CHECK(rig.host->recordState().recording);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.host->record(false);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == 48'000 - kOffset);
}

TEST_CASE("cycle on: the recording still runs through, no second take", "[engine][record][punch][cycle]") {
    RecordRig rig;
    rig.openInput();
    rig.exec(setLocators(2'003, 6'005));
    rig.host->setCycle(true);
    rig.host->setPunch(true, true);
    rig.host->arm("trk_mono", true);
    rig.host->locate(1'000);
    rig.settle();
    rig.pump(1);
    const std::size_t before = rig.revisions();
    rig.host->record(true);
    rig.settle();
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    pumpUntilEnded(rig);
    // The wrap stayed suspended while the take captured; by the punch-out (right plus
    // the record offset) the playhead is past the right locator, so it plays on.
    CHECK(rig.engine().driver().cycleWraps() == 0);
    rig.pump(100);
    CHECK_FALSE(rig.host->recordState().recording);
    CHECK(rig.revisions() == before + 1);
    CHECK(rig.fixture.doc().clipsOnTrack("trk_mono").size() == 1);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == 2'003);
    CHECK(clip->length == 6'005 - 2'003);
}

TEST_CASE("pre-roll and count-in apply only from a stopped transport; a stop during the count-in trashes the takes",
          "[engine][record][preroll][countin]") {
    SECTION("started while playing, capture begins at once") {
        RecordRig rig;
        rig.openInput();
        rig.host->setPreroll(true, 1);
        rig.host->setCountIn(true, 1);
        rig.host->arm("trk_mono", true);
        rig.host->locate(100'000);
        rig.host->play();
        rig.settle();
        rig.pump(4);
        const std::int64_t at = rig.host->transportState().position;
        rig.host->record(true);
        rig.pump(4);
        CHECK_FALSE(rig.engine().driver().countingIn());
        CHECK(rig.host->transportState().position == at + 4 * kBlock);  // no jump back
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        rig.host->record(false);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->position.value == at - kOffset);
    }
    SECTION("transport.stop during the count-in") {
        RecordRig rig;
        rig.openInput();
        rig.host->setCountIn(true, 2);
        rig.host->arm("trk_mono", true);
        const std::size_t before = rig.revisions();
        rig.host->record(true);
        rig.settle();
        rig.pump(20);
        REQUIRE(rig.engine().driver().countingIn());
        const std::string takeId = rig.host->recordState().takes[0].takeId;
        const protocol::TransportState stopped = rig.host->stop();
        CHECK_FALSE(stopped.recording);
        CHECK_FALSE(stopped.playing);
        rig.pump(4);
        CHECK_FALSE(rig.engine().driver().countingIn());
        CHECK(rig.host->transportState().position == 0);
        CHECK(rig.revisions() == before);
        CHECK(fs::exists(rig.fixture.session.bundlePath() / "trash" / (takeId + ".json")));
    }
}

// The bext TimeReference of a committed clip's media file (m6b-rf64).
std::int64_t timeReferenceOf(RecordRig& rig, const model::Clip& clip) {
    const model::Media* media = rig.fixture.doc().media(clip.mediaId);
    REQUIRE(media != nullptr);
    const std::string bytes = io::readFile(session::mediaPath(rig.fixture.session.bundlePath(), media->contentHash));
    REQUIRE(bytes.size() > 702);
    REQUIRE(bytes.substr(48, 4) == "bext");
    std::int64_t value = 0;
    for (std::size_t i = 8; i-- > 0;) {
        value = value * 256 + static_cast<unsigned char>(bytes[56 + 338 + i]);
    }
    return value;
}

// m6b-rf64: the committed media is BWF and says where the take belongs.
TEST_CASE("a committed take's bext TimeReference is its clip's position", "[engine][record][rf64]") {
    RecordRig rig([](EngineHostOptions& options) {
        options.playback.capture.recorder.file.clock = [] { return media::WallTime{2026, 12, 20, 10, 11, 12}; };
    });
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->arm("trk_st", true);
    rig.host->locate(20'000);
    rig.settle();
    rig.host->record(true);
    rig.settle();
    rig.pumpUntil(24'000);
    const std::vector<protocol::RecordTakeState> takes = rig.host->recordState().takes;
    rig.host->record(false);
    REQUIRE(takes.size() == 2);
    for (const protocol::RecordTakeState& take : takes) {
        CAPTURE(take.takeId);
        const model::Clip* clip = rig.fixture.doc().clip("clp_" + take.takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->position.value > 10'000);  // not the clamp at 0
        const model::Media* media = rig.fixture.doc().media(clip->mediaId);
        REQUIRE(media != nullptr);
        const std::string bytes =
            io::readFile(session::mediaPath(rig.fixture.session.bundlePath(), media->contentHash));
        CHECK(timeReferenceOf(rig, *clip) == clip->position.value);
        CHECK(bytes.substr(56 + 256, 6) == std::string("SIANN\0", 6));
        CHECK(bytes.substr(56 + 320, 18) == "2026-12-2010:11:12");
    }
}

// ---- an overflow ends the take, not the recording (m6b-overflow-continue) --------
//
// Spec, "Recording": the tick ends the overflowed take and begins a new one on the
// same track, whose start stamp gives the gap. The ring holds one block and nothing
// drains it but the tick, so the test picks the block that does not fit; the input
// is a counter, so every captured sample names its device frame.

namespace {

constexpr std::int64_t kCounterWrap = std::int64_t{1} << 24;
constexpr std::int64_t kOverflowFrom = 48'000;  // the playhead these recordings start at

// Exact in float, and distinct for 2^24 frames.
float counter(int, std::int64_t frame) {
    return static_cast<float>(frame % kCounterWrap) / static_cast<float>(kCounterWrap);
}

std::int64_t counted(float sample) {
    return static_cast<std::int64_t>(static_cast<double>(sample) * static_cast<double>(kCounterWrap));
}

void oneBlockRing(EngineHostOptions& options) {
    options.playback.capture.recorder.ringFrames = kBlock;
}

// One device block with no tick after it.
void pumpUnserviced(RecordRig& rig) {
    rig.device->pump(1);
    rig.frames += kBlock;
}

// Records trk_mono (slot 0) and, when `both`, trk_st (slot 1) from kOverflowFrom;
// returns the device frame the transport started at.
std::int64_t startCounting(RecordRig& rig, bool both) {
    rig.openInput();
    rig.device->setInputGenerator(&counter);
    rig.host->arm("trk_mono", true);
    if (both) {
        rig.host->arm("trk_st", true);
    }
    rig.host->locate(kOverflowFrom);
    rig.settle();
    rig.host->record(true);
    rig.settle();
    return pumpUntilStarted(rig, kOverflowFrom);
}

// Two blocks: the first fills trk_mono's ring, the second does not fit. trk_st is
// drained by hand between them, so only trk_mono overflows. No tick yet.
void overflowMono(RecordRig& rig, bool both) {
    pumpUnserviced(rig);
    if (both) {
        rig.engine().driver().captureBank()->recorder(1).drain();
    }
    pumpUnserviced(rig);
}

std::vector<protocol::RecordTakeState> takesOf(const RecordRig& rig, const std::string& trackId) {
    std::vector<protocol::RecordTakeState> out;
    for (const protocol::RecordTakeState& take : rig.host->recordState().takes) {
        if (take.trackId == trackId) {
            out.push_back(take);
        }
    }
    return out;
}

// The committed take is one contiguous run of the counter, each sample the input
// at its own place: timeline frame t was captured at stamp t + kOffset.
void checkContiguous(const RecordRig& rig, const std::string& takeId, std::int64_t started) {
    INFO("take " << takeId);
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    const media::AudioBuffer audio = takeAudio(rig, *clip);
    REQUIRE(audio.info.frames == clip->length);
    for (std::int64_t i = 0; i < audio.info.frames; ++i) {
        const std::int64_t deviceFrame = started + clip->position.value + i + kOffset - kOverflowFrom;
        const std::int64_t got = counted(audio.samples[static_cast<std::size_t>(i * audio.info.channels)]);
        if (got != deviceFrame) {
            FAIL("sample " << i << " is device frame " << got << ", expected " << deviceFrame);
        }
    }
}

}  // namespace

TEST_CASE("an overflow ends the take and the recording goes on in a new take", "[engine][record][overflow]") {
    const std::uint64_t violations = rt::allocationViolations();
    RecordRig rig(&oneBlockRing);
    const std::int64_t started = startCounting(rig, true);
    rig.pump(5);
    const std::size_t before = rig.revisions();
    const std::string first = takesOf(rig, "trk_mono").at(0).takeId;

    overflowMono(rig, true);
    rig.service();
    const protocol::RecordState during = rig.host->recordState();
    CHECK(during.recording);
    CHECK(rig.host->transportState().playing);
    CHECK(during.takes.size() == 3);
    CHECK(rig.revisions() == before);  // nothing committed while recording
    std::vector<protocol::RecordTakeState> mono = takesOf(rig, "trk_mono");
    REQUIRE(mono.size() == 2);
    CHECK(mono[0].takeId == first);
    CHECK(mono[0].endedBy == std::optional<std::string>("overflow"));
    CHECK(mono[0].overflows == 1);
    CHECK(mono[1].takeId != first);
    CHECK_FALSE(mono[1].endedBy.has_value());
    CHECK_FALSE(mono[1].startFrame.has_value());
    REQUIRE(takesOf(rig, "trk_st").size() == 1);
    CHECK_FALSE(takesOf(rig, "trk_st")[0].endedBy.has_value());
    // The new take's manifest is there before its first block.
    const fs::path bundle = rig.fixture.session.bundlePath();
    const session::TakeManifest manifest = session::readTakeManifest(session::takeManifestPath(bundle, mono[1].takeId));
    CHECK(manifest.trackId == "trk_mono");
    CHECK(manifest.recordOffset == kOffset);
    CHECK_FALSE(manifest.startPosition.has_value());
    CHECK(session::readTakeManifest(session::takeManifestPath(bundle, first)).endedBy ==
          std::optional<std::string>("overflow"));
    // Neither take of the track is pending, nor can be recovered, while it records.
    CHECK(rig.host->pendingTakes().empty());
    CHECK(codeOf([&] { rig.recover(first, true); }) == "invalid_state");

    rig.pump(5);
    mono = takesOf(rig, "trk_mono");
    REQUIRE(mono.size() == 2);
    REQUIRE(mono[0].startFrame.has_value());
    REQUIRE(mono[1].startFrame.has_value());
    const std::string second = mono[1].takeId;
    const std::string other = takesOf(rig, "trk_st")[0].takeId;
    rig.host->record(false);
    CHECK_FALSE(rig.host->recordState().recording);

    checkContiguous(rig, first, started);
    checkContiguous(rig, second, started);
    checkContiguous(rig, other, started);
    const model::Clip* a = rig.fixture.doc().clip("clp_" + first);
    const model::Clip* b = rig.fixture.doc().clip("clp_" + second);
    const model::Clip* st = rig.fixture.doc().clip("clp_" + other);
    CHECK(a->position.value == *mono[0].startFrame);
    CHECK(b->position.value == *mono[1].startFrame);
    CHECK(timeReferenceOf(rig, *b) == b->position.value);  // the continuation take's bext too
    // The one block that did not fit is missing, and the counter says the same.
    const std::int64_t gap = b->position.value - (a->position.value + a->length);
    CHECK(gap == kBlock);
    const media::AudioBuffer lead = takeAudio(rig, *a);
    const media::AudioBuffer tail = takeAudio(rig, *b);
    CHECK(counted(tail.samples.front()) - counted(lead.samples.back()) - 1 == gap);
    CHECK(b->length == 5 * kBlock);
    // The other track's take ran through it.
    CHECK(st->position.value == a->position.value);
    CHECK(st->length == a->length + gap + b->length);
    CHECK(rt::allocationViolations() == violations);
}

TEST_CASE("ending a recording with a continuation take commits one revision that one undo removes",
          "[engine][record][overflow]") {
    RecordRig rig(&oneBlockRing);
    startCounting(rig, true);
    rig.pump(3);
    overflowMono(rig, true);
    rig.service();
    rig.pump(3);
    const std::vector<protocol::RecordTakeState> takes = rig.host->recordState().takes;
    REQUIRE(takes.size() == 3);
    const std::size_t before = rig.revisions();
    rig.host->record(false);
    CHECK(rig.revisions() == before + 1);
    CHECK(opsOf(rig.fixture.session.history().head()) ==
          std::vector<std::string>{"clip.place", "clip.place", "clip.place", "media.add", "media.add", "media.add"});
    CHECK(rig.host->recordState().takes.size() == 3);
    const std::vector<protocol::RecordTakeState> mono = takesOf(rig, "trk_mono");
    REQUIRE(mono.size() == 2);
    CHECK(mono[0].endedBy == std::optional<std::string>("overflow"));
    CHECK(mono[0].overflows == 1);
    CHECK(mono[1].endedBy == std::optional<std::string>("stop"));
    CHECK(mono[1].overflows == 0);
    CHECK(takesOf(rig, "trk_st").at(0).endedBy == std::optional<std::string>("stop"));
    CHECK(rig.host->pendingTakes().empty());

    // Two clips on the track, apart, with nothing between them.
    const std::vector<const model::Clip*> clips = rig.fixture.doc().clipsOnTrack("trk_mono");
    REQUIRE(clips.size() == 2);
    const std::int64_t firstEnd = std::min(clips[0]->position.value + clips[0]->length,
                                           clips[1]->position.value + clips[1]->length);
    CHECK(std::max(clips[0]->position.value, clips[1]->position.value) - firstEnd == kBlock);

    std::vector<fs::path> files;
    for (const protocol::RecordTakeState& take : takes) {
        files.push_back(session::mediaPath(rig.fixture.session.bundlePath(),
                                           rig.fixture.doc().media("med_" + take.takeId)->contentHash));
    }
    rig.fixture.session.undo("test", "t");
    for (std::size_t i = 0; i < takes.size(); ++i) {
        CHECK(rig.fixture.doc().clip("clp_" + takes[i].takeId) == nullptr);
        CHECK(rig.fixture.doc().media("med_" + takes[i].takeId) == nullptr);
        CHECK(fs::exists(files[i]));
    }
}

TEST_CASE("a continuation take that captured nothing moves to trash", "[engine][record][overflow]") {
    RecordRig rig(&oneBlockRing);
    startCounting(rig, false);
    overflowMono(rig, false);
    rig.service();
    const std::vector<protocol::RecordTakeState> mono = takesOf(rig, "trk_mono");
    REQUIRE(mono.size() == 2);
    const std::size_t before = rig.revisions();
    rig.host->record(false);
    CHECK(rig.revisions() == before + 1);
    CHECK(opsOf(rig.fixture.session.history().head()) == std::vector<std::string>{"clip.place", "media.add"});
    CHECK(rig.fixture.doc().clip("clp_" + mono[0].takeId) != nullptr);
    CHECK(rig.fixture.doc().clip("clp_" + mono[1].takeId) == nullptr);
    const fs::path trash = rig.fixture.session.bundlePath() / "trash";
    CHECK(fs::exists(trash / (mono[1].takeId + ".wav")));
    CHECK(fs::exists(trash / (mono[1].takeId + ".json")));
    CHECK_FALSE(fs::exists(trash / (mono[0].takeId + ".json")));
    CHECK(rig.host->pendingTakes().empty());
}

TEST_CASE("after 8 continuation takes a track captures nothing more and the others record on",
          "[engine][record][overflow]") {
    RecordRig rig(&oneBlockRing);
    const std::int64_t started = startCounting(rig, true);
    for (int i = 1; i <= 9; ++i) {
        INFO("overflow " << i);
        REQUIRE(takesOf(rig, "trk_mono").size() == static_cast<std::size_t>(i));
        overflowMono(rig, true);
        rig.service();
        REQUIRE(rig.host->recordState().recording);
    }
    const auto everyTakeEnded = [&] {
        const std::vector<protocol::RecordTakeState> mono = takesOf(rig, "trk_mono");
        return mono.size() == 9 && std::all_of(mono.begin(), mono.end(), [](const protocol::RecordTakeState& take) {
                   return take.endedBy == std::optional<std::string>("overflow");
               });
    };
    CHECK(everyTakeEnded());  // the first and 8 continuations, no tenth
    const std::int64_t durable = takesOf(rig, "trk_st").at(0).durableFrames;
    rig.pump(4);
    CHECK(rig.host->recordState().recording);
    CHECK(everyTakeEnded());
    REQUIRE(takesOf(rig, "trk_st").size() == 1);
    CHECK(takesOf(rig, "trk_st")[0].durableFrames == durable + 4 * kBlock);

    const std::size_t before = rig.revisions();
    rig.host->record(false);
    CHECK(rig.revisions() == before + 1);
    CHECK(rig.fixture.doc().clipsOnTrack("trk_mono").size() == 9);
    for (const protocol::RecordTakeState& take : rig.host->recordState().takes) {
        checkContiguous(rig, take.takeId, started);
    }
    // The next recording counts from zero.
    rig.host->record(true);
    rig.settle();
    rig.pump(2);
    overflowMono(rig, true);
    rig.service();
    CHECK(takesOf(rig, "trk_mono").size() == 2);
    CHECK(rig.host->recordState().recording);
}

TEST_CASE("when no track captures any more the recording ends", "[engine][record][overflow]") {
    RecordRig rig(&oneBlockRing);
    startCounting(rig, false);
    const std::size_t before = rig.revisions();
    for (int i = 0; i < 9; ++i) {
        REQUIRE(rig.host->recordState().recording);
        overflowMono(rig, false);
        rig.service();
    }
    CHECK_FALSE(rig.host->recordState().recording);
    CHECK(rig.host->recordState().takes.size() == 9);
    CHECK(rig.host->transportState().playing);
    CHECK(rig.revisions() == before + 1);
    CHECK(rig.fixture.doc().clipsOnTrack("trk_mono").size() == 9);
}

TEST_CASE("shutdown while a continuation take records leaves both takes pending and each recovers",
          "[engine][record][overflow][shutdown]") {
    RecordRig rig(&oneBlockRing);
    const std::int64_t started = startCounting(rig, true);
    rig.pump(2);
    overflowMono(rig, true);
    rig.service();
    rig.pump(3);
    const std::vector<protocol::RecordTakeState> takes = rig.host->recordState().takes;
    REQUIRE(takes.size() == 3);
    const std::size_t before = rig.revisions();
    rig.host->shutdown();
    CHECK(rig.revisions() == before);
    std::set<std::string> pending;
    for (const session::TakeManifest& take : session::pendingTakes(rig.fixture.session.bundlePath())) {
        pending.insert(take.takeId);
        CHECK(take.startPosition.has_value());
    }
    CHECK(pending == std::set<std::string>{takes[0].takeId, takes[1].takeId, takes[2].takeId});
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(rig.recover(take.takeId, true).revision != nullptr);
        checkContiguous(rig, take.takeId, started);
    }
    CHECK(rig.revisions() == before + 3);
    CHECK(rig.fixture.doc().clipsOnTrack("trk_mono").size() == 2);
}

TEST_CASE("a punch-out ends the recording at its frame after an overflow", "[engine][record][overflow][punch]") {
    constexpr std::int64_t kLeft = kOverflowFrom + 1'001;
    constexpr std::int64_t kRight = 54'003;
    RecordRig rig(&oneBlockRing);
    rig.exec(setLocators(kLeft, kRight));
    rig.host->setPunch(true, true);
    const std::int64_t started = startCounting(rig, false);
    rig.pump(8);  // past the punch in
    overflowMono(rig, false);
    rig.service();
    REQUIRE(takesOf(rig, "trk_mono").size() == 2);
    const std::size_t before = rig.revisions();
    pumpUntilEnded(rig);
    CHECK(rig.revisions() == before + 1);
    const std::vector<protocol::RecordTakeState> mono = takesOf(rig, "trk_mono");
    REQUIRE(mono.size() == 2);
    CHECK(mono[0].endedBy == std::optional<std::string>("overflow"));
    CHECK(mono[1].endedBy == std::optional<std::string>("stop"));
    const model::Clip* a = rig.fixture.doc().clip("clp_" + mono[0].takeId);
    const model::Clip* b = rig.fixture.doc().clip("clp_" + mono[1].takeId);
    REQUIRE(a != nullptr);
    REQUIRE(b != nullptr);
    CHECK(a->position.value == kLeft);
    CHECK(b->position.value + b->length == kRight);
    checkContiguous(rig, mono[0].takeId, started);
    checkContiguous(rig, mono[1].takeId, started);
}

namespace {

// A take's writer that fails past `limit` frames.
struct LimitedDisk final : realtime::TakeWriter {
    LimitedDisk(const fs::path& file, int channels, std::int64_t rate, std::int64_t most)
        : inner(file, channels, rate), limit(most) {}
    void append(const host::AudioBufferView& source, int frames) override {
        if (inner.frames() + frames > limit) {
            throw std::runtime_error("no space left on the device");
        }
        inner.append(source, frames);
    }
    std::int64_t checkpoint() override { return inner.writeHeader(); }
    void flush() override { inner.sync(); }
    void close() override { inner.close(); }
    std::int64_t frames() const noexcept override { return inner.frames(); }
    media::WavStreamWriter inner;
    std::int64_t limit;
};

// One-block rings, and the writer of take number `failing` (from 0) fails past
// `limit` frames; with a limit of 0 it cannot even be made.
std::function<void(EngineHostOptions&)> failingTake(int failing, std::int64_t limit) {
    return [failing, limit](EngineHostOptions& options) {
        oneBlockRing(options);
        options.playback.capture.recorder.writerFactory =
            [failing, limit, made = std::make_shared<int>(0)](const fs::path& file, int channels,
                                                              std::int64_t rate) -> std::unique_ptr<realtime::TakeWriter> {
            const bool fails = (*made)++ == failing;
            if (fails && limit == 0) {
                throw std::runtime_error("the file cannot be created");
            }
            return std::make_unique<LimitedDisk>(file, channels, rate,
                                                 fails ? limit : std::numeric_limits<std::int64_t>::max());
        };
    };
}

}  // namespace

TEST_CASE("a disk failure beside an overflow still ends the whole recording", "[engine][record][overflow][early]") {
    SECTION("on another track in the same tick") {
        RecordRig rig(failingTake(1, 4 * kBlock));
        startCounting(rig, true);
        for (int i = 0; i < 4 && takesOf(rig, "trk_st").at(0).durableFrames < 4 * kBlock; ++i) {
            rig.pump(1);
        }
        REQUIRE(takesOf(rig, "trk_st").at(0).durableFrames == 4 * kBlock);
        REQUIRE(rig.host->recordState().recording);
        const std::size_t before = rig.revisions();
        overflowMono(rig, true);
        rig.service();
        const protocol::RecordState ended = rig.host->recordState();
        CHECK_FALSE(ended.recording);
        REQUIRE(ended.takes.size() == 2);  // no continuation take
        CHECK(takesOf(rig, "trk_mono").at(0).endedBy == std::optional<std::string>("overflow"));
        CHECK(takesOf(rig, "trk_st").at(0).endedBy == std::optional<std::string>("disk"));
        CHECK(rig.revisions() == before + 1);
        CHECK(rig.host->pendingTakes().empty());
    }
    SECTION("when the new take cannot begin") {
        RecordRig rig(failingTake(2, 0));
        startCounting(rig, true);
        rig.pump(2);
        const std::size_t before = rig.revisions();
        overflowMono(rig, true);
        rig.service();
        const protocol::RecordState ended = rig.host->recordState();
        CHECK_FALSE(ended.recording);
        REQUIRE(ended.takes.size() == 2);
        // Nobody asked for this end: the take the failure cut short says so.
        const protocol::RecordTakeState mono = takesOf(rig, "trk_mono").at(0);
        const protocol::RecordTakeState stereo = takesOf(rig, "trk_st").at(0);
        CHECK(mono.endedBy == std::optional<std::string>("overflow"));
        CHECK(stereo.endedBy == std::optional<std::string>("disk"));
        CHECK(stereo.overflows == 0);
        CHECK(rig.revisions() == before + 1);
        CHECK(rig.fixture.doc().clipsOnTrack("trk_mono").size() == 1);
        CHECK(rig.fixture.doc().clipsOnTrack("trk_st").size() == 1);
        CHECK(rig.host->pendingTakes().empty());  // the take that never began is in trash/
    }
    SECTION("the takes another track's write failure cuts short say disk too") {
        RecordRig rig(failingTake(1, 4 * kBlock));
        startCounting(rig, true);
        const std::size_t before = rig.revisions();
        for (int i = 0; i < 8 && rig.host->recordState().recording; ++i) {
            rig.pump(1);
        }
        REQUIRE_FALSE(rig.host->recordState().recording);
        CHECK(takesOf(rig, "trk_mono").at(0).endedBy == std::optional<std::string>("disk"));
        CHECK(takesOf(rig, "trk_st").at(0).endedBy == std::optional<std::string>("disk"));
        CHECK(rig.revisions() == before + 1);
    }
}

TEST_CASE("a lost device after an overflow keeps how each take ended", "[engine][record][overflow][early]") {
    RecordRig rig(&oneBlockRing);
    startCounting(rig, true);
    rig.pump(2);
    overflowMono(rig, true);
    rig.service();
    rig.pump(2);
    const std::size_t before = rig.revisions();
    rig.device->reportLost();
    rig.service();
    CHECK_FALSE(rig.host->recordState().recording);
    const std::vector<protocol::RecordTakeState> mono = takesOf(rig, "trk_mono");
    REQUIRE(mono.size() == 2);
    CHECK(mono[0].endedBy == std::optional<std::string>("overflow"));
    CHECK(mono[1].endedBy == std::optional<std::string>("device"));
    CHECK(takesOf(rig, "trk_st").at(0).endedBy == std::optional<std::string>("device"));
    CHECK(rig.revisions() == before + 1);
}

TEST_CASE("an auto-monitored track keeps its input while it has takes left, then plays its clips",
          "[engine][record][overflow][monitor]") {
    RecordRig rig(&oneBlockRing);
    rig.exec(setMonitor("trk_mono", "auto"));
    startCounting(rig, true);
    rig.device->setInputGenerator([](int, std::int64_t) { return 0.5f; });
    rig.pump(4);
    const auto peak = [&] {
        const auto meter = rig.engine().dispatcher().meter("track:trk_mono");
        REQUIRE(meter.has_value());
        return meter->reading.peak[0];
    };
    for (int i = 1; i <= 8; ++i) {
        INFO("overflow " << i);
        overflowMono(rig, true);
        rig.engine().driver().captureBank()->recorder(1).drain();
        pumpUnserviced(rig);  // a whole block after the one that did not fit
        rig.service();
        REQUIRE(takesOf(rig, "trk_mono").size() == static_cast<std::size_t>(i) + 1);
        CHECK(peak() > 0.3f);
        rig.pump(1);
        CHECK(peak() > 0.3f);
    }
    // The last continuation take overflows too: the track captures nothing more.
    overflowMono(rig, true);
    rig.service();
    REQUIRE(rig.host->recordState().recording);
    rig.pump(4);
    CHECK(peak() == 0.0f);
    rig.host->record(false);
}

// ---- m6b-commit-off-thread: between a recording's end and its revision ----------
//
// Spec, "Recording": the takes are prepared (repaired, hashed, their peaks) off
// the command thread, and committed on it by the tick that finds them prepared.

namespace {

// A take worker that keeps what it is given until the test releases it.
struct HeldWorker {
    std::vector<std::function<void()>> held;
    void attach(EngineHostOptions& options) {
        options.takeWorker = [this](std::function<void()> work) { held.push_back(std::move(work)); };
    }
    void release() {
        for (const std::function<void()>& work : std::exchange(held, {})) {
            work();
        }
    }
};

std::size_t filesIn(const fs::path& dir) {
    std::size_t count = 0;
    for (const auto& entry : fs::directory_iterator(dir)) {
        count += entry.is_regular_file() ? 1 : 0;
    }
    return count;
}

std::set<std::string> pendingIds(const fs::path& bundle) {
    std::set<std::string> ids;
    for (const session::TakeManifest& take : session::pendingTakes(bundle)) {
        ids.insert(take.takeId);
    }
    return ids;
}

}  // namespace

TEST_CASE("while the commit is held the host answers and edits commit; released, the takes are one revision",
          "[engine][record][commit]") {
    HeldWorker worker;
    RecordRig rig([&](EngineHostOptions& options) { worker.attach(options); });
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    const std::size_t before = rig.revisions();
    const protocol::TransportState ended = rig.host->record(false);
    CHECK_FALSE(ended.recording);
    CHECK(ended.playing);
    REQUIRE(worker.held.size() == 1);
    CHECK(rig.revisions() == before);

    // Held: the status is answered, an edit commits, and ticks change nothing.
    CHECK_FALSE(rig.host->status().recording);
    rig.exec(R"({"op":"track.set_gain","trackId":"trk_mono","gainMilliDb":-6000})");
    rig.pump(4);
    CHECK(rig.revisions() == before + 1);
    const protocol::RecordState during = rig.host->recordState();
    CHECK_FALSE(during.recording);
    CHECK(during.committing);
    REQUIRE(during.takes.size() == 2);
    for (const protocol::RecordTakeState& take : during.takes) {
        CHECK(take.endedBy == std::optional<std::string>("stop"));
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) == nullptr);
        // Not pending, and neither kept nor discarded while it commits.
        CHECK(codeOf([&] { rig.recover(take.takeId, true); }) == "invalid_state");
        CHECK(codeOf([&] { rig.recover(take.takeId, false); }) == "invalid_state");
    }
    CHECK(rig.host->pendingTakes().empty());
    // Arming is free: the files are closed.
    CHECK(rig.host->arm("trk_mono", false).armed == std::vector<std::string>{"trk_st"});
    CHECK(rig.host->arm("trk_mono", true).committing);

    worker.release();
    CHECK(rig.revisions() == before + 1);  // prepared; the command thread commits it
    rig.service();
    CHECK(rig.revisions() == before + 2);
    CHECK_FALSE(rig.host->recordState().committing);
    CHECK(opsOf(rig.fixture.session.history().head()) ==
          std::vector<std::string>{"clip.place", "clip.place", "media.add", "media.add"});
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) != nullptr);
    }
    CHECK(rig.fixture.doc().track("trk_mono")->gain.milliDb == -6'000);
    CHECK(session::pendingTakes(rig.fixture.session.bundlePath()).empty());

    rig.fixture.session.undo("test", "t");
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) == nullptr);
        CHECK(rig.fixture.doc().media("med_" + take.takeId) == nullptr);
    }
    CHECK(rig.fixture.doc().track("trk_mono")->gain.milliDb == -6'000);
}

TEST_CASE("the head guard and the refusal of a new recording last until the commit",
          "[engine][record][guard][commit]") {
    HeldWorker worker;
    RecordRig rig([&](EngineHostOptions& options) { worker.attach(options); });
    startTwoTakes(rig);
    rig.host->record(false);
    const std::size_t before = rig.revisions();
    const std::string remove = R"({"op":"track.remove","trackId":"trk_st"})";
    CHECK(codeOf([&] { rig.fixture.exec(remove); }) == "track_recording");
    CHECK(codeOf([&] { rig.fixture.exec(setInput("trk_mono", 1, 1)); }) == "track_recording");
    CHECK(codeOf([&] { rig.host->record(true); }) == "invalid_state");
    CHECK_FALSE(rig.host->record(false).recording);  // nothing records: still a no-op
    CHECK(rig.revisions() == before);

    worker.release();
    rig.service();
    CHECK(rig.revisions() == before + 1);
    rig.exec(remove);
    CHECK(rig.fixture.doc().track("trk_st") == nullptr);
    rig.exec(setInput("trk_mono", 1, 1));
    CHECK(rig.host->record(true).recording);
}

TEST_CASE("shutdown while the commit is prepared leaves every take pending and each recovers",
          "[engine][record][shutdown][commit]") {
    // The shutdown comes before the preparation ran, or after it and before its commit.
    const bool prepared = GENERATE(false, true);
    INFO("prepared " << prepared);
    HeldWorker worker;
    RecordRig rig([&](EngineHostOptions& options) { worker.attach(options); });
    const fs::path bundle = rig.fixture.session.bundlePath();
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    rig.host->record(false);
    const std::size_t before = rig.revisions();
    const std::size_t media = filesIn(bundle / "media");
    if (prepared) {
        worker.release();
        CHECK(filesIn(bundle / "peaks") == takes.size());
    }
    rig.host->shutdown();
    worker.release();  // a worker that gets to it late finds it cancelled
    CHECK(rig.revisions() == before);
    CHECK(pendingIds(bundle) == std::set<std::string>{takes[0].takeId, takes[1].takeId});
    CHECK(filesIn(bundle / "media") == media);
    CHECK((!fs::exists(bundle / "peaks") || filesIn(bundle / "peaks") == 0));  // no cache of what is not media
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(fs::exists(session::takeAudioPath(bundle, take.takeId)));
    }

    // A new host, as a relaunch makes it: the head is free and each take recovers.
    rig.host.reset();
    EngineHostOptions options;
    options.playback.butlerThread = false;
    EngineHost next(rig.fixture.session, std::move(options));
    CHECK(next.pendingTakes().size() == 2);
    CHECK_FALSE(next.recordState().committing);
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(recoverOn(next, bundle, take.takeId, true).revision != nullptr);
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) != nullptr);
    }
    CHECK(rig.revisions() == before + 2);
}

TEST_CASE("a preparation that fails leaves every take pending and ends the commit", "[engine][record][commit]") {
    HeldWorker worker;
    std::vector<std::string> said;
    RecordRig rig([&](EngineHostOptions& options) {
        worker.attach(options);
        options.diagnostic = [&](const std::string& line) { said.push_back(line); };
    });
    const fs::path bundle = rig.fixture.session.bundlePath();
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    rig.host->record(false);
    const std::size_t before = rig.revisions();
    io::writeFileAtomic(session::takeAudioPath(bundle, takes[1].takeId), "not a recording");
    worker.release();
    rig.service();
    CHECK(rig.revisions() == before);
    CHECK_FALSE(rig.host->recordState().committing);
    CHECK(pendingIds(bundle) == std::set<std::string>{takes[0].takeId, takes[1].takeId});
    CHECK(rig.host->pendingTakes().size() == 2);
    CHECK(std::any_of(said.begin(), said.end(),
                      [](const std::string& line) { return line.find("cannot commit the recording") == 0; }));
    CHECK(rig.recover(takes[0].takeId, true).revision != nullptr);  // the good one can be kept
    CHECK(rig.host->record(true).recording);                        // and recording goes on
}

TEST_CASE("a committed recording has its peak pyramid", "[engine][record][commit][peaks]") {
    RecordRig rig;
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    rig.host->record(false);
    const fs::path bundle = rig.fixture.session.bundlePath();
    for (const protocol::RecordTakeState& take : takes) {
        const model::Media* media = rig.fixture.doc().media("med_" + take.takeId);
        REQUIRE(media != nullptr);
        const fs::path peaks = media::peaksPath(bundle, hash::toHex(media->contentHash));
        REQUIRE(fs::exists(peaks));
        media::WavFileReader reader(session::mediaPath(bundle, media->contentHash));
        CHECK(media::decodePeaks(io::readFile(peaks)) == media::computePeaks(reader));
    }
}

TEST_CASE("session.open while the commit is prepared commits into the old session first",
          "[engine][record][commit][rebind]") {
    std::promise<void> gate;
    std::thread worker;
    RecordRig rig([&](EngineHostOptions& options) {
        options.takeWorker = [&, opened = gate.get_future().share()](std::function<void()> work) {
            worker = std::thread([opened, work = std::move(work)] {
                opened.wait();
                work();
            });
        };
    });
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    rig.host->record(false);
    CHECK(rig.host->recordState().committing);
    const std::size_t before = rig.revisions();
    session::Session other = session::Session::create(rig.fixture.dir.path() / "Other.siann",
                                                      model::Document::create("Other", 48'000), "test", "t0");
    std::thread opener([&] { gate.set_value(); });  // rebind waits for the preparation
    rig.host->rebind(other);
    opener.join();
    worker.join();
    CHECK(rig.revisions() == before + 1);
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) != nullptr);
    }
    CHECK(other.history().revisions().size() == 1);
    CHECK_FALSE(rig.host->recordState().committing);
    rig.fixture.exec(R"({"op":"track.remove","trackId":"trk_st"})");  // the old session's guard is gone
    rig.host.reset();  // before `other`, which it plays
}

TEST_CASE("the host's own worker thread prepares the takes of a recording", "[engine][record][commit][threads]") {
    RecordRig rig([](EngineHostOptions& options) { options.takeWorker = {}; });
    const std::vector<protocol::RecordTakeState> takes = startTwoTakes(rig);
    const std::size_t before = rig.revisions();
    rig.host->record(false);
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(60);
    while (rig.host->recordState().committing && std::chrono::steady_clock::now() < deadline) {
        rig.host->tick();
        std::this_thread::yield();
    }
    CHECK_FALSE(rig.host->recordState().committing);
    CHECK(rig.revisions() == before + 1);
    for (const protocol::RecordTakeState& take : takes) {
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) != nullptr);
    }
}

// ---- loop recording (m6b-loop-takes) ---------------------------------------------
//
// Spec, "Recording", Loop recording. The input is a counter and playback starts at
// `playFrom` at device frame `started`, so device frame d lands at the unwrapped
// position playFrom + (d - started) - kOffset: the position playback would have
// reached without wrapping, less the record offset. Pass 1 is everything before the
// right locator, pass n the n-1st length of the range after it.

namespace {

struct Range {
    std::int64_t left;
    std::int64_t right;
    std::int64_t length() const { return right - left; }
};

// Starts a loop recording of the armed tracks from `from` (stopped there first)
// and returns the device frame playback started at.
std::int64_t startLoop(RecordRig& rig, Range range, std::int64_t from, const std::vector<std::string>& tracks,
                       std::int64_t playFrom) {
    rig.openInput();
    rig.device->setInputGenerator(&counter);
    rig.exec(setLocators(range.left, range.right));
    rig.host->setCycle(true);
    for (const std::string& track : tracks) {
        rig.host->arm(track, true);
    }
    rig.host->locate(from);
    rig.settle();
    rig.pump(1);
    CHECK(rig.host->record(true).recording);
    rig.settle();
    return pumpUntilStarted(rig, playFrom);
}

void pumpUntilWraps(RecordRig& rig, std::uint64_t wraps, int limit = 4'000) {
    for (int i = 0; i < limit && rig.engine().driver().cycleWraps() < wraps; ++i) {
        rig.pump(1);
    }
    REQUIRE(rig.engine().driver().cycleWraps() == wraps);
}

std::vector<model::Clip> clipsOfTake(const RecordRig& rig, const std::string& takeId) {
    std::vector<model::Clip> clips;
    for (int n = 1;; ++n) {
        const model::Clip* clip =
            rig.fixture.doc().clip("clp_" + takeId + (n == 1 ? std::string() : "_" + std::to_string(n)));
        if (clip == nullptr) {
            return clips;
        }
        clips.push_back(*clip);
    }
}

// The clips of one take against the formula: `start` is the unwrapped position of
// its first frame. Every frame of the take is the input at its own place.
void checkLoopTake(const RecordRig& rig, const std::string& takeId, Range range, std::int64_t start,
                   std::int64_t playFrom, std::int64_t started, std::int64_t heard) {
    INFO("take " << takeId << " from " << start);
    const std::vector<model::Clip> clips = clipsOfTake(rig, takeId);
    REQUIRE_FALSE(clips.empty());
    const media::AudioBuffer audio = takeAudio(rig, clips[0]);
    for (std::int64_t i = 0; i < audio.info.frames; ++i) {
        const std::int64_t deviceFrame = started + start + i + kOffset - playFrom;
        if (counted(audio.samples[static_cast<std::size_t>(i * audio.info.channels)]) != deviceFrame) {
            FAIL("take frame " << i << " is not the input at device frame " << deviceFrame);
        }
    }
    const std::int64_t firstPass = start < range.right ? 1 : 2 + (start - range.right) / range.length();
    const std::int64_t c0 = start - (firstPass - 1) * range.length();  // its place in the range
    const std::int64_t head = range.right - c0;                        // frames of its first pass
    const std::int64_t frames = audio.info.frames;
    const std::int64_t count = frames <= head ? 1 : 1 + (frames - head + range.length() - 1) / range.length();
    REQUIRE(static_cast<std::int64_t>(clips.size()) == count);
    for (std::int64_t n = 1; n <= count; ++n) {
        INFO("clip " << n);
        const model::Clip& clip = clips[static_cast<std::size_t>(n - 1)];
        const std::int64_t source = n == 1 ? 0 : head + (n - 2) * range.length();
        CHECK(clip.mediaId == "med_" + takeId);
        CHECK(clip.position.value == (n == 1 ? c0 : range.left));
        CHECK(clip.sourceStart == source);
        CHECK(clip.length == std::min(n == 1 ? head : range.length(), frames - source));
        CHECK(clip.lane == firstPass + n - 2);
        CHECK(clip.muted == (firstPass + n - 1 != heard));
    }
}

}  // namespace

TEST_CASE("a loop recording commits a clip per pass on its own lane, every track in one revision",
          "[engine][record][loop]") {
    const std::uint64_t violations = rt::allocationViolations();
    constexpr Range range{2'003, 6'050};
    constexpr std::int64_t kFrom = 1'000;
    RecordRig rig;
    const std::int64_t started = startLoop(rig, range, kFrom, {"trk_mono", "trk_st"}, kFrom);
    protocol::RecordState during = rig.host->recordState();
    CHECK(during.loop == std::optional<protocol::RecordLoop>(protocol::RecordLoop{range.left, range.right}));
    REQUIRE(during.takes.size() == 2);
    const std::string mono = takesOf(rig, "trk_mono").at(0).takeId;
    const std::string stereo = takesOf(rig, "trk_st").at(0).takeId;
    for (std::uint64_t wrap = 1; wrap <= 3; ++wrap) {
        pumpUntilWraps(rig, wrap);
        during = rig.host->recordState();
        CHECK(during.recording);
        for (const protocol::RecordTakeState& take : during.takes) {
            CHECK(take.pass == static_cast<std::int64_t>(wrap) + 1);
            CHECK(take.startFrame == std::optional<std::int64_t>(kFrom - kOffset));
        }
    }
    const session::TakeManifest manifest =
        session::readTakeManifest(session::takeManifestPath(rig.fixture.session.bundlePath(), mono));
    CHECK(manifest.loop == std::optional<session::TakeLoop>(session::TakeLoop{range.left, range.right, 1}));
    CHECK(manifest.startPosition == std::optional<std::int64_t>(kFrom));
    rig.pump(8);  // into pass 4

    const std::size_t before = rig.revisions();
    REQUIRE(rig.fixture.doc().clipsOnTrack("trk_mono").empty());
    rig.host->record(false);
    CHECK(rig.host->transportState().playing);
    CHECK(rig.revisions() == before + 1);
    CHECK_FALSE(rig.host->recordState().loop.has_value());
    for (const protocol::RecordTakeState& take : rig.host->recordState().takes) {
        CHECK(take.pass == 4);
        CHECK(take.endedBy == std::optional<std::string>("stop"));
    }
    CHECK(clipsOfTake(rig, mono).size() == 4);
    checkLoopTake(rig, mono, range, kFrom - kOffset, kFrom, started, 3);
    checkLoopTake(rig, stereo, range, kFrom - kOffset, kFrom, started, 3);
    CHECK(rig.engine().underruns() == 0);
    CHECK(rt::allocationViolations() == violations);

    // Cycle is still on, so playback goes on over the range.
    pumpUntilWraps(rig, 4);
    // One undo removes all of it.
    rig.fixture.session.undo("test", "t");
    CHECK(rig.fixture.doc().clipsOnTrack("trk_mono").empty());
    CHECK(rig.fixture.doc().clipsOnTrack("trk_st").empty());
    CHECK(rig.fixture.doc().media("med_" + mono) == nullptr);
    CHECK(rig.fixture.doc().media("med_" + stereo) == nullptr);
}

TEST_CASE("punched in, every complete pass of a loop recording is exactly the range", "[engine][record][loop][punch]") {
    // The second range is shorter than the record offset, the third than a block.
    const Range range = GENERATE(Range{4'003, 8'050}, Range{4'003, 4'303}, Range{4'003, 4'103});
    INFO("range of " << range.length());
    constexpr std::int64_t kFrom = 2'000;
    RecordRig rig;
    rig.host->setPunch(true, false);
    const std::int64_t started = startLoop(rig, range, kFrom, {"trk_mono"}, kFrom);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.pump(static_cast<int>((range.left + 2 * range.length() + 1'000) / kBlock) + 4);
    rig.host->record(false);
    const std::vector<model::Clip> clips = clipsOfTake(rig, takeId);
    REQUIRE(clips.size() >= 3);
    for (std::size_t i = 0; i + 1 < clips.size(); ++i) {
        CHECK(clips[i].position.value == range.left);
        CHECK(clips[i].length == range.length());
    }
    const bool lastComplete = clips.back().length == range.length();
    checkLoopTake(rig, takeId, range, range.left, kFrom, started,
                  static_cast<std::int64_t>(clips.size()) - (lastComplete ? 0 : 1));
}

TEST_CASE("pre-roll and the count-in of a loop recording run once", "[engine][record][loop][preroll][countin]") {
    constexpr Range range{100'000, 104'100};
    constexpr std::int64_t kPlayFrom = range.left - kBar;
    RecordRig rig;
    rig.host->setPunch(true, false);
    rig.host->setPreroll(true, 1);
    rig.host->setCountIn(true, 1);
    const std::int64_t started = startLoop(rig, range, 50'000, {"trk_mono"}, kPlayFrom);
    CHECK(started == kBlock + kBar);  // one bar of count-in after the block pumped before
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    CHECK_FALSE(rig.host->recordState().takes[0].startFrame.has_value());
    pumpUntilWraps(rig, 3);
    rig.pump(4);
    // Nothing but the range since it was reached: no bar before a later pass.
    const std::int64_t played = rig.frames - started;
    CHECK(rig.engine().driver().playhead() == kPlayFrom + played - 3 * range.length());
    CHECK_FALSE(rig.engine().driver().countingIn());
    rig.host->record(false);
    checkLoopTake(rig, takeId, range, range.left, kPlayFrom, started, 3);
}

TEST_CASE("an impulse in the range comes back in every complete pass where it was played",
          "[engine][record][loop][latency]") {
    const bool punchIn = GENERATE(false, true);
    INFO("punch in " << punchIn);
    constexpr Range range{8'003, 12'105};  // around kImpulseAt
    RecordRig rig;
    rig.openInput();  // loopback: what is played comes back
    rig.exec(setLocators(range.left, range.right));
    rig.host->setCycle(true);
    rig.host->setPunch(punchIn, false);
    rig.host->arm("trk_mono", true);
    rig.host->locate(6'000);
    rig.settle();
    rig.host->record(true);
    rig.settle();
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    pumpUntilWraps(rig, 4);
    rig.pump(3);
    rig.host->record(false);
    const std::vector<model::Clip> clips = clipsOfTake(rig, takeId);
    REQUIRE(clips.size() == 5);
    const media::AudioBuffer audio = takeAudio(rig, clips[0]);
    for (std::size_t i = 0; i < 4; ++i) {
        INFO("pass " << i + 1);
        const auto first = audio.samples.begin() + static_cast<std::ptrdiff_t>(clips[i].sourceStart);
        const auto loudest = std::max_element(first, first + static_cast<std::ptrdiff_t>(clips[i].length),
                                              [](float a, float b) { return std::abs(a) < std::abs(b); });
        CHECK(std::abs(*loudest) > 0.1f);
        CHECK(std::llabs(clips[i].position.value + (loudest - first) - kImpulseAt) <= 1);
    }
}

TEST_CASE("a change of cycle or of the locators during a loop recording applies when it ends",
          "[engine][record][loop][cycle]") {
    constexpr Range range{2'003, 6'050};
    constexpr std::int64_t kFrom = 2'500;
    RecordRig rig;
    const std::int64_t started = startLoop(rig, range, kFrom, {"trk_mono"}, kFrom);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    pumpUntilWraps(rig, 1);
    rig.host->setCycle(false);
    pumpUntilWraps(rig, 2);
    rig.exec(setLocators(3'000, 5'000));
    CHECK(rig.host->recordState().loop ==
          std::optional<protocol::RecordLoop>(protocol::RecordLoop{range.left, range.right}));
    pumpUntilWraps(rig, 3);
    rig.host->setCycle(true);
    pumpUntilWraps(rig, 4);
    rig.pump(2);
    rig.host->record(false);
    checkLoopTake(rig, takeId, range, kFrom - kOffset, kFrom, started, 4);
    // From here the document's locators rule, with cycle on.
    pumpUntilWraps(rig, 5);
    CHECK(rig.engine().driver().playhead() >= 3'000);
    CHECK(rig.engine().driver().playhead() < 3'000 + kBlock);
    CHECK(rig.engine().underruns() == 0);
}

TEST_CASE("a loop recording started while cycling takes over the wrap, and its passes count from its start",
          "[engine][record][loop][cycle]") {
    constexpr Range range{2'003, 6'050};
    constexpr std::int64_t kFrom = 1'000;
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator(&counter);
    rig.exec(setLocators(range.left, range.right));
    rig.host->setCycle(true);
    rig.host->arm("trk_mono", true);
    rig.host->locate(kFrom);
    rig.settle();
    rig.host->play();
    rig.settle();
    const std::int64_t started = pumpUntilStarted(rig, kFrom);
    pumpUntilWraps(rig, 2);
    const std::int64_t at = rig.engine().driver().playhead();
    const std::int64_t wrapped = kFrom + rig.frames - started - at;  // the two ranges before it
    rig.host->record(true);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.pump(1);
    CHECK(rig.host->recordState().takes[0].pass == 1);
    pumpUntilWraps(rig, 4);
    CHECK(rig.host->recordState().takes[0].pass == 3);
    rig.pump(3);
    rig.host->record(false);
    checkLoopTake(rig, takeId, range, at - kOffset, kFrom, started + wrapped, 2);
    CHECK(rig.engine().underruns() == 0);
}

TEST_CASE("a recording from the right locator on, or without locators, is no loop", "[engine][record][loop][cycle]") {
    const bool locators = GENERATE(true, false);
    RecordRig rig;
    rig.openInput();
    if (locators) {
        rig.exec(setLocators(2'000, 6'000));
    }
    rig.host->setCycle(true);
    rig.host->arm("trk_mono", true);
    rig.host->locate(6'000);
    rig.settle();
    rig.host->record(true);
    rig.settle();
    CHECK_FALSE(rig.host->recordState().loop.has_value());
    rig.pumpUntil(12'000);
    CHECK(rig.engine().driver().cycleWraps() == 0);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    CHECK(rig.host->recordState().takes[0].pass == 1);
    CHECK_FALSE(session::readTakeManifest(session::takeManifestPath(rig.fixture.session.bundlePath(), takeId))
                    .loop.has_value());
    rig.host->record(false);
    const std::vector<model::Clip> clips = clipsOfTake(rig, takeId);
    REQUIRE(clips.size() == 1);
    CHECK(clips[0].position.value == 6'000 - kOffset);
    CHECK(clips[0].length >= 6'000 - kBlock);
    CHECK(clips[0].lane == 0);
    CHECK_FALSE(clips[0].muted);
    CHECK_FALSE(rig.engine().driver().captureActive());
}

// m6b-overflow-continue in a loop: the new take starts somewhere around the wrap;
// its pass is the one its first frame lands in, and its lanes go on from there.
TEST_CASE("a continuation take in a loop recording carries its pass and is cut by its own start",
          "[engine][record][loop][overflow]") {
    const int blocks = GENERATE(0, 1, 2, 3, 4, 5);  // pumped after the last tick before the wrap's
    INFO("overflow " << blocks << " blocks from the right locator");
    constexpr Range range{2'003, 6'050};
    constexpr std::int64_t kFrom = 1'000;
    RecordRig rig(&oneBlockRing);
    const std::int64_t started = startLoop(rig, range, kFrom, {"trk_mono"}, kFrom);
    const std::string first = rig.host->recordState().takes[0].takeId;
    pumpUntilWraps(rig, 1);
    while (rig.engine().driver().playhead() + (blocks + 1) * kBlock < range.right) {
        rig.pump(1);
    }
    overflowMono(rig, false);
    rig.service();
    std::vector<protocol::RecordTakeState> takes = rig.host->recordState().takes;
    REQUIRE(takes.size() == 2);
    const std::string second = takes[1].takeId;
    // The unwrapped position the next block's first frame lands at.
    const std::int64_t start = kFrom + rig.frames - started - kOffset;
    const std::int64_t pass = 2 + (start - range.right) / range.length();
    const std::int64_t place = start - (pass - 1) * range.length();
    REQUIRE((pass == 2 || pass == 3));
    rig.pump(1);
    const session::TakeManifest manifest =
        session::readTakeManifest(session::takeManifestPath(rig.fixture.session.bundlePath(), second));
    CHECK(manifest.loop == std::optional<session::TakeLoop>(session::TakeLoop{range.left, range.right, pass}));
    CHECK(manifest.startPosition == std::optional<std::int64_t>(place + kOffset));
    CHECK(rig.host->recordState().takes.at(1).startFrame == std::optional<std::int64_t>(place));
    pumpUntilWraps(rig, 4);
    rig.pump(3);

    const std::size_t before = rig.revisions();
    rig.host->record(false);
    CHECK(rig.revisions() == before + 1);
    checkLoopTake(rig, first, range, kFrom - kOffset, kFrom, started, 4);
    checkLoopTake(rig, second, range, start, kFrom, started, 4);
    CHECK(timeReferenceOf(rig, clipsOfTake(rig, second).at(0)) == place);
}

TEST_CASE("a loop recording a shutdown interrupts is recovered as its passes", "[engine][record][loop][recover]") {
    constexpr Range range{2'003, 6'050};
    constexpr std::int64_t kFrom = 1'000;
    RecordRig rig;
    const std::int64_t started = startLoop(rig, range, kFrom, {"trk_mono"}, kFrom);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    pumpUntilWraps(rig, 2);
    rig.pump(4);
    const std::size_t before = rig.revisions();
    rig.host->shutdown();
    CHECK(rig.revisions() == before);
    REQUIRE(rig.host->pendingTakes().size() == 1);
    const Recovered recovered = rig.recover(takeId, true);
    REQUIRE(recovered.revision != nullptr);
    CHECK(rig.revisions() == before + 1);
    checkLoopTake(rig, takeId, range, kFrom - kOffset, kFrom, started, 2);
    CHECK(rig.recover(takeId, true).revision == recovered.revision);
}

// ---- MIDI takes (m6b-midi-record) ------------------------------------------------
//
// Spec, "MIDI", MIDI recording. An instrument track trk_keys hears port 0, where
// the fake input "keys" opens; the callbacks are timed by a clock the test sets,
// one device buffer apart, so a key is played at a host time the test chooses. The
// MIDI recorders are drained by the host's tick, as the audio ones.

namespace {

constexpr std::int64_t kSecond = 1'000'000'000;
std::int64_t midiClock = 0;
std::int64_t midiClockNanos() noexcept {
    return midiClock;
}

std::string setMidiInput(const std::string& id, int port, int channel = 0) {
    return R"({"op":"track.set_midi_input","trackId":")" + id + R"(","input":{"port":)" + std::to_string(port) +
           R"(,"channel":)" + std::to_string(channel) + "}}";
}

std::string addInstrument(const std::string& id) {
    return R"({"op":"track.add","trackId":")" + id + R"(","name":")" + id + R"(","channels":2,"kind":"instrument"})";
}

struct MidiRig {
    std::shared_ptr<host::FakeMidiDevices> midi = std::make_shared<host::FakeMidiDevices>(
        std::vector<host::MidiDeviceInfo>{{"keys", "Keys"}, {"pads", "Pads"}});
    std::int64_t deviceRate;
    RecordRig rig;
    int callbacks = 0;

    explicit MidiRig(const std::function<void(EngineHostOptions&)>& adjust = {}, std::int64_t rate = 0)
        : deviceRate(rate > 0 ? rate : 48'000),
          rig(
              [this, adjust](EngineHostOptions& options) {
                  options.midiDevices = midi;
                  options.playback.callbackClock = &midiClockNanos;
                  options.playback.midiCapture.recorder.writerThread = false;  // the host's tick drains
                  options.playback.midiCapture.recorder.checkpointInterval = std::chrono::milliseconds(0);
                  if (adjust) {
                      adjust(options);
                  }
              },
              rate) {
        rig.exec(addInstrument("trk_keys"));
        rig.exec(setMidiInput("trk_keys", 0));
        rig.host->selectMidiInputs({"keys"});
        pump(2);
    }

    std::int64_t timeOf(int callback) const { return kSecond + std::int64_t{callback} * kBlock * kSecond / deviceRate; }

    // Callback `callbacks`, at its time: what is played before it lands in it.
    void pump(int blocks, std::vector<float>* capture = nullptr) {
        for (int b = 0; b < blocks; ++b) {
            midiClock = timeOf(callbacks++);
            rig.pump(1, capture);
        }
    }
    void settle() {
        for (int i = 0; i < 1'000 && rig.engine().transport().pendingLocate(); ++i) {
            pump(1);
        }
        REQUIRE_FALSE(rig.engine().transport().pendingLocate());
    }
    // A key at `time`, which must not be before the last callback's.
    void play(std::int64_t time, std::uint8_t status, std::uint8_t key, std::uint8_t velocity = 100,
              const std::string& id = "keys") {
        host::FakeMidiDevice* const from = midi->device(id);
        REQUIRE(from != nullptr);
        from->send(host::MidiInputEvent{time, {status, key, velocity}, 3});
    }
    // A key now: it lands in the next callback.
    void playNow(std::uint8_t status, std::uint8_t key, std::uint8_t velocity = 100) {
        play(timeOf(callbacks - 1) + 1'000, status, key, velocity);
    }
};

std::vector<protocol::RecordTakeState> takesOfKind(const RecordRig& rig, const std::string& kind) {
    std::vector<protocol::RecordTakeState> out;
    for (const protocol::RecordTakeState& take : rig.host->recordState().takes) {
        if (take.kind == kind) {
            out.push_back(take);
        }
    }
    return out;
}

std::vector<model::MidiClip> midiClipsOfTake(const RecordRig& rig, const std::string& takeId) {
    std::vector<model::MidiClip> clips;
    for (int n = 1;; ++n) {
        const model::MidiClip* clip =
            rig.fixture.doc().midiClip("mclp_" + takeId + (n == 1 ? std::string() : "_" + std::to_string(n)));
        if (clip == nullptr) {
            return clips;
        }
        clips.push_back(*clip);
    }
}

}  // namespace

TEST_CASE("record.arm takes an instrument track on an open MIDI input, no audio input needed",
          "[engine][record][midi][arm]") {
    MidiRig m;
    CHECK_FALSE(m.rig.host->status().device->input.has_value());
    const protocol::RecordState armed = m.rig.host->arm("trk_keys", true);
    CHECK(armed.armed == std::vector<std::string>{"trk_keys"});
    CHECK(codeOf([&] { m.rig.host->arm("trk_nope", true); }) == "not_found");
    m.rig.exec(addInstrument("trk_bare"));  // no midiInput
    CHECK(codeOf([&] { m.rig.host->arm("trk_bare", true); }) == "no_input");
    m.rig.exec(setMidiInput("trk_bare", 1));  // port 1 holds no open input
    CHECK(codeOf([&] { m.rig.host->arm("trk_bare", true); }) == "no_input");
    m.rig.host->selectMidiInputs({"keys", "pads"});
    CHECK(m.rig.host->arm("trk_bare", true).armed == std::vector<std::string>{"trk_bare", "trk_keys"});
    m.rig.host->arm("trk_bare", false);
    // An audio track still needs its audio input.
    CHECK(codeOf([&] { m.rig.host->arm("trk_mono", true); }) == "no_input");

    // Only MIDI armed: transport.record needs no audio input.
    const protocol::TransportState recording = m.rig.host->record(true);
    CHECK(recording.recording);
    m.settle();
    const protocol::RecordState state = m.rig.host->recordState();
    REQUIRE(state.takes.size() == 1);
    CHECK(state.takes[0].kind == "midi");
    CHECK(state.takes[0].trackId == "trk_keys");
    CHECK(codeOf([&] { m.rig.host->arm("trk_bare", true); }) == "invalid_state");  // while recording
    m.rig.host->record(false);
}

TEST_CASE("at most 16 instrument tracks are armed, one per MIDI capture slot", "[engine][record][midi][arm]") {
    MidiRig m;
    for (int i = 0; i < 16; ++i) {
        const std::string id = std::string("trk_k") + (i < 10 ? "0" : "") + std::to_string(i);
        m.rig.exec(addInstrument(id));
        m.rig.exec(setMidiInput(id, 0));
        if (i < 15) {
            m.rig.host->arm(id, true);
        } else {
            m.rig.host->arm("trk_keys", true);  // the sixteenth
            CHECK(codeOf([&] { m.rig.host->arm(id, true); }) == "invalid_state");
        }
    }
    CHECK(m.rig.host->recordState().armed.size() == 16);
}

TEST_CASE("a MIDI take records beside the audio takes and every take commits in one revision",
          "[engine][record][midi]") {
    const std::uint64_t violations = rt::allocationViolations();
    MidiRig m;
    m.rig.openInput();
    m.rig.host->arm("trk_mono", true);
    m.rig.host->arm("trk_keys", true);
    const std::size_t before = m.rig.revisions();
    m.rig.host->record(true);
    m.settle();
    m.pump(4);
    REQUIRE(takesOfKind(m.rig, "audio").size() == 1);
    REQUIRE(takesOfKind(m.rig, "midi").size() == 1);
    const std::string audioTake = takesOfKind(m.rig, "audio")[0].takeId;
    const std::string midiTake = takesOfKind(m.rig, "midi")[0].takeId;
    // The manifest is durable before any event.
    const session::TakeManifest manifest =
        session::readTakeManifest(session::takeManifestPath(m.rig.fixture.session.bundlePath(), midiTake));
    CHECK(manifest.kind == session::TakeKind::midi);
    CHECK(manifest.channels == 0);
    m.playNow(0x90, 60);
    m.pump(4);
    m.playNow(0x80, 60, 0);
    m.pump(4);
    const protocol::RecordTakeState during = takesOfKind(m.rig, "midi")[0];
    CHECK(during.startFrame.has_value());
    CHECK(during.durableFrames > 0);
    CHECK(m.rig.revisions() == before);
    m.rig.host->record(false);
    CHECK(m.rig.revisions() == before + 1);
    CHECK(opsOf(m.rig.fixture.session.history().head()) ==
          std::vector<std::string>{"clip.place", "media.add", "midi_clip.place"});
    REQUIRE(m.rig.fixture.doc().clip("clp_" + audioTake) != nullptr);
    const model::MidiClip* clip = m.rig.fixture.doc().midiClip("mclp_" + midiTake);
    REQUIRE(clip != nullptr);
    CHECK(clip->trackId == "trk_keys");
    REQUIRE(clip->events.size() == 2);
    CHECK(clip->events[0].status == 0x90);
    CHECK(clip->events[1].status == 0x80);
    for (const protocol::RecordTakeState& take : m.rig.host->recordState().takes) {
        CHECK(take.endedBy == std::optional<std::string>("stop"));
    }
    const fs::path bundle = m.rig.fixture.session.bundlePath();
    CHECK(fs::exists(bundle / "trash" / (midiTake + ".midi")));
    CHECK(session::pendingTakes(bundle).empty());
    m.rig.fixture.session.undo("test", "t");
    CHECK(m.rig.fixture.doc().clip("clp_" + audioTake) == nullptr);
    CHECK(m.rig.fixture.doc().midiClip("mclp_" + midiTake) == nullptr);
    CHECK(rt::allocationViolations() == violations);
}

TEST_CASE("every end of a recording ends its MIDI takes", "[engine][record][midi][early]") {
    const std::string end = GENERATE(std::string("stop"), std::string("record"), std::string("locate"),
                                     std::string("punch-out"), std::string("device"));
    INFO("ended by " << end);
    MidiRig m;
    m.rig.exec(setLocators(4 * kBlock, 40 * kBlock));
    if (end == "punch-out") {
        m.rig.host->setPunch(false, true);
    }
    m.rig.host->arm("trk_keys", true);
    const std::size_t before = m.rig.revisions();
    m.rig.host->record(true);
    m.settle();
    m.pump(2);
    m.playNow(0x90, 60);
    m.pump(4);
    if (end == "stop") {
        m.rig.host->stop();
    } else if (end == "record") {
        m.rig.host->record(false);
    } else if (end == "locate") {
        m.rig.host->locate(0);
    } else if (end == "punch-out") {
        for (int i = 0; i < 200 && m.rig.host->recordState().recording; ++i) {
            m.pump(1);
        }
    } else {
        m.rig.device->reportLost();
        m.rig.service();
    }
    const protocol::RecordState ended = m.rig.host->recordState();
    CHECK_FALSE(ended.recording);
    REQUIRE(ended.takes.size() == 1);
    CHECK(ended.takes[0].endedBy == std::optional<std::string>(end == "device" ? "device" : "stop"));
    CHECK(m.rig.revisions() == before + 1);
    const model::MidiClip* clip = m.rig.fixture.doc().midiClip("mclp_" + ended.takes[0].takeId);
    REQUIRE(clip != nullptr);
    REQUIRE(clip->events.size() == 2);
    CHECK(clip->events[1] == model::MidiEvent{clip->length, 0x80, 60, 0x40});  // sounding at the end
    CHECK(session::pendingTakes(m.rig.fixture.session.bundlePath()).empty());
}

// Spec, MIDI recording, The window: under a punch-out an audio take keeps what lies
// before the right locator and a MIDI take the events before it, whichever of the
// two windows (one record offset apart) passes first, and whenever the tick lands.
TEST_CASE("a punch-out ends audio and MIDI takes recorded together each at the right locator",
          "[engine][record][midi][punch]") {
    // Below one callback (the audio window passes first) and above it (the MIDI one).
    const int inputLatency = GENERATE(kInputLatency, 4 * kBlock + 64);
    // The right locator at every phase of a callback, so that the two windows end in
    // different callbacks for some of them.
    const std::int64_t kRight = 40 * kBlock + GENERATE(std::int64_t{0}, std::int64_t{64}, std::int64_t{128},
                                                       std::int64_t{192});
    INFO("input latency " << inputLatency << ", right " << kRight);
    constexpr std::int64_t kLeft = 4 * kBlock;
    MidiRig m;
    m.rig.inputLatency = inputLatency;
    m.rig.openInput();
    // 960 BPM: a tick is 1.5625 samples.
    m.rig.exec(R"({"op":"session.set_tempo","tempo":[{"ticks":"0","milliBpm":960000}]})");
    m.rig.exec(setLocators(kLeft, kRight));
    m.rig.host->setPunch(true, true);
    m.rig.host->arm("trk_mono", true);
    m.rig.host->arm("trk_keys", true);
    m.rig.host->record(true);
    m.settle();
    m.pump(12);  // past the punch-in
    m.playNow(0x90, 60);  // held over the punch-out
    for (int i = 0; i < 4'000 && m.rig.host->recordState().recording; ++i) {
        m.pump(1);
    }
    REQUIRE_FALSE(m.rig.host->recordState().recording);
    const std::vector<protocol::RecordTakeState> audio = takesOfKind(m.rig, "audio");
    const std::vector<protocol::RecordTakeState> midi = takesOfKind(m.rig, "midi");
    REQUIRE(audio.size() == 1);
    REQUIRE(midi.size() == 1);
    CHECK(audio[0].endedBy == std::optional<std::string>("stop"));
    CHECK(midi[0].endedBy == std::optional<std::string>("stop"));
    const model::Clip* clip = m.rig.fixture.doc().clip("clp_" + audio[0].takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->position.value == kLeft);
    CHECK(clip->length == kRight - kLeft);
    const model::MidiClip* keys = m.rig.fixture.doc().midiClip("mclp_" + midi[0].takeId);
    REQUIRE(keys != nullptr);
    const time::TempoMap tempo = time::TempoMap::constant(960'000);
    const auto tick = [&](std::int64_t sample) { return tempo.toMusic(time::AudioTime{sample}, 48'000).ticks; };
    CHECK(keys->position.ticks == tick(kLeft));
    CHECK(keys->position.ticks + keys->length == tick(kRight));
    REQUIRE(keys->events.size() == 2);
    CHECK(keys->events[1] == model::MidiEvent{keys->length, 0x80, 60, 0x40});  // sounding at the punch-out
}

TEST_CASE("a lost MIDI input records nothing more and its take goes on", "[engine][record][midi][early]") {
    MidiRig m;
    m.rig.host->arm("trk_keys", true);
    m.rig.host->record(true);
    m.settle();
    m.pump(2);
    m.playNow(0x90, 60);
    m.pump(2);
    m.midi->device("keys")->lose();
    m.pump(4);
    CHECK(m.rig.host->recordState().recording);
    CHECK(m.rig.host->recordState().armed == std::vector<std::string>{"trk_keys"});
    const std::string takeId = m.rig.host->recordState().takes[0].takeId;
    m.rig.host->record(false);
    const model::MidiClip* clip = m.rig.fixture.doc().midiClip("mclp_" + takeId);
    REQUIRE(clip != nullptr);
    // The note-on, and the all-notes-off the input's loss ended its channel with.
    REQUIRE_FALSE(clip->events.empty());
    CHECK(clip->events[0].status == 0x90);
    // The recording's end does not disarm it: it stays armed with its port closed.
    CHECK(m.rig.host->recordState().armed == std::vector<std::string>{"trk_keys"});
    m.pump(2);
    CHECK(m.rig.host->recordState().armed == std::vector<std::string>{"trk_keys"});
}

// Spec, MIDI recording, Arming: an armed instrument track whose port closes or is
// lost stays armed and records nothing more, also while stopped.
TEST_CASE("an armed instrument track whose MIDI input closes while stopped stays armed and records nothing",
          "[engine][record][midi][early]") {
    MidiRig m;
    m.rig.host->arm("trk_keys", true);
    const bool lose = GENERATE(false, true);
    if (lose) {
        m.midi->device("keys")->lose();
    } else {
        m.rig.host->selectMidiInputs({});
    }
    m.pump(2);
    CHECK(m.rig.host->recordState().armed == std::vector<std::string>{"trk_keys"});
    const std::size_t before = m.rig.revisions();
    m.rig.host->record(true);  // armed: not nothing_armed
    m.settle();
    m.pump(4);
    const protocol::RecordState during = m.rig.host->recordState();
    CHECK(during.recording);
    CHECK(during.armed == std::vector<std::string>{"trk_keys"});
    m.rig.host->record(false);
    CHECK(m.rig.revisions() == before);  // a take with no event commits nothing
    m.pump(2);
    CHECK(m.rig.host->recordState().armed == std::vector<std::string>{"trk_keys"});
    // Its port opens again: it records again, without a new arm.
    m.rig.host->selectMidiInputs({"keys"});
    m.pump(2);
    m.rig.host->record(true);
    m.settle();
    m.pump(2);
    m.playNow(0x90, 60);
    m.pump(2);
    const std::string takeId = takesOfKind(m.rig, "midi").at(0).takeId;
    m.rig.host->record(false);
    CHECK(m.rig.fixture.doc().midiClip("mclp_" + takeId) != nullptr);
}

TEST_CASE("disarming an instrument track whose MIDI input closed disarms it", "[engine][record][midi][early]") {
    MidiRig m;
    m.rig.host->arm("trk_keys", true);
    m.rig.host->selectMidiInputs({});
    m.pump(2);
    m.rig.host->arm("trk_keys", false);
    CHECK(m.rig.host->recordState().armed.empty());
    CHECK(codeOf([&] { m.rig.host->record(true); }) == "no_input");  // nothing armed, and no audio input
}

TEST_CASE("a MIDI take whose file cannot be written ends the recording as disk", "[engine][record][midi][early]") {
    struct FullDisk final : realtime::MidiTakeSink {
        void append(std::span<const media::MidiTakeRecord>) override {
            throw std::runtime_error("no space left on the device");
        }
    };
    MidiRig m([](EngineHostOptions& options) {
        options.playback.midiCapture.recorder.sinkFactory = [](const fs::path&) { return std::make_unique<FullDisk>(); };
    });
    m.rig.host->arm("trk_keys", true);
    m.rig.host->record(true);
    m.settle();
    m.playNow(0x90, 60);
    m.pump(6);
    const protocol::RecordState ended = m.rig.host->recordState();
    CHECK_FALSE(ended.recording);
    REQUIRE(ended.takes.size() == 1);
    CHECK(ended.takes[0].endedBy == std::optional<std::string>("disk"));
}

TEST_CASE("a full MIDI outbox drops and counts in the record state, and the take goes on",
          "[engine][record][midi][overflow]") {
    MidiRig m([](EngineHostOptions& options) { options.playback.midiCapture.recorder.outboxEvents = 4; });
    m.rig.host->arm("trk_keys", true);
    m.rig.host->record(true);
    m.settle();
    m.pump(2);
    for (int i = 0; i < 6; ++i) {
        m.playNow(0xB0, 1, static_cast<std::uint8_t>(i));
    }
    m.pump(1);
    const protocol::RecordState during = m.rig.host->recordState();
    CHECK(during.recording);
    REQUIRE(during.takes.size() == 1);
    CHECK(during.takes[0].overflows == 2);
    CHECK_FALSE(during.takes[0].endedBy.has_value());
    m.pump(2);
    m.rig.host->record(false);
    const protocol::RecordState ended = m.rig.host->recordState();
    CHECK(ended.takes[0].overflows == 2);
    CHECK(ended.takes[0].endedBy == std::optional<std::string>("stop"));
    const model::MidiClip* clip = m.rig.fixture.doc().midiClip("mclp_" + ended.takes[0].takeId);
    REQUIRE(clip != nullptr);
    CHECK(clip->events.size() == 4);
}

TEST_CASE("while recording, a track's MIDI input cannot change nor the track go", "[engine][record][midi][guard]") {
    MidiRig m;
    m.rig.host->arm("trk_keys", true);
    m.rig.host->record(true);
    m.settle();
    m.pump(2);
    m.playNow(0x90, 60);  // a take with no event commits nothing
    m.pump(2);
    const std::size_t before = m.rig.revisions();
    CHECK(codeOf([&] { m.rig.fixture.exec(setMidiInput("trk_keys", 1)); }) == "track_recording");
    CHECK(codeOf([&] { m.rig.fixture.exec(R"({"op":"track.set_midi_input","trackId":"trk_keys","input":null})"); }) ==
          "track_recording");
    CHECK(codeOf([&] { m.rig.fixture.exec(R"({"op":"track.remove","trackId":"trk_keys"})"); }) == "track_recording");
    CHECK(m.rig.revisions() == before);
    m.rig.host->record(false);
    CHECK(m.rig.revisions() == before + 1);
}

// The latency model: a key struck when the performer hears frame p lands at the
// tick of p, or of a frame next to it, whatever the record position was found by.
// p is the frame of an impulse the test places; the host time it is heard is that
// of the device frame it leaves at plus the device's output latency.
TEST_CASE("a key struck as frame p is heard lands at the tick of p", "[engine][record][midi][latency]") {
    struct Mode {
        bool punchIn;
        bool preroll;
        bool countIn;
        std::int64_t rate;
    };
    const Mode mode = GENERATE(Mode{false, false, false, 0}, Mode{true, false, false, 0}, Mode{false, true, false, 0},
                               Mode{false, false, true, 0}, Mode{true, true, true, 0}, Mode{false, false, false, 44'100},
                               Mode{true, false, true, 44'100});
    INFO("punch in " << mode.punchIn << ", pre-roll " << mode.preroll << ", count-in " << mode.countIn << ", device rate "
                     << mode.rate);
    constexpr std::int64_t kHeard = 200'000;  // p
    constexpr std::int64_t kFrom = 180'000;
    constexpr std::int64_t kLeft = 190'000;
    MidiRig m({}, mode.rate);
    // 960 BPM: a tick is 1.5625 samples.
    m.rig.exec(R"({"op":"session.set_tempo","tempo":[{"ticks":"0","milliBpm":960000}]})");
    m.rig.exec(R"({"op":"clip.place","clipId":"clp_p","trackId":"trk_src","mediaId":"med_imp","position":{"domain":"audio","value":")" +
               std::to_string(kHeard) + R"("},"sourceStart":"0","length":"100"})");
    m.rig.exec(setLocators(kLeft, kLeft + 100'000));
    m.rig.host->setPunch(mode.punchIn, false);
    m.rig.host->setPreroll(mode.preroll, 1);
    m.rig.host->setCountIn(mode.countIn, 1);
    m.rig.host->arm("trk_keys", true);
    m.rig.host->locate(kFrom);
    m.settle();
    m.rig.host->record(true);
    m.settle();

    // The callback whose output holds the impulse, and where in it.
    int at = -1;
    std::int64_t frame = -1;
    float peak = 0.0f;
    std::vector<float> previous;
    for (int i = 0; i < 20'000 && at < 0; ++i) {
        std::vector<float> out;
        m.pump(1, &out);
        if (m.rig.engine().driver().playhead() < kHeard - 4 * kBlock) {
            continue;
        }
        for (std::size_t j = 0; j < out.size(); ++j) {
            if (std::fabs(out[j]) > 0.3f) {
                at = m.callbacks - 1;
                break;
            }
        }
        previous = out;
    }
    REQUIRE(at >= 0);
    std::vector<float> next;
    m.pump(1, &next);  // the impulse may reach into the next block through SRC
    for (std::size_t j = 0; j < previous.size() + next.size(); ++j) {
        const float v = std::fabs(j < previous.size() ? previous[j] : next[j - previous.size()]);
        if (v > peak) {
            peak = v;
            frame = static_cast<std::int64_t>(j);
        }
    }
    const std::int64_t heardAt = m.timeOf(at) + (frame + kOutputLatency) * kSecond / m.deviceRate;
    while (m.timeOf(m.callbacks) <= heardAt) {
        m.pump(1);
    }
    m.play(heardAt, 0x90, 60);
    m.pump(4);
    m.playNow(0x80, 60, 0);
    m.pump(4);
    const std::string takeId = m.rig.host->recordState().takes.at(0).takeId;
    m.rig.host->record(false);
    const model::MidiClip* clip = m.rig.fixture.doc().midiClip("mclp_" + takeId);
    REQUIRE(clip != nullptr);
    const std::int64_t recordAt = mode.punchIn ? kLeft : kFrom;
    const time::TempoMap tempo = time::TempoMap::constant(960'000);
    const auto tick = [&](std::int64_t sample) { return tempo.toMusic(time::AudioTime{sample}, 48'000).ticks; };
    CHECK(clip->position.ticks == tick(recordAt));
    REQUIRE_FALSE(clip->events.empty());
    const std::int64_t landed = clip->position.ticks + clip->events[0].tick;
    INFO("landed at tick " << landed << ", p is tick " << tick(kHeard));
    CHECK(landed >= tick(kHeard - 1));
    CHECK(landed <= tick(kHeard + 1));
}

TEST_CASE("a MIDI loop recording commits a clip per pass on its lane, the heard pass unmuted",
          "[engine][record][midi][loop]") {
    constexpr std::int64_t kLeft = 8 * kBlock;
    constexpr std::int64_t kRight = 24 * kBlock;
    MidiRig m;
    m.rig.exec(setLocators(kLeft, kRight));
    m.rig.host->setCycle(true);
    m.rig.host->arm("trk_keys", true);
    m.rig.host->locate(kLeft);
    m.settle();
    m.rig.host->record(true);
    m.settle();
    CHECK(m.rig.host->recordState().loop == std::optional<protocol::RecordLoop>(protocol::RecordLoop{kLeft, kRight}));
    for (std::uint64_t wrap = 1; wrap <= 3; ++wrap) {
        for (int i = 0; i < 4'000 && m.rig.engine().driver().cycleWraps() < wrap; ++i) {
            m.pump(1);
        }
        m.pump(4);
        m.playNow(0x90, static_cast<std::uint8_t>(60 + wrap));
        m.pump(1);
        m.playNow(0x80, static_cast<std::uint8_t>(60 + wrap), 0);
        CHECK(m.rig.host->recordState().takes.at(0).pass == static_cast<std::int64_t>(wrap) + 1);
    }
    m.pump(2);  // into pass 4, which does not reach the right locator
    const std::string takeId = m.rig.host->recordState().takes.at(0).takeId;
    const std::size_t before = m.rig.revisions();
    m.rig.host->record(false);
    CHECK(m.rig.revisions() == before + 1);
    const std::vector<model::MidiClip> clips = midiClipsOfTake(m.rig, takeId);
    REQUIRE(clips.size() == 4);
    for (std::size_t n = 0; n < clips.size(); ++n) {
        INFO("pass " << n + 1);
        CHECK(clips[n].lane == n);
        CHECK(clips[n].muted == (n != 2));  // the last complete pass is heard
        if (n > 0) {
            CHECK(clips[n].position.ticks == clips[1].position.ticks);
        }
    }
    CHECK(clips[0].events.empty());
    for (std::size_t n = 1; n < 4; ++n) {
        REQUIRE(clips[n].events.size() >= 1);
        CHECK(clips[n].events[0].data1 == 60 + n);
    }
    m.rig.fixture.session.undo("test", "t");
    CHECK(midiClipsOfTake(m.rig, takeId).empty());
}

// ---- the device's buffer size and rate (Protocol v0 item 44, m5c-engine-device-config) ----
//
// The rig's devices report one opened buffer of input and output latency, so the
// record offset, the MIDI record offset and the monitored round trip all move with
// the size a selection asks for.

namespace {

protocol::DeviceConfigRequest sized(int frames, std::optional<std::int64_t> rate = std::nullopt) {
    protocol::DeviceConfigRequest request;
    request.bufferFrames = frames;
    request.sampleRate = rate;
    return request;
}

// Selects the manual device with its own input at `frames` (and `rate`) and pumps
// that one from now on.
void openSized(RecordRig& rig, int frames, std::optional<std::int64_t> rate = std::nullopt) {
    const protocol::DeviceInfo opened = rig.host->selectDeviceWithConfig("manual", std::string("manual"), sized(frames, rate));
    REQUIRE(opened.bufferFrames == frames);
    rig.device = rig.made.back();
    rig.frames = 0;
}

// Records the source's impulse on `trackId` from the start and returns the take.
std::string recordImpulse(RecordRig& rig, const std::string& trackId) {
    rig.host->locate(0);
    rig.settle();
    rig.host->arm(trackId, true);
    rig.host->record(true);
    rig.settle();
    rig.pumpUntil(kImpulseAt + 8'000);
    const std::string takeId = rig.host->recordState().takes.at(0).takeId;
    rig.host->record(false);
    rig.host->arm(trackId, false);
    return takeId;
}

// siann_test_plugin (64 frames of latency) on the source's track: what the
// performer hears plays 64 frames late.
void insertLatentPlugin(RecordRig& rig) {
    REQUIRE(rig.host->approve("clap", SIANN_TEST_PLUGIN_CLAP, true).approved);
    protocol::PluginInstantiateRequest request;
    request.slotId = "slt_1";
    request.trackId = "trk_src";
    request.index = 0;
    request.descriptor = protocol::PluginDescriptorInfo{"clap", "", "", SIANN_TEST_PLUGIN_CLAP};
    const protocol::PluginInstantiateResult loaded = rig.host->instantiate(request);
    REQUIRE(loaded.latencyFrames == 64);
    json::Object descriptor{{"format", json::Value(loaded.descriptor.format)},
                            {"uid", json::Value(loaded.descriptor.uid)},
                            {"name", json::Value(loaded.descriptor.name)},
                            {"path", json::Value(loaded.descriptor.path)}};
    const json::Value insert(json::Object{{"op", json::Value("plugin.insert")},
                                          {"trackId", json::Value("trk_src")},
                                          {"index", json::Value(0)},
                                          {"slotId", json::Value("slt_1")},
                                          {"descriptor", json::Value(std::move(descriptor))},
                                          {"stateBlob", json::Value(nullptr)}});
    rig.fixture.session.commit({command::Command::fromJson(insert)}, "test", "t");
    rig.host->settle(*rig.fixture.doc().pluginSlot("slt_1"), true);
    rig.host->auditionPort()->mainCommitted();
    for (int i = 0; i < 200; ++i) {
        rig.pump(1);
        const graph::PreparedGraph* live = rig.engine().driver().liveGraph();
        if (live != nullptr && live->totalLatency() == 64) {
            break;
        }
    }
    REQUIRE(rig.engine().driver().liveGraph() != nullptr);
    REQUIRE(rig.engine().driver().liveGraph()->totalLatency() == 64);
}

}  // namespace

TEST_CASE("takes recorded at two buffer sizes in one host land where they were played",
          "[engine][record][latency][device_config]") {
    RecordRig rig;
    rig.latencyFollowsBuffer = true;
    std::vector<std::int64_t> roundTrips;
    for (const auto& [frames, trackId] : {std::pair<int, std::string>{128, "trk_mono"}, {512, "trk_st"}}) {
        INFO(frames << " frames");
        openSized(rig, frames);
        const protocol::EngineStatus status = rig.host->status();
        REQUIRE(status.device.has_value());
        CHECK(status.device->bufferFrames == frames);
        CHECK(status.device->inputLatencyFrames == frames);
        CHECK(status.device->outputLatencyFrames == frames);
        const realtime::LatencyReport report = rig.engine().driver().latency();
        CHECK(report.recordOffsetFrames == 2 * frames);
        // The output's terms and one callback of the size it opened.
        CHECK(report.midiRecordOffsetFrames == 2 * frames);
        REQUIRE(status.monitorRoundTripFrames.has_value());
        roundTrips.push_back(*status.monitorRoundTripFrames);
        const std::string takeId = recordImpulse(rig, trackId);
        CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
    }
    // Exactly the change of the device's two terms.
    CHECK(roundTrips[1] - roundTrips[0] == 2 * (512 - 128));
}

TEST_CASE("a take through a latent insert lands where it was played after the size changed",
          "[engine][record][latency][device_config][plugin]") {
    RecordRig rig([](EngineHostOptions& options) {
        options.pluginDirs = {fs::path(SIANN_TEST_PLUGIN_CLAP).parent_path().string()};
    });
    rig.latencyFollowsBuffer = true;
    openSized(rig, 128);
    insertLatentPlugin(rig);
    openSized(rig, 512);
    REQUIRE(rig.engine().driver().liveGraph() != nullptr);
    CHECK(rig.engine().driver().liveGraph()->totalLatency() == 64);
    CHECK(rig.engine().driver().latency().recordOffsetFrames == 2 * 512 + 64);
    const std::string takeId = recordImpulse(rig, "trk_mono");
    CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
    rig.host->shutdown();
}

TEST_CASE("a take recorded at a device rate other than the session's lands where it was played",
          "[engine][record][latency][device_config][src]") {
    RecordRig rig;
    rig.latencyFollowsBuffer = true;
    openSized(rig, 512, 44'100);
    REQUIRE(rig.host->status().device.has_value());
    CHECK(rig.host->status().device->sampleRate == 44'100);
    CHECK(rig.engine().resampling().active);
    const std::string takeId = recordImpulse(rig, "trk_mono");
    CHECK(std::llabs(impulsePlacement(rig, takeId) - kImpulseAt) <= 1);
}

TEST_CASE("a new buffer size while recording ends the take, commits it and prunes the arms",
          "[engine][record][device_config]") {
    RecordRig rig;
    host::AudioDeviceDetails details;
    details.sampleRates = {44'100, 48'000};
    details.bufferSizes = {128, 256, 512};
    rig.details = details;
    rig.latencyFollowsBuffer = true;  // a loopback a 512-frame buffer fits in
    rig.openInput();
    rig.host->arm("trk_mono", true);
    rig.host->arm("trk_st", true);
    rig.host->record(true);
    rig.settle();
    rig.pump(16);
    const std::size_t before = rig.revisions();

    SECTION("an accepted size") {
        // The one-channel input keeps the mono track armed, not the stereo one.
        const protocol::DeviceInfo opened =
            rig.host->selectDeviceWithConfig("manual", std::string("mic"), sized(512));
        CHECK(opened.bufferFrames == 512);
        CHECK_FALSE(rig.host->transportState().recording);
        CHECK(rig.host->transportState().armed == std::vector<std::string>{"trk_mono"});
    }
    SECTION("a refused size") {
        CHECK(codeOf([&] { rig.host->selectDeviceWithConfig("manual", std::string("mic"), sized(100)); }) ==
              "device_open_failed");
        CHECK_FALSE(rig.host->transportState().recording);
        // The device that ran before is back with its two inputs, and so are both arms.
        REQUIRE(rig.host->status().device.has_value());
        CHECK(rig.host->status().device->bufferFrames == kBlock);
        CHECK(rig.host->transportState().armed == std::vector<std::string>{"trk_mono", "trk_st"});
    }
    const protocol::RecordState ended = rig.host->recordState();
    REQUIRE(ended.takes.size() == 2);
    for (const protocol::RecordTakeState& take : ended.takes) {
        INFO(take.trackId);
        CHECK(take.endedBy == std::optional<std::string>("stop"));
        CHECK(rig.fixture.doc().clip("clp_" + take.takeId) != nullptr);
    }
    CHECK(rig.revisions() == before + 1);
}

// ---- the test tone and the device-input meters around recording (m5c-engine-io) -------

namespace {

// RecordRig's manual device with its input open, monitoring off on the recorded
// track (so the loopback does not reach the master) and trk_mono armed.
void armedWithoutMonitor(RecordRig& rig) {
    rig.openInput();
    rig.exec(setMonitor("trk_mono", "off"));
    rig.host->arm("trk_mono", true);
}

bool anyNonZero(const std::vector<float>& samples, std::size_t from = 0) {
    return std::any_of(samples.begin() + static_cast<std::ptrdiff_t>(std::min(from, samples.size())), samples.end(),
                       [](float v) { return v != 0.0f; });
}

}  // namespace

TEST_CASE("a test tone is refused while recording and while its takes are committed", "[engine][record][io]") {
    HeldWorker worker;
    RecordRig rig([&](EngineHostOptions& options) { worker.attach(options); });
    armedWithoutMonitor(rig);
    rig.host->record(true);
    rig.settle();
    rig.pump(4);
    CHECK(codeOf([&] { rig.host->testTone(0, 2); }) == "invalid_state");
    rig.host->record(false);
    REQUIRE(rig.host->recordState().committing);
    CHECK(codeOf([&] { rig.host->testTone(0, 2); }) == "invalid_state");
    worker.release();
    rig.service();
    CHECK_FALSE(rig.host->recordState().committing);
    CHECK(rig.host->testTone(0, 2).first == 0);
}

TEST_CASE("a recording that starts while a test tone sounds ends the tone with its fade-out",
          "[engine][record][io]") {
    const auto run = [](bool tone) {
        RecordRig rig;
        armedWithoutMonitor(rig);
        rig.pump(4);
        if (tone) {
            rig.host->testTone(0, 2);
        }
        std::vector<float> out;
        rig.pump(20, &out);
        const std::size_t recordAt = out.size();
        rig.host->record(true);
        rig.settle();
        rig.pump(40, &out);
        CHECK_FALSE(rig.engine().driver().testToneSounding());
        rig.host->record(false);
        return std::pair{out, recordAt};
    };
    const auto [with, at] = run(true);
    const auto [without, at2] = run(false);
    REQUIRE(at == at2);
    REQUIRE(with.size() == without.size());
    CHECK(anyNonZero(with, at - kBlock));  // the tone sounded until the recording
    const std::size_t fade = 480;                     // 10 ms at 48 kHz
    float tail = 0.0f;
    for (std::size_t i = at; i < at + fade; ++i) {
        tail = std::max(tail, std::abs(with[i] - without[i]));
    }
    CHECK(tail > 0.0f);  // its fade-out
    for (std::size_t i = at + fade + kBlock; i < with.size(); ++i) {
        REQUIRE(with[i] == without[i]);  // then the master only
    }
}

TEST_CASE("a take recorded right after a refused test tone holds no tone", "[engine][record][io]") {
    constexpr std::int64_t kFrom = 60'000;  // the source's impulse is long past
    RecordRig rig;
    armedWithoutMonitor(rig);
    rig.host->locate(kFrom);
    rig.settle();
    rig.pump(1);
    rig.host->record(true);
    rig.settle();
    CHECK(codeOf([&] { rig.host->testTone(0, 2); }) == "invalid_state");
    std::vector<float> out;
    rig.pump(60, &out);
    const std::string takeId = rig.host->recordState().takes[0].takeId;
    rig.host->record(false);
    CHECK_FALSE(anyNonZero(out));  // nothing at the output, so nothing came back in
    const model::Clip* clip = rig.fixture.doc().clip("clp_" + takeId);
    REQUIRE(clip != nullptr);
    const media::AudioBuffer audio = takeAudio(rig, *clip);
    REQUIRE(audio.info.frames > 0);
    CHECK_FALSE(anyNonZero(audio.samples));
}

TEST_CASE("an offline render made while a test tone sounds is bit-identical to one without",
          "[engine][record][io][render]") {
    RecordRig rig;
    const fs::path bundle = rig.fixture.session.bundlePath();
    const model::Document& doc = rig.fixture.doc();
    const engine::RenderOptions range{0, 20'000, kBlock};
    const media::AudioBuffer plain = engine::renderOffline(doc, engine::loadMedia(doc, bundle), range);
    rig.host->testTone(0, 2);
    rig.pump(2);
    REQUIRE(rig.engine().driver().testToneSounding());
    const media::AudioBuffer during = engine::renderOffline(doc, engine::loadMedia(doc, bundle), range);
    CHECK(during.samples == plain.samples);
}

TEST_CASE("the host meters every open input without arming, after the armed tracks' entries",
          "[engine][record][io][meters]") {
    const std::uint64_t violations = rt::allocationViolations();
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator([](int channel, std::int64_t) { return 0.2f * static_cast<float>(channel + 1); });
    protocol::ServerOptions serverOptions = protocol::testing::manualOptions();
    serverOptions.transportPort = rig.host.get();
    protocol::testing::Harness harness(rig.fixture.session, serverOptions);
    const protocol::ConnectionId listener = harness.authed(true);
    const protocol::ConnectionId realtimeConnection = harness.realtimeAuthed();
    rig.host->attachPublisher(harness.server.realtime(), harness.server.events());

    const auto legend = [&] {
        harness.server.pump();
        std::vector<std::string> entities;
        std::string epoch;
        for (const json::Value& event : harness.events(listener)) {
            if (event.find("type")->asString() == "meters.legend") {
                epoch = event.find("epoch")->asString();
                entities.clear();
                for (const json::Value& entity : event.find("entities")->asArray()) {
                    entities.push_back(entity.asString());
                }
            }
        }
        return std::pair{entities, epoch};
    };
    // The newest frame's reading of `entity` (peak, rms of channel 0).
    const auto reading = [&](const std::string& entity) -> std::optional<std::pair<float, float>> {
        const std::vector<std::string> entities = legend().first;
        const auto frames = harness.transport.binary(realtimeConnection);
        for (auto it = frames.rbegin(); it != frames.rend(); ++it) {
            if (auto decoded = protocol::decodeMeterFrame(*it)) {
                for (const protocol::MeterFrameEntry& entry : decoded->entries) {
                    if (entities.at(entry.entityIndex) == entity) {
                        return std::pair{entry.peak[0], entry.rms[0]};
                    }
                }
                return std::nullopt;
            }
        }
        return std::nullopt;
    };
    rig.pump(2);
    const auto [graphLegend, epoch] = legend();

    // Nothing armed: the two inputs of the open device.
    CHECK(rig.host->setInputMeters(true) == 2);
    rig.pump(3);
    auto [entities, sameEpoch] = legend();
    CHECK(sameEpoch == epoch);
    std::vector<std::string> expected = graphLegend;
    expected.push_back("device_input:0");
    expected.push_back("device_input:1");
    CHECK(entities == expected);
    for (int c = 0; c < 2; ++c) {
        const auto value = reading("device_input:" + std::to_string(c));
        REQUIRE(value.has_value());
        CHECK(std::abs(value->first - 0.2f * static_cast<float>(c + 1)) < 1e-6f);
        CHECK(std::abs(value->second - 0.2f * static_cast<float>(c + 1)) < 1e-6f);
    }

    // Armed: the track's entry comes first, its values as without device meters.
    rig.host->arm("trk_st", true);
    rig.pump(3);
    expected = graphLegend;
    expected.push_back("input:trk_st");
    expected.push_back("device_input:0");
    expected.push_back("device_input:1");
    CHECK(legend().first == expected);
    const auto withMeters = rig.host->inputMeter("trk_st");
    CHECK(rig.host->setInputMeters(false) == 0);
    rig.pump(3);
    expected.resize(graphLegend.size() + 1);
    CHECK(legend().first == expected);
    CHECK_FALSE(rig.engine().driver().deviceInputMetering());
    const auto withoutMeters = rig.host->inputMeter("trk_st");
    REQUIRE(withMeters.has_value());
    REQUIRE(withoutMeters.has_value());
    CHECK(withMeters->peak == withoutMeters->peak);
    CHECK(withMeters->rms == withoutMeters->rms);
    CHECK(rt::allocationViolations() == violations);
}

TEST_CASE("input meters stay on across a device selection and rebind, and none without an input",
          "[engine][record][io][meters]") {
    RecordRig rig;
    CHECK(rig.host->setInputMeters(true) == 0);  // launched without an input
    CHECK_FALSE(rig.engine().driver().deviceInputMetering());
    rig.openInput();
    CHECK(rig.engine().driver().deviceInputMetering());
    rig.maxInputs = 1;
    rig.host->selectDeviceWithInput("manual", std::string("manual"));
    rig.device = rig.made.back();
    rig.pump(2);
    CHECK(rig.engine().driver().deviceInputMetering());
    CHECK(rig.engine().driver().deviceInputChannels() == 1);
    RecordFixture other;
    rig.host->rebind(other.session);
    CHECK(rig.engine().driver().deviceInputMetering());
    CHECK(rig.host->setInputMeters(false) == 0);
    CHECK_FALSE(rig.engine().driver().deviceInputMetering());
}

TEST_CASE("the host's input meters start from silence when switched on again and on a newly selected input",
          "[engine][record][io][meters]") {
    float level = 0.7f;
    RecordRig rig;
    rig.openInput();
    rig.device->setInputGenerator([&level](int, std::int64_t) { return level; });
    CHECK(rig.host->setInputMeters(true) == 2);
    rig.pump(3);
    CHECK(rig.host->setInputMeters(false) == 0);
    rig.pump(2);
    level = 0.0f;
    CHECK(rig.host->setInputMeters(true) == 2);
    const auto silentOf = [&](int channel) {
        CAPTURE(channel);
        const auto reading = rig.host->deviceInputMeter(channel);
        REQUIRE(reading.has_value());
        CHECK(reading->peak[0] == 0.0f);
        CHECK(reading->rms[0] == 0.0f);
    };
    silentOf(0);  // before the first block of this run
    rig.pump(1);
    silentOf(0);
    silentOf(1);  // never taken before: no held peak of the earlier run

    // A new input: the loud one's last block and held peak are gone.
    level = 0.7f;
    rig.pump(2);
    rig.host->selectDeviceWithInput("manual", std::string("manual"));
    rig.device = rig.made.back();  // no generator: silence
    REQUIRE(rig.engine().driver().deviceInputMetering());
    silentOf(0);
    rig.pump(1);
    silentOf(0);
    silentOf(1);
}

// ---- m6c-bounce: render.bounce waits for a recording and its commit -------------------

TEST_CASE("render.bounce is recording on the host while a recording runs or its takes commit, before anything stops",
          "[engine][record][bounce]") {
    HeldWorker worker;
    RecordRig rig([&](EngineHostOptions& options) { worker.attach(options); });
    protocol::BounceSpec spec;
    spec.frames = 4'096;
    spec.targets = {"mix"};
    const auto code = [&] {
        try {
            (void)rig.host->beginBounce(spec);
        } catch (const protocol::BouncePortError& error) {
            return error.code();
        }
        return std::string("none");
    };
    (void)startTwoTakes(rig);
    CHECK(code() == "recording");
    CHECK(rig.host->recordState().recording);  // the recording runs on
    CHECK_FALSE(rig.engine().bouncing());
    CHECK(rig.engine().driver().state() == realtime::DriverState::realtime);
    rig.pump(2);

    (void)rig.host->record(false);
    REQUIRE(worker.held.size() == 1);
    REQUIRE(rig.host->recordState().committing);
    CHECK(code() == "recording");
    CHECK_FALSE(rig.engine().bouncing());
    CHECK(rig.engine().driver().state() == realtime::DriverState::realtime);

    // Committed: the bounce runs.
    worker.release();
    rig.pump(2);
    REQUIRE_FALSE(rig.host->recordState().committing);
    (void)rig.host->stop();
    rig.pump(2);
    auto render = rig.host->beginBounce(spec);
    REQUIRE(render != nullptr);
    const std::atomic<bool> cancel{false};
    (void)render->render(cancel, {});
    rig.host->endBounce();
    CHECK(rig.engine().driver().state() == realtime::DriverState::realtime);
}
