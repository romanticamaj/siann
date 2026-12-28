#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <random>
#include <set>
#include <string>
#include <vector>

#include "plugin_double.hpp"
#include "siann/engine/offline.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"

namespace fs = std::filesystem;
using siann::command::Command;
using siann::engine::EngineError;
using siann::engine::MediaLibrary;
using siann::engine::RenderOptions;
using siann::engine::documentEnd;
using siann::engine::loadMedia;
using siann::engine::renderOffline;
using siann::media::AudioBuffer;
using siann::media::AudioInfo;
using siann::model::Document;
using siann::session::Session;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-engine-test-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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

// A stereo file: an impulse of 1.0 at frame `at` in both channels, else silence.
fs::path writeImpulse(const fs::path& file, std::int64_t frames, std::int64_t at, int channels = 2) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{channels, 48'000, frames};
    buffer.samples.assign(static_cast<std::size_t>(frames * channels), 0.0f);
    for (int c = 0; c < channels; ++c) {
        buffer.samples[static_cast<std::size_t>(at * channels + c)] = 1.0f;
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

struct Fixture {
    TempDir dir;
    Session session;

    Fixture()
        : session(Session::create(dir.path() / "Song.siann", Document::create("Song", 48'000), "test", "t0")) {
        siann::session::importMedia(session, writeImpulse(dir.path() / "impulse.wav", 100, 10), "med_imp", "test", "t1");
        session.commit({cmd(R"({"op":"track.add","trackId":"trk_a","name":"A","channels":2})"),
                        cmd(R"({"op":"track.add","trackId":"trk_b","name":"B","channels":2})")},
                       "test", "t2");
    }

    void exec(const std::string& json) { session.commit({cmd(json)}, "test", "t"); }
    const Document& doc() const { return session.history().head().document; }
    MediaLibrary library() const { return loadMedia(doc(), session.bundlePath()); }
};

float left(const AudioBuffer& b, std::int64_t frame) {
    return b.samples[static_cast<std::size_t>(frame * 2)];
}
float right(const AudioBuffer& b, std::int64_t frame) {
    return b.samples[static_cast<std::size_t>(frame * 2 + 1)];
}

std::size_t nonZero(const AudioBuffer& b) {
    std::size_t n = 0;
    for (const float s : b.samples) {
        if (s != 0.0f) {
            ++n;
        }
    }
    return n;
}

const char* kPlaceA =
    R"({"op":"clip.place","clipId":"clp_a","trackId":"trk_a","mediaId":"med_imp",
        "position":{"domain":"audio","value":"1000"},"sourceStart":"0","length":"100"})";

}  // namespace

TEST_CASE("A clip renders at its timeline position", "[engine]") {
    Fixture f;
    f.exec(kPlaceA);
    CHECK(documentEnd(f.doc()) == 1'100);
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(out.info.channels == 2);
    CHECK(out.info.sampleRate == 48'000);
    CHECK(out.info.frames == 1'100);
    CHECK(left(out, 1'010) == 1.0f);
    CHECK(right(out, 1'010) == 1.0f);
    CHECK(nonZero(out) == 2);
}

TEST_CASE("Track gain, pan and mute shape the output", "[engine]") {
    Fixture f;
    f.exec(kPlaceA);
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})");
    AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(std::abs(left(out, 1'010) - 0.501187f) < 1e-5f);

    f.exec(R"({"op":"track.set_pan","trackId":"trk_a","pan":5000})");
    out = renderOffline(f.doc(), f.library());
    CHECK(std::abs(left(out, 1'010) - 0.5f * 0.501187f) < 1e-5f);
    CHECK(std::abs(right(out, 1'010) - 0.501187f) < 1e-5f);

    f.exec(R"({"op":"track.set_mute","trackId":"trk_a","mute":true})");
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);
}

TEST_CASE("Clip gain and minus infinity", "[engine]") {
    Fixture f;
    f.exec(kPlaceA);
    f.exec(R"({"op":"clip.set_gain","clipId":"clp_a","gainMilliDb":-2147483648})");
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);
}

TEST_CASE("Solo silences tracks that are not soloed", "[engine]") {
    Fixture f;
    f.exec(kPlaceA);
    f.exec(R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med_imp",
        "position":{"domain":"audio","value":"2000"},"sourceStart":"0","length":"100"})");
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 4);
    f.exec(R"({"op":"track.set_solo","trackId":"trk_b","solo":true})");
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(nonZero(out) == 2);
    CHECK(left(out, 2'010) == 1.0f);
}

TEST_CASE("Music time positions follow the tempo map", "[engine]") {
    Fixture f;
    f.exec(R"({"op":"clip.place","clipId":"clp_m","trackId":"trk_a","mediaId":"med_imp",
        "position":{"domain":"music","value":"1920"},"sourceStart":"0","length":"100"})");
    AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(left(out, 24'000 + 10) == 1.0f);  // one quarter at 120 BPM

    f.exec(R"({"op":"session.set_tempo","tempo":[{"ticks":"0","milliBpm":60000}]})");
    out = renderOffline(f.doc(), f.library());
    CHECK(left(out, 48'000 + 10) == 1.0f);  // the clip moves with the tempo
}

TEST_CASE("Trimming and render ranges", "[engine]") {
    Fixture f;
    f.exec(R"({"op":"clip.place","clipId":"clp_a","trackId":"trk_a","mediaId":"med_imp",
        "position":{"domain":"audio","value":"1000"},"sourceStart":"5","length":"20"})");
    AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(out.info.frames == 1'020);
    CHECK(left(out, 1'005) == 1.0f);  // media frame 10 sits at 1000 + (10 - 5)

    out = renderOffline(f.doc(), f.library(), RenderOptions{1'000, 10, 4});
    CHECK(out.info.frames == 10);
    CHECK(left(out, 5) == 1.0f);
    CHECK(nonZero(out) == 2);

    f.exec(R"({"op":"clip.trim","clipId":"clp_a","sourceStart":"11","length":"20"})");
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);  // the impulse is trimmed away
}

TEST_CASE("Rendering is deterministic and independent of block size", "[engine]") {
    Fixture f;
    f.exec(kPlaceA);
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-1234})");
    f.exec(R"({"op":"track.set_pan","trackId":"trk_a","pan":-3333})");
    const AudioBuffer a = renderOffline(f.doc(), f.library(), RenderOptions{0, -1, 512});
    const AudioBuffer b = renderOffline(f.doc(), f.library(), RenderOptions{0, -1, 37});
    CHECK(a.samples == b.samples);
    const Document reloaded = Document::fromJson(f.doc().toJson());
    CHECK(renderOffline(reloaded, f.library()).samples == a.samples);
}

TEST_CASE("Missing or altered media files are reported", "[engine]") {
    Fixture f;
    f.exec(kPlaceA);
    const auto* media = f.doc().media("med_imp");
    const fs::path file = siann::session::mediaPath(f.session.bundlePath(), media->contentHash);

    std::string bytes = siann::io::readFile(file);
    bytes[bytes.size() - 1] ^= 0x01;
    siann::io::writeFileAtomic(file, bytes);
    try {
        (void)f.library();
        FAIL("expected media_hash_mismatch");
    } catch (const EngineError& error) {
        CHECK(error.code() == "media_hash_mismatch");
    }

    fs::remove(file);
    try {
        (void)f.library();
        FAIL("expected media_missing");
    } catch (const EngineError& error) {
        CHECK(error.code() == "media_missing");
    }
}

TEST_CASE("An empty session renders nothing", "[engine]") {
    Fixture f;
    CHECK(documentEnd(f.doc()) == 0);
    CHECK(renderOffline(f.doc(), f.library()).info.frames == 0);
    CHECK_THROWS_AS(renderOffline(f.doc(), f.library(), RenderOptions{-1, 10, 512}), EngineError);
}

#include "support/flac_test_encoder.hpp"

TEST_CASE("FLAC media renders like WAV media", "[engine][flac]") {
    Fixture f;
    std::vector<std::int16_t> samples(2 * 32, 0);
    samples[2 * 5] = 16'384;      // left, frame 5: 0.5
    samples[2 * 5 + 1] = -16'384; // right, frame 5: -0.5
    const fs::path source = f.dir.path() / "hit.flac";
    siann::io::writeFileAtomic(source, siann::test::encodeFlac16(2, 48'000, samples));
    siann::session::importMedia(f.session, source, "med_hit", "test", "t");
    f.exec(R"({"op":"clip.place","clipId":"clp_f","trackId":"trk_a","mediaId":"med_hit",
        "position":{"domain":"audio","value":"100"},"sourceStart":"0","length":"32"})");
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(left(out, 105) == 0.5f);
    CHECK(right(out, 105) == -0.5f);
    CHECK(nonZero(out) == 2);
}

// ---- m5b-engine-master: the master gain on the master bus ---------------------

namespace {

// A stereo file whose every sample differs, so a scaled render shows anywhere.
fs::path writeRamp(const fs::path& file, std::int64_t frames) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{2, 48'000, frames};
    for (std::int64_t i = 0; i < frames; ++i) {
        buffer.samples.push_back(static_cast<float>(i % 997) / 1'000.0f);
        buffer.samples.push_back(-static_cast<float>(i % 631) / 700.0f);
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

// Two gained, panned tracks summing on the master.
void mixSession(Fixture& f) {
    siann::session::importMedia(f.session, writeRamp(f.dir.path() / "ramp.wav", 3'000), "med_ramp", "test", "t");
    f.exec(R"({"op":"clip.place","clipId":"clp_a","trackId":"trk_a","mediaId":"med_ramp",
        "position":{"domain":"audio","value":"0"},"sourceStart":"0","length":"3000"})");
    f.exec(R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med_ramp",
        "position":{"domain":"audio","value":"500"},"sourceStart":"100","length":"2000"})");
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-1234})");
    f.exec(R"({"op":"track.set_pan","trackId":"trk_b","pan":-3333})");
}

std::string setMaster(std::int32_t milliDb) {
    return R"({"op":"master.set_gain","gainMilliDb":)" + std::to_string(milliDb) + "}";
}

// The offline graph as it was before the master gain: per track clips and a
// fader into the master bus, which is the output.
AudioBuffer renderWithoutMasterNode(const Document& document, const MediaLibrary& library) {
    using namespace siann::graph;
    GraphBuilder builder;
    const NodeId bus = builder.add(std::make_unique<BusNode>(2), "master");
    for (const siann::engine::FlatTrack& flat : siann::engine::flattenClips(document)) {
        std::vector<ClipPlayerNode::Clip> clips;
        for (const siann::engine::FlatClip& clip : flat.clips) {
            clips.push_back(ClipPlayerNode::Clip{clip.timelineStart, clip.sourceStart, clip.length, clip.gain,
                                                 library.media.at(clip.media->contentHash)});
        }
        const NodeId player = builder.add(std::make_unique<ClipPlayerNode>(flat.track->channels, std::move(clips)),
                                          flat.track->id + ".clips");
        const NodeId fader = builder.add(std::make_unique<TrackFaderNode>(flat.track->channels, flat.track->gain.milliDb,
                                                                          flat.track->pan, flat.track->mute,
                                                                          flat.soloSilenced),
                                         flat.track->id + ".fader");
        builder.connect(player, fader);
        builder.connect(fader, bus);
    }
    builder.setOutput(bus);
    auto graph = std::move(builder).compile(512);
    return siann::engine::renderGraph(*graph, 0, documentEnd(document), document.root().sampleRate);
}

}  // namespace

TEST_CASE("A render at master -6 dB is the 0 dB render scaled sample for sample", "[engine][master]") {
    Fixture f;
    mixSession(f);
    const AudioBuffer unity = renderOffline(f.doc(), f.library());
    REQUIRE(nonZero(unity) > 1'000);
    f.exec(setMaster(-6'000));
    REQUIRE(f.doc().master() != nullptr);
    const AudioBuffer scaled = renderOffline(f.doc(), f.library());
    REQUIRE(scaled.samples.size() == unity.samples.size());
    const float g = siann::graph::gainFromMilliDb(-6'000);
    std::size_t mismatches = 0;
    for (std::size_t i = 0; i < unity.samples.size(); ++i) {
        if (scaled.samples[i] != unity.samples[i] * g) {
            ++mismatches;
        }
    }
    CHECK(mismatches == 0);
    CHECK(scaled.samples != unity.samples);
    // Independent of block size, as every render is.
    CHECK(renderOffline(f.doc(), f.library(), RenderOptions{0, -1, 37}).samples == scaled.samples);
}

TEST_CASE("A master at minus infinity renders silence", "[engine][master]") {
    Fixture f;
    mixSession(f);
    f.exec(setMaster(INT32_MIN));
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(out.info.frames == documentEnd(f.doc()));
    CHECK(nonZero(out) == 0);
}

TEST_CASE("A document without the master renders bit-identically to the graph without a master gain",
          "[engine][master]") {
    Fixture f;
    mixSession(f);
    REQUIRE(f.doc().master() == nullptr);
    const AudioBuffer reference = renderWithoutMasterNode(f.doc(), f.library());
    CHECK(renderOffline(f.doc(), f.library()).samples == reference.samples);
    // Set and set back to 0 dB: the same document, the same render.
    f.exec(setMaster(-6'000));
    f.exec(setMaster(0));
    REQUIRE(f.doc().master() == nullptr);
    CHECK(renderOffline(f.doc(), f.library()).samples == reference.samples);
    // A master of +24 dB clips nothing in a float render: exactly the scaled sum.
    f.exec(setMaster(24'000));
    const AudioBuffer loud = renderOffline(f.doc(), f.library());
    const float g = siann::graph::gainFromMilliDb(24'000);
    for (std::size_t i = 0; i < reference.samples.size(); i += 101) {
        CHECK(loud.samples[i] == reference.samples[i] * g);
    }
}

// ---- m5b-engine-buses-sends: buses, sends, PDC, mute and solo ----------------

namespace {

using siann::test::DoublePlugin;

// Stereo noise, so a misaligned sum cannot pass for an aligned one.
fs::path writeNoise(const fs::path& file, std::int64_t frames) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{2, 48'000, frames};
    buffer.samples.resize(static_cast<std::size_t>(frames * 2));
    std::mt19937 rng(11);
    std::uniform_real_distribution<float> dist(-0.5f, 0.5f);
    for (float& s : buffer.samples) {
        s = dist(rng);
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

// The slots' nodes: a DoublePlugin per slot id (latency, gain); others pass through.
class Plugins final : public siann::engine::PluginNodeSource {
public:
    std::unique_ptr<siann::graph::Node> pluginNode(const siann::model::PluginSlot& slot, int channels) const override {
        const auto it = plugins.find(slot.id);
        if (it == plugins.end()) {
            return nullptr;
        }
        return std::make_unique<siann::graph::PluginNode>(*it->second, channels, 48'000, false);
    }
    std::map<std::string, DoublePlugin*> plugins;
};

std::string busInsert(const std::string& slotId, const std::string& busId) {
    return R"({"op":"plugin.insert","busId":")" + busId + R"(","index":9,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"double"},"stateBlob":null})";
}

std::string trackInsert(const std::string& slotId, const std::string& trackId) {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":9,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"double"},"stateBlob":null})";
}

std::string addBus(const std::string& id) {
    return R"({"op":"bus.add","busId":")" + id + R"(","name":")" + id + R"("})";
}

std::string routeTrack(const std::string& trackId, const std::string& busId) {
    return R"({"op":"track.set_output","trackId":")" + trackId + R"(","output":{"busId":")" + busId + R"("}})";
}

std::string routeBus(const std::string& busId, const std::string& to) {
    return R"({"op":"bus.set_output","busId":")" + busId + R"(","output":{"busId":")" + to + R"("}})";
}

std::string addSend(const std::string& id, const std::string& trackId, const std::string& busId, bool pre,
                    bool enabled = true) {
    return R"({"op":"send.add","sendId":")" + id + R"(","trackId":")" + trackId + R"(","busId":")" + busId +
           R"(","pre":)" + (pre ? "true" : "false") + R"(,"enabled":)" + (enabled ? "true" : "false") + "}";
}

// Noise on trk_a from frame 100 (trk_b stays empty unless a test places a clip).
void noiseSession(Fixture& f) {
    siann::session::importMedia(f.session, writeNoise(f.dir.path() / "noise.wav", 4'000), "med_n", "test", "t");
    f.exec(R"({"op":"clip.place","clipId":"clp_n","trackId":"trk_a","mediaId":"med_n",
        "position":{"domain":"audio","value":"100"},"sourceStart":"0","length":"4000"})");
}

AudioBuffer renderWith(const Document& doc, const MediaLibrary& library, const Plugins* plugins,
                       std::int64_t frames = 5'000) {
    auto graph = siann::engine::compileDocument(doc, library, 128, plugins);
    return siann::engine::renderGraph(*graph, 0, frames, 48'000);
}

float worstDifference(const AudioBuffer& a, const AudioBuffer& b) {
    REQUIRE(a.samples.size() == b.samples.size());
    float worst = 0.0f;
    for (std::size_t i = 0; i < a.samples.size(); ++i) {
        worst = std::max(worst, std::abs(a.samples[i] - b.samples[i]));
    }
    return worst;
}

}  // namespace

TEST_CASE("PDC null: a latent track insert and a send to a bus with a latent insert", "[engine][buses][pdc]") {
    for (const bool pre : {false, true}) {
        INFO("pre-fader " << pre);
        Fixture f;
        noiseSession(f);
        f.exec(addBus("bus_fx"));
        f.exec(addSend("snd_1", "trk_a", "bus_fx", pre));
        f.exec(trackInsert("slt_t", "trk_a"));
        f.exec(busInsert("slt_b", "bus_fx"));
        const AudioBuffer reference = renderWith(f.doc(), f.library(), nullptr);
        REQUIRE(nonZero(reference) > 1'000);
        DoublePlugin onTrack(333);
        DoublePlugin onBus(200);
        Plugins plugins;
        plugins.plugins = {{"slt_t", &onTrack}, {"slt_b", &onBus}};
        auto graph = siann::engine::compileDocument(f.doc(), f.library(), 128, &plugins);
        CHECK(graph->totalLatency() == 533);
        const AudioBuffer latent = siann::engine::renderGraph(*graph, 0, 5'000, 48'000);
        CHECK(worstDifference(latent, reference) == 0.0f);
        CHECK(onBus.calls.load() > 0);
    }
}

TEST_CASE("PDC null: a three-level bus chain with a latent insert on each level nulls against a direct copy",
          "[engine][buses][pdc]") {
    Fixture f;
    noiseSession(f);
    const AudioBuffer direct = renderOffline(f.doc(), f.library(), RenderOptions{0, 5'000, 128});
    for (const char* id : {"bus_1", "bus_2", "bus_3"}) {
        f.exec(addBus(id));
    }
    f.exec(routeTrack("trk_a", "bus_1"));
    f.exec(routeBus("bus_1", "bus_2"));
    f.exec(routeBus("bus_2", "bus_3"));
    f.exec(trackInsert("slt_0", "trk_a"));
    f.exec(busInsert("slt_1", "bus_1"));
    f.exec(busInsert("slt_2", "bus_2"));
    f.exec(busInsert("slt_3", "bus_3"));
    DoublePlugin l0(100);
    DoublePlugin l1(150);
    DoublePlugin l2(200);
    DoublePlugin l3(250);
    Plugins plugins;
    plugins.plugins = {{"slt_0", &l0}, {"slt_1", &l1}, {"slt_2", &l2}, {"slt_3", &l3}};
    auto graph = siann::engine::compileDocument(f.doc(), f.library(), 128, &plugins);
    CHECK(graph->totalLatency() == 700);
    const AudioBuffer chained = siann::engine::renderGraph(*graph, 0, 5'000, 48'000);
    CHECK(nonZero(chained) > 1'000);
    CHECK(worstDifference(chained, direct) <= 1e-6f);
    // Without plugins the chain is the direct copy too.
    CHECK(worstDifference(renderWith(f.doc(), f.library(), nullptr), direct) <= 1e-6f);
}

TEST_CASE("A post-fader send follows the track's gain and pan; a pre-fader send does not", "[engine][buses]") {
    for (const bool pre : {false, true}) {
        INFO("pre-fader " << pre);
        Fixture f;
        f.exec(kPlaceA);
        // Only the send reaches the master: the track's own output goes to a muted bus.
        f.exec(addBus("bus_dry"));
        f.exec(R"({"op":"bus.set_mute","busId":"bus_dry","mute":true})");
        f.exec(routeTrack("trk_a", "bus_dry"));
        f.exec(addBus("bus_fx"));
        f.exec(addSend("snd_1", "trk_a", "bus_fx", pre));
        f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-6000})");
        f.exec(R"({"op":"track.set_pan","trackId":"trk_a","pan":5000})");
        const AudioBuffer out = renderOffline(f.doc(), f.library());
        if (pre) {
            CHECK(left(out, 1'010) == 1.0f);
            CHECK(right(out, 1'010) == 1.0f);
        } else {
            CHECK(std::abs(left(out, 1'010) - 0.5f * 0.501187f) < 1e-5f);
            CHECK(std::abs(right(out, 1'010) - 0.501187f) < 1e-5f);
        }
        CHECK(nonZero(out) == 2);
        // The send level and the bus fader scale it.
        f.exec(R"({"op":"send.set_level","sendId":"snd_1","levelMilliDb":-6000})");
        f.exec(R"({"op":"bus.set_gain","busId":"bus_fx","gainMilliDb":-6000})");
        const AudioBuffer quieter = renderOffline(f.doc(), f.library());
        const float g = siann::graph::gainFromMilliDb(-6000);
        CHECK(std::abs(right(quieter, 1'010) - right(out, 1'010) * g * g) < 1e-6f);
    }
}

TEST_CASE("Track mute silences both kinds of send; a disabled send and a muted bus contribute nothing",
          "[engine][buses]") {
    Fixture f;
    f.exec(kPlaceA);
    f.exec(addBus("bus_fx"));
    f.exec(addSend("snd_pre", "trk_a", "bus_fx", true));
    f.exec(addSend("snd_post", "trk_a", "bus_fx", false));
    const AudioBuffer both = renderOffline(f.doc(), f.library());
    CHECK(left(both, 1'010) == 3.0f);  // the direct path and two sends at unity
    f.exec(R"({"op":"track.set_mute","trackId":"trk_a","mute":true})");
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);
    f.exec(R"({"op":"track.set_mute","trackId":"trk_a","mute":false})");

    f.exec(R"({"op":"send.set_enabled","sendId":"snd_pre","enabled":false})");
    CHECK(left(renderOffline(f.doc(), f.library()), 1'010) == 2.0f);
    f.exec(R"({"op":"send.set_enabled","sendId":"snd_post","enabled":false})");
    CHECK(left(renderOffline(f.doc(), f.library()), 1'010) == 1.0f);
    f.exec(R"({"op":"send.set_enabled","sendId":"snd_pre","enabled":true})");
    f.exec(R"({"op":"bus.set_mute","busId":"bus_fx","mute":true})");
    CHECK(left(renderOffline(f.doc(), f.library()), 1'010) == 1.0f);
    // A track routed to a muted bus is silent at the master.
    f.exec(routeTrack("trk_a", "bus_fx"));
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);
}

TEST_CASE("Solo with buses and sends follows the Channels and I/O rules", "[engine][buses][solo]") {
    // trk_a at 1000 and trk_b at 2000, the same impulse.
    auto fixture = [](Fixture& f) {
        f.exec(kPlaceA);
        f.exec(R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med_imp",
            "position":{"domain":"audio","value":"2000"},"sourceStart":"0","length":"100"})");
        f.exec(addBus("bus_g"));
        f.exec(addBus("bus_fx"));
    };
    auto heard = [](const AudioBuffer& out, std::int64_t frame) { return left(out, frame) != 0.0f; };

    SECTION("a soloed bus keeps the channels that reach it; one that reaches none is silenced") {
        Fixture f;
        fixture(f);
        f.exec(routeTrack("trk_a", "bus_g"));
        f.exec(R"({"op":"bus.set_solo","busId":"bus_g","solo":true})");
        const AudioBuffer out = renderOffline(f.doc(), f.library());
        CHECK(heard(out, 1'010));
        CHECK_FALSE(heard(out, 2'010));
    }
    SECTION("a bus reached by a soloed track is not silenced") {
        Fixture f;
        fixture(f);
        f.exec(routeTrack("trk_a", "bus_g"));
        f.exec(routeBus("bus_g", "bus_fx"));
        f.exec(R"({"op":"track.set_solo","trackId":"trk_a","solo":true})");
        const AudioBuffer out = renderOffline(f.doc(), f.library());
        CHECK(left(out, 1'010) == 1.0f);
        CHECK_FALSE(heard(out, 2'010));
    }
    SECTION("an enabled send to a soloed bus keeps its track, direct path included; a disabled one does not") {
        Fixture f;
        fixture(f);
        f.exec(addSend("snd_b", "trk_b", "bus_fx", false));
        f.exec(R"({"op":"bus.set_solo","busId":"bus_fx","solo":true})");
        const AudioBuffer out = renderOffline(f.doc(), f.library());
        CHECK_FALSE(heard(out, 1'010));
        CHECK(left(out, 2'010) == 2.0f);  // direct and through the send
        f.exec(R"({"op":"send.set_enabled","sendId":"snd_b","enabled":false})");
        CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);
    }
    SECTION("a solo-silenced track silences its pre-fader send") {
        Fixture f;
        fixture(f);
        f.exec(addSend("snd_a", "trk_a", "bus_fx", true));
        f.exec(R"({"op":"track.set_solo","trackId":"trk_b","solo":true})");
        const AudioBuffer out = renderOffline(f.doc(), f.library());
        CHECK_FALSE(heard(out, 1'010));
        CHECK(heard(out, 2'010));
    }
    SECTION("the flatten step names the solo-silenced tracks and buses") {
        Fixture f;
        fixture(f);
        f.exec(routeTrack("trk_a", "bus_g"));
        f.exec(R"({"op":"bus.set_solo","busId":"bus_g","solo":true})");
        const auto silenced = siann::engine::soloSilencedRefs(f.doc());
        CHECK(silenced == std::set<std::string>{"bus:bus_fx", "track:trk_b"});
        f.exec(R"({"op":"bus.set_solo","busId":"bus_g","solo":false})");
        CHECK(siann::engine::soloSilencedRefs(f.doc()).empty());
    }
}

TEST_CASE("A document without buses renders bit-identically to the graph before buses", "[engine][buses]") {
    Fixture f;
    mixSession(f);
    f.exec(setMaster(-1500));
    const AudioBuffer before = renderOffline(f.doc(), f.library());
    // A bus added and removed leaves the same document and the same render.
    const auto hash = f.doc().documentHash();
    f.exec(addBus("bus_x"));
    f.exec(R"({"op":"bus.remove","busId":"bus_x"})");
    REQUIRE(f.doc().documentHash() == hash);
    CHECK(renderOffline(f.doc(), f.library()).samples == before.samples);
    // An unused bus adds nothing either.
    f.exec(addBus("bus_y"));
    CHECK(renderOffline(f.doc(), f.library()).samples == before.samples);
    // And the render matches the graph without buses at all (as before this feature).
    f.exec(setMaster(0));
    f.exec(R"({"op":"bus.remove","busId":"bus_y"})");
    CHECK(renderOffline(f.doc(), f.library()).samples == renderWithoutMasterNode(f.doc(), f.library()).samples);
}

// ---- m5b-engine-clip-fades: the offline render of faded clips ----------------

namespace {

constexpr double kFadeHalfPi = 1.57079632679489661923;

// A stereo file: DC (0.75 left, -0.5 right) or a sine of period 97 frames.
fs::path writeSignal(const fs::path& file, std::int64_t frames, bool sine) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{2, 48'000, frames};
    for (std::int64_t i = 0; i < frames; ++i) {
        const double phase = 2.0 * 3.14159265358979323846 * static_cast<double>(i % 97) / 97.0;
        buffer.samples.push_back(sine ? static_cast<float>(0.9 * std::sin(phase)) : 0.75f);
        buffer.samples.push_back(sine ? static_cast<float>(-0.6 * std::cos(phase)) : -0.5f);
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

// The spec's curve in double ("siann-graph and siann-engine", clip fades).
double curveOf(const std::string& curve, double x) {
    return curve == "linear" ? x : std::sin(x * kFadeHalfPi);
}

}  // namespace

TEST_CASE("The offline render of a faded clip equals the curve's formula within one LSB at 24 bit",
          "[engine][fades]") {
    constexpr std::int64_t kFrames = 6'000;
    constexpr std::int64_t kAt = 700;
    constexpr std::int64_t kFrom = 250;  // sourceStart
    constexpr std::int64_t kLength = 5'000;
    constexpr std::int64_t kIn = 1'201;
    constexpr std::int64_t kOut = 1'700;
    const double lsb = 1.0 / 8'388'608.0;  // 2^-23
    for (const bool sine : {false, true}) {
        for (const std::string inCurve : {"linear", "equal_power"}) {
            for (const std::string outCurve : {"linear", "equal_power"}) {
                INFO((sine ? "sine " : "dc ") << inCurve << " / " << outCurve);
                Fixture f;
                const fs::path file = writeSignal(f.dir.path() / "signal.wav", kFrames, sine);
                siann::session::importMedia(f.session, file, "med_sig", "test", "t");
                f.exec(R"({"op":"clip.place","clipId":"clp_f","trackId":"trk_a","mediaId":"med_sig",)"
                       R"("position":{"domain":"audio","value":")" + std::to_string(kAt) +
                       R"("},"sourceStart":")" + std::to_string(kFrom) + R"(","length":")" + std::to_string(kLength) +
                       R"("})");
                f.exec(R"({"op":"clip.set_gain","clipId":"clp_f","gainMilliDb":-3000})");
                const AudioBuffer plain = renderOffline(f.doc(), f.library());
                f.exec(R"({"op":"clip.set_fade","clipId":"clp_f","fadeIn":{"length":")" + std::to_string(kIn) +
                       R"(","curve":")" + inCurve + R"("},"fadeOut":{"length":")" + std::to_string(kOut) +
                       R"(","curve":")" + outCurve + R"("}})");
                const AudioBuffer out = renderOffline(f.doc(), f.library());
                REQUIRE(out.info.frames == kAt + kLength);

                const AudioBuffer media = siann::media::decodeWav(siann::io::readFile(file));
                const double gain = std::pow(10.0, -3'000.0 / 20'000.0);
                std::int64_t outsideMismatches = 0;
                double worst = 0.0;
                for (std::int64_t t = 0; t < out.info.frames; ++t) {
                    const std::int64_t n = t - kAt;
                    for (int c = 0; c < 2; ++c) {
                        const auto i = static_cast<std::size_t>(t * 2 + c);
                        double ref = 0.0;
                        if (n >= 0) {
                            double g = 1.0;
                            if (n < kIn) {
                                g *= curveOf(inCurve, static_cast<double>(n) / static_cast<double>(kIn));
                            }
                            const std::int64_t m = kLength - 1 - n;
                            if (m < kOut) {
                                g *= curveOf(outCurve, static_cast<double>(m) / static_cast<double>(kOut));
                            }
                            ref = static_cast<double>(media.samples[static_cast<std::size_t>((kFrom + n) * 2 + c)]) *
                                  gain * g;
                        }
                        worst = std::max(worst, std::abs(static_cast<double>(out.samples[i]) - ref));
                        if ((n < kIn || n >= kLength - kOut) == false && out.samples[i] != plain.samples[i]) {
                            ++outsideMismatches;
                        }
                    }
                }
                CHECK(worst <= lsb);
                CHECK(outsideMismatches == 0);
                // The fade changed something, and silences the clip's first and last frames.
                CHECK(out.samples != plain.samples);
                CHECK(left(out, kAt) == 0.0f);
                CHECK(right(out, kAt + kLength - 1) == 0.0f);
            }
        }
    }
}

// ---- m5b-engine-monitoring: a monitored track routed through buses and sends ----

namespace {

using siann::graph::AudioBufferView;
using siann::graph::BusNode;
using siann::graph::ClipPlayerNode;
using siann::graph::FakeLatencyNode;
using siann::graph::GraphBuilder;
using siann::graph::MonitorGate;
using siann::graph::MonitorInputMode;
using siann::graph::MonitorInputNode;
using siann::graph::NodeId;
using siann::graph::PlanarAudio;
using siann::graph::PreparedGraph;
using siann::graph::ProcessContext;

// trk_a (stereo, monitored, input port 0 mono) outputs to bus_grp and sends
// post-fader to bus_fx; trk_c (100 frames of latency) also feeds bus_grp, trk_d
// (40) bus_fx, trk_b (160) the master; both buses feed the master. Compensation:
// trk_a's edge into bus_grp 100, its send's edge into bus_fx 40, bus_grp's into
// the master 60 and bus_fx's 120.
void monitoredBusSession(Fixture& f) {
    f.exec(R"({"op":"track.add","trackId":"trk_c","name":"C","channels":2})");
    f.exec(R"({"op":"track.add","trackId":"trk_d","name":"D","channels":2})");
    f.exec(R"({"op":"bus.add","busId":"bus_grp","name":"Group"})");
    f.exec(R"({"op":"bus.add","busId":"bus_fx","name":"FX"})");
    f.exec(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_grp"}})");
    f.exec(R"({"op":"track.set_output","trackId":"trk_c","output":{"busId":"bus_grp"}})");
    f.exec(R"({"op":"track.set_output","trackId":"trk_d","output":{"busId":"bus_fx"}})");
    f.exec(R"({"op":"send.add","sendId":"snd_a","trackId":"trk_a","busId":"bus_fx","pre":false})");
}

// The mix of monitoredBusSession through wireMix, with trk_a's strip a
// MonitorInputNode over a clip impulse at frame 300, and the other tracks a
// latency node each. `monitored` hands wireMix trk_a's monitor node.
std::unique_ptr<PreparedGraph> monitoredBusGraph(const Document& document, MonitorInputMode mode,
                                                 const MonitorGate* gate, bool monitored) {
    GraphBuilder builder;
    const NodeId master = builder.add(std::make_unique<BusNode>(2), "master");
    const std::map<std::string, std::int64_t> latency{{"trk_b", 160}, {"trk_c", 100}, {"trk_d", 40}};
    auto impulse = std::make_shared<PlanarAudio>();
    impulse->channels = 2;
    impulse->frames = 1;
    impulse->data = {{1.0f}, {1.0f}};
    const std::vector<siann::engine::FlatTrack> flat = siann::engine::flattenClips(document);
    std::map<std::string, siann::engine::TrackTaps> taps;
    for (const siann::engine::FlatTrack& track : flat) {
        const std::string& id = track.track->id;
        std::vector<ClipPlayerNode::Clip> clips;
        if (id == "trk_a") {
            clips.push_back(ClipPlayerNode::Clip{300, 0, 1, 1.0f, impulse});
        }
        const NodeId player = builder.add(std::make_unique<ClipPlayerNode>(2, std::move(clips)), id + ".clips");
        if (id == "trk_a") {
            const NodeId monitor =
                builder.add(std::make_unique<MonitorInputNode>(2, mode, 0, 1, gate, 16), id + ".monitor");
            builder.connect(player, monitor);
            taps.emplace(id, siann::engine::TrackTaps{monitor, monitor,
                                                      monitored ? std::optional<NodeId>(monitor) : std::nullopt});
        } else {
            const NodeId late = builder.add(std::make_unique<FakeLatencyNode>(2, latency.at(id)), id + ".late");
            builder.connect(player, late);
            taps.emplace(id, siann::engine::TrackTaps{late, late, std::nullopt});
        }
    }
    siann::engine::wireMix(builder, document, master, flat, taps, nullptr);
    builder.setOutput(master);
    return std::move(builder).compile(64);
}

// The left channel of `frames` frames, with a mono device input of an impulse at 500.
std::vector<float> runMonitored(PreparedGraph& graph, std::int64_t frames) {
    std::vector<float> input(static_cast<std::size_t>(frames), 0.0f);
    input[500] = 1.0f;
    std::vector<float> out;
    for (std::int64_t start = 0; start < frames; start += 64) {
        float* channel = input.data() + start;
        const AudioBufferView view{&channel, 1, 64};
        ProcessContext context{start, 64};
        context.input = &view;
        graph.process(context);
        for (int i = 0; i < 64; ++i) {
            out.push_back(graph.output().channel(0)[i]);
        }
    }
    return out;
}

std::vector<std::int64_t> peaks(const std::vector<float>& samples) {
    std::vector<std::int64_t> at;
    for (std::size_t i = 0; i < samples.size(); ++i) {
        if (samples[i] != 0.0f) {
            at.push_back(static_cast<std::int64_t>(i));
        }
    }
    return at;
}

}  // namespace

TEST_CASE("A monitored track's bus input and send skip the compensation; the buses' own edges keep it",
          "[engine][monitor][buses]") {
    Fixture f;
    monitoredBusSession(f);
    const MonitorGate unarmed;

    // Input monitoring: the input reaches bus_grp and bus_fx undelayed, then
    // takes each bus's compensation into the master (60 and 120 frames).
    auto input = monitoredBusGraph(f.doc(), MonitorInputMode::input, nullptr, true);
    CHECK(input->totalLatency() == 160);
    CHECK(input->monitorPathLatency() == 120);  // the slower of the two routes
    CHECK(peaks(runMonitored(*input, 1'024)) == std::vector<std::int64_t>{560, 620});

    // The clips of the same strip stay aligned with the other tracks: both
    // routes of the impulse at 300 arrive at 300 + 160.
    auto clips = monitoredBusGraph(f.doc(), MonitorInputMode::automatic, &unarmed, true);
    CHECK(peaks(runMonitored(*clips, 1'024)) == std::vector<std::int64_t>{460});

    // Without the monitor node (the offline wiring), the input is compensated too.
    auto plain = monitoredBusGraph(f.doc(), MonitorInputMode::input, nullptr, false);
    CHECK(plain->monitorPathLatency() == 0);
    CHECK(peaks(runMonitored(*plain, 1'024)) == std::vector<std::int64_t>{660});
}

TEST_CASE("An offline render ignores a track's monitor mode and renders its clips", "[engine][monitor]") {
    Fixture f;
    f.exec(kPlaceA);
    monitoredBusSession(f);
    const AudioBuffer before = renderOffline(f.doc(), f.library());
    REQUIRE(nonZero(before) > 0);
    for (const char* mode : {"input", "auto"}) {
        INFO(mode);
        f.exec(std::string(R"({"op":"track.set_monitor","trackId":"trk_a","monitor":")") + mode + "\"}");
        CHECK(renderOffline(f.doc(), f.library()).samples == before.samples);
    }
}

// ---- m6a-engine-clip-mute: a muted clip is left out of the render -----------

namespace {

std::string muteClip(const std::string& clipId, bool muted) {
    return R"({"op":"clip.set_mute","clipId":")" + clipId + R"(","muted":)" + (muted ? "true" : "false") + "}";
}

// Two overlapping noise clips on trk_a (100..4100 and 2000..3500) and the
// impulse on trk_b at 1000..1100.
void overlapSession(Fixture& f) {
    noiseSession(f);
    f.exec(R"({"op":"clip.place","clipId":"clp_m","trackId":"trk_a","mediaId":"med_n",
        "position":{"domain":"audio","value":"2000"},"sourceStart":"500","length":"1500"})");
    f.exec(R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med_imp",
        "position":{"domain":"audio","value":"1000"},"sourceStart":"0","length":"100"})");
}

}  // namespace

TEST_CASE("A muted clip renders as the document without that clip, sample for sample", "[engine][mute]") {
    Fixture f;
    overlapSession(f);
    const std::int64_t end = documentEnd(f.doc());
    REQUIRE(end == 4'100);
    const Document unmuted = f.doc();

    f.exec(muteClip("clp_m", true));
    // The default render length counts the muted clip: it does not move.
    CHECK(documentEnd(f.doc()) == end);
    const AudioBuffer muted = renderOffline(f.doc(), f.library());
    CHECK(muted.info.frames == end);

    // The same document with the clip removed instead, rendered over the same range.
    const Document removed = siann::command::prepare(unmuted, cmd(R"({"op":"clip.remove","clipId":"clp_m"})")).result;
    const AudioBuffer without = renderOffline(removed, f.library(), RenderOptions{0, end, 512});
    REQUIRE(nonZero(without) > 0);
    CHECK(muted.samples == without.samples);
    CHECK(renderOffline(unmuted, f.library()).samples != muted.samples);

    // Muting the other overlapping clip leaves only clp_m on the track.
    f.exec(muteClip("clp_m", false));
    f.exec(muteClip("clp_n", true));
    const Document removedN = siann::command::prepare(unmuted, cmd(R"({"op":"clip.remove","clipId":"clp_n"})")).result;
    CHECK(renderOffline(f.doc(), f.library()).samples ==
          renderOffline(removedN, f.library(), RenderOptions{0, end, 512}).samples);
}

TEST_CASE("A track whose only clip is muted renders exact zeros over the unchanged documentEnd", "[engine][mute]") {
    Fixture f;
    noiseSession(f);
    const std::int64_t end = documentEnd(f.doc());
    REQUIRE(end == 4'100);
    f.exec(muteClip("clp_n", true));
    CHECK(documentEnd(f.doc()) == end);
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(out.info.frames == end);
    CHECK(out.samples.size() == static_cast<std::size_t>(end * 2));
    CHECK(nonZero(out) == 0);
}

TEST_CASE("Mute then unmute renders bit-identically to the original", "[engine][mute]") {
    Fixture f;
    overlapSession(f);
    const AudioBuffer original = renderOffline(f.doc(), f.library());
    const AudioBuffer small = renderOffline(f.doc(), f.library(), RenderOptions{0, -1, 37});
    f.exec(muteClip("clp_n", true));
    f.exec(muteClip("clp_b", true));
    CHECK(renderOffline(f.doc(), f.library()).samples != original.samples);
    f.exec(muteClip("clp_n", false));
    f.exec(muteClip("clp_b", false));
    CHECK(renderOffline(f.doc(), f.library()).samples == original.samples);
    CHECK(renderOffline(f.doc(), f.library(), RenderOptions{0, -1, 37}).samples == small.samples);
}

TEST_CASE("A muted clip whose media is not loaded does not raise media_missing", "[engine][mute]") {
    Fixture f;
    overlapSession(f);
    MediaLibrary partial = f.library();
    partial.media.erase(f.doc().media("med_n")->contentHash);
    // Unmuted, the missing media is an error.
    try {
        (void)renderOffline(f.doc(), partial);
        FAIL("expected media_missing");
    } catch (const EngineError& error) {
        CHECK(error.code() == "media_missing");
    }
    // Both clips of that media muted: the render has the impulse track only.
    f.exec(muteClip("clp_n", true));
    f.exec(muteClip("clp_m", true));
    const AudioBuffer out = renderOffline(f.doc(), partial);
    CHECK(out.info.frames == 4'100);
    CHECK(left(out, 1'010) != 0.0f);
    CHECK(nonZero(out) == 2);
}

// ---- m6b-clip-lane: a take lane is not sound ---------------------------------

TEST_CASE("Lanes change no sample of the offline render and overlapping clips still sum", "[engine][lane]") {
    Fixture f;
    overlapSession(f);
    f.exec(R"({"op":"clip.remove","clipId":"clp_b"})");
    const Document original = f.doc();
    const std::int64_t end = documentEnd(original);
    const AudioBuffer before = renderOffline(original, f.library());

    // The two unmuted clips overlap on trk_a (2000..3500): the render is their sum.
    const auto only = [&](const char* removed) {
        const Document one = siann::command::prepare(
            original, cmd(std::string(R"({"op":"clip.remove","clipId":")") + removed + R"("})")).result;
        return renderOffline(one, f.library(), RenderOptions{0, end, 512});
    };
    std::vector<float> sum = only("clp_m").samples;
    const std::vector<float> second = only("clp_n").samples;
    REQUIRE(sum.size() == before.samples.size());
    REQUIRE(second.size() == sum.size());
    std::size_t both = 0;
    for (std::size_t i = 0; i < sum.size(); ++i) {
        both += (sum[i] != 0.0f && second[i] != 0.0f) ? 1 : 0;
        sum[i] += second[i];
    }
    REQUIRE(both > 1'000);
    CHECK(before.samples == sum);

    // Lanes (0, 0) -> (1, 2) -> (2, 0): every render is bit-identical.
    const auto setLanes = [&](int n, int m) {
        f.exec(R"({"op":"clip.set_lane","clipId":"clp_n","lane":)" + std::to_string(n) + "}");
        f.exec(R"({"op":"clip.set_lane","clipId":"clp_m","lane":)" + std::to_string(m) + "}");
    };
    setLanes(1, 2);
    CHECK(f.doc().documentHash() != original.documentHash());
    CHECK(documentEnd(f.doc()) == end);
    CHECK(renderOffline(f.doc(), f.library()).samples == sum);
    setLanes(2, 0);
    CHECK(renderOffline(f.doc(), f.library()).samples == sum);
}

// m6b-midi-graph: without an instrument a MIDI clip is silent, and it moves the end as
// an audio clip does, muted or not.
TEST_CASE("An instrument track without an instrument renders silence up to the end of its clips", "[engine][midi]") {
    Fixture f;
    f.exec(kPlaceA);
    const RenderOptions range{0, 4'800, 512};
    const AudioBuffer before = renderOffline(f.doc(), f.library(), range);
    f.exec(R"({"op":"track.add","trackId":"trk_i","name":"I","channels":2,"kind":"instrument"})");
    f.exec(R"({"op":"midi_clip.place","clipId":"mcl_1","trackId":"trk_i","position":{"domain":"music","value":"960"},
               "length":"1920","events":[["0",144,60,127],["1920",128,60,0]]})");
    CHECK(documentEnd(f.doc()) == 36'000);  // beat 1.5 at 120 BPM
    CHECK(renderOffline(f.doc(), f.library(), range).samples == before.samples);
    f.exec(R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":true})");
    CHECK(documentEnd(f.doc()) == 36'000);
    f.exec(R"({"op":"clip.remove","clipId":"clp_a"})");
    const AudioBuffer alone = renderOffline(f.doc(), f.library());
    CHECK(alone.samples.size() == 72'000);
    CHECK(nonZero(alone) == 0);
}

TEST_CASE("flattenMidi gives a track's events at the reference's samples", "[engine][midi]") {
    // fixtures/midi/playback.json: tempo steps, a repeated note, notes cut by a clip's
    // end, a muted clip (m6b-midi-graph).
    const siann::json::Value file =
        siann::json::parse(siann::io::readFile(fs::path(SIANN_FIXTURES_DIR) / "midi" / "playback.json"));
    const auto whole = [](const siann::json::Value& value) { return static_cast<std::int64_t>(value.asNumber()); };
    const auto byte = [](const siann::json::Value& value) { return static_cast<std::uint8_t>(value.asNumber()); };
    Document doc = Document::create("Keys", whole(*file.find("sampleRate")));
    siann::model::Root root = doc.root();
    root.tempo.clear();
    for (const siann::json::Value& point : file.find("tempoPoints")->asArray()) {
        root.tempo.push_back(siann::time::TempoPoint{siann::time::MusicTime{std::stoll(point.find("ticks")->asString())},
                                                     static_cast<std::int32_t>(whole(*point.find("milliBpm")))});
    }
    doc = doc.withRoot(root);
    for (const siann::json::Value& clip : file.find("clips")->asArray()) {
        siann::model::MidiClip entity;
        entity.id = clip.find("id")->asString();
        entity.trackId = "trk_k";
        entity.position.ticks = whole(*clip.find("position"));
        entity.length = whole(*clip.find("length"));
        entity.muted = clip.find("muted")->asBool();
        for (const siann::json::Value& row : clip.find("events")->asArray()) {
            const siann::json::Array& e = row.asArray();
            entity.events.push_back(siann::model::MidiEvent{whole(e[0]), byte(e[1]), byte(e[2]), byte(e[3])});
        }
        doc = doc.withMidiClip(std::move(entity));
    }
    std::vector<siann::graph::FlatMidiEvent> expected;
    for (const siann::json::Value& row : file.find("events")->asArray()) {
        const siann::json::Array& e = row.asArray();
        expected.push_back({whole(e[0]), byte(e[1]), byte(e[2]), byte(e[3])});
    }
    siann::model::Track track;
    track.id = "trk_k";
    track.kind = siann::model::TrackKind::instrument;
    CHECK(siann::engine::flattenMidi(doc, track) == expected);
    track.id = "trk_other";
    CHECK(siann::engine::flattenMidi(doc, track).empty());
    // The end of the last clip, clp_late: its length stands after its last event.
    CHECK(documentEnd(doc) == siann::time::TempoMap(root.tempo).toAudio(siann::time::MusicTime{3'960}, root.sampleRate).samples);
}

// m6c-groups-vca (spec, "Channels and I/O", M6c derived gain): a member's
// level is its own gain plus its VCA's, outside the own clamp; a muted VCA
// silences the member and its sends; a post-fader send follows the VCA, a
// pre-fader send does not; a channel outside the group is unchanged.

namespace {

void vcaSession(Fixture& f) {
    f.exec(kPlaceA);
    f.exec(R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med_imp",
        "position":{"domain":"audio","value":"2000"},"sourceStart":"0","length":"100"})");
    f.exec(R"({"op":"vca.add","vcaId":"vca_1","name":"VCA"})");
    f.exec(R"({"op":"group.add","groupId":"grp_1","name":"G","members":["track:trk_a"],"vcaId":"vca_1"})");
}

siann::model::EntityRef trackRef(const std::string& id) {
    return siann::model::EntityRef{siann::model::EntityType::track, id};
}

}  // namespace

TEST_CASE("vca.set_gain of -6 dB lowers a member's render 6 dB and leaves its track entity alone", "[engine][vca]") {
    Fixture f;
    vcaSession(f);
    const AudioBuffer before = renderOffline(f.doc(), f.library());
    CHECK(left(before, 1'010) == 1.0f);
    CHECK(left(before, 2'010) == 1.0f);
    const auto trackHash = f.doc().entityHash(trackRef("trk_a"));
    f.exec(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})");
    CHECK(f.doc().entityHash(trackRef("trk_a")) == trackHash);
    const AudioBuffer after = renderOffline(f.doc(), f.library());
    const float g = siann::graph::gainFromMilliDb(-6'000);
    CHECK(std::abs(left(after, 1'010) - g) < 1e-6f);
    CHECK(std::abs(right(after, 1'010) - g) < 1e-6f);
    // trk_b is not a member.
    CHECK(left(after, 2'010) == 1.0f);
    // The VCA adds to the member's own gain, outside its clamp.
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":24000})");
    f.exec(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":6000})");
    const AudioBuffer loud = renderOffline(f.doc(), f.library());
    CHECK(std::abs(left(loud, 1'010) - siann::graph::gainFromMilliDb(30'000)) < 1e-4f);
    // A group without a VCA, or a VCA without a group, changes nothing.
    f.exec(R"({"op":"group.set_vca","groupId":"grp_1","vcaId":null})");
    CHECK(std::abs(left(renderOffline(f.doc(), f.library()), 1'010) - siann::graph::gainFromMilliDb(24'000)) <
          1e-4f);
}

TEST_CASE("A post-fader send follows the VCA's gain; a pre-fader send does not", "[engine][vca][buses]") {
    for (const bool pre : {false, true}) {
        INFO("pre-fader " << pre);
        Fixture f;
        vcaSession(f);
        // Only the send reaches the master: the track's own output goes to a muted bus.
        f.exec(addBus("bus_dry"));
        f.exec(R"({"op":"bus.set_mute","busId":"bus_dry","mute":true})");
        f.exec(routeTrack("trk_a", "bus_dry"));
        f.exec(addBus("bus_fx"));
        f.exec(addSend("snd_1", "trk_a", "bus_fx", pre));
        f.exec(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})");
        const AudioBuffer out = renderOffline(f.doc(), f.library());
        if (pre) {
            CHECK(left(out, 1'010) == 1.0f);
        } else {
            CHECK(std::abs(left(out, 1'010) - siann::graph::gainFromMilliDb(-6'000)) < 1e-6f);
        }
    }
}

TEST_CASE("A muted VCA silences its member and both kinds of send; a non-member is unchanged",
          "[engine][vca][buses]") {
    Fixture f;
    vcaSession(f);
    f.exec(addBus("bus_fx"));
    f.exec(addSend("snd_pre", "trk_a", "bus_fx", true));
    f.exec(addSend("snd_post", "trk_a", "bus_fx", false));
    CHECK(left(renderOffline(f.doc(), f.library()), 1'010) == 3.0f);
    f.exec(R"({"op":"vca.set_mute","vcaId":"vca_1","mute":true})");
    const AudioBuffer muted = renderOffline(f.doc(), f.library());
    CHECK(left(muted, 1'010) == 0.0f);
    CHECK(right(muted, 1'010) == 0.0f);
    CHECK(left(muted, 2'010) == 1.0f);
    CHECK(nonZero(muted) == 2);
    // A VCA at minus infinity is silence too, sends included except the pre-fader one.
    f.exec(R"({"op":"vca.set_mute","vcaId":"vca_1","mute":false})");
    f.exec(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-2147483648})");
    CHECK(left(renderOffline(f.doc(), f.library()), 1'010) == 1.0f);  // the pre-fader send alone
}

TEST_CASE("A member bus is offset by its VCA", "[engine][vca][buses]") {
    Fixture f;
    vcaSession(f);
    f.exec(addBus("bus_1"));
    f.exec(routeTrack("trk_b", "bus_1"));
    f.exec(R"({"op":"group.set_members","groupId":"grp_1","members":["bus:bus_1","track:trk_a"]})");
    f.exec(R"({"op":"bus.set_gain","busId":"bus_1","gainMilliDb":-3000})");
    f.exec(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})");
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    CHECK(std::abs(left(out, 1'010) - siann::graph::gainFromMilliDb(-6'000)) < 1e-6f);
    CHECK(std::abs(left(out, 2'010) - siann::graph::gainFromMilliDb(-9'000)) < 1e-6f);
    f.exec(R"({"op":"vca.set_mute","vcaId":"vca_1","mute":true})");
    CHECK(nonZero(renderOffline(f.doc(), f.library())) == 0);
}

TEST_CASE("A document with groups and VCAs at 0 dB renders bit-identically to the one without", "[engine][vca]") {
    Fixture f;
    f.exec(kPlaceA);
    const AudioBuffer plain = renderOffline(f.doc(), f.library());
    f.exec(R"({"op":"vca.add","vcaId":"vca_1","name":"VCA"})");
    f.exec(R"({"op":"group.add","groupId":"grp_1","name":"G","members":["track:trk_a","track:trk_b"],"vcaId":"vca_1"})");
    CHECK(renderOffline(f.doc(), f.library()).samples == plain.samples);
}
