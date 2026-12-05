// m6a-lanes (architecture spec, "Automation", Lanes and evaluation): the offline
// render of a document with lanes on every built-in target equals the closed
// form, keeps a point on its timeline sample behind a latent insert, and leaves
// a document without lanes as it rendered before.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdint>
#include <filesystem>
#include <map>
#include <memory>
#include <random>
#include <string>
#include <vector>

#include "plugin_double.hpp"
#include "siann/engine/offline.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"

namespace fs = std::filesystem;
using siann::command::Command;
using siann::engine::MediaLibrary;
using siann::engine::RenderOptions;
using siann::engine::loadMedia;
using siann::engine::renderOffline;
using siann::media::AudioBuffer;
using siann::media::AudioInfo;
using siann::model::Document;
using siann::session::Session;
using siann::test::DoublePlugin;

namespace {

constexpr std::int64_t kFrames = 8'000;
constexpr float kLeftDc = 0.5f;
constexpr float kRightDc = 0.25f;
// A few float roundings of values at most 2: four LSB at 24 bit.
constexpr double kTolerance = 4.0 / 8'388'608.0;

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-automation-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

fs::path writeDc(const fs::path& file) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{2, 48'000, kFrames};
    for (std::int64_t i = 0; i < kFrames; ++i) {
        buffer.samples.push_back(kLeftDc);
        buffer.samples.push_back(kRightDc);
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

fs::path writeNoise(const fs::path& file) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{2, 48'000, kFrames};
    buffer.samples.resize(static_cast<std::size_t>(kFrames * 2));
    std::mt19937 rng(7);
    std::uniform_real_distribution<float> dist(-0.5f, 0.5f);
    for (float& s : buffer.samples) {
        s = dist(rng);
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

// trk_a and trk_b (stereo) each play the DC file from 0 for kFrames into the
// master; trk_b has a post-fader send snd_b to bus_fx, which feeds the master.
struct Fixture {
    TempDir dir;
    Session session;

    explicit Fixture(bool noise = false)
        : session(Session::create(dir.path() / "Song.siann", Document::create("Song", 48'000), "test", "t0")) {
        const fs::path file = noise ? writeNoise(dir.path() / "noise.wav") : writeDc(dir.path() / "dc.wav");
        siann::session::importMedia(session, file, "med", "test", "t1");
        for (const char* json : {
                 R"({"op":"track.add","trackId":"trk_a","name":"A","channels":2})",
                 R"({"op":"track.add","trackId":"trk_b","name":"B","channels":2})",
                 R"({"op":"clip.place","clipId":"clp_a","trackId":"trk_a","mediaId":"med",)"
                 R"("position":{"domain":"audio","value":"0"},"sourceStart":"0","length":"8000"})",
                 R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med",)"
                 R"("position":{"domain":"audio","value":"0"},"sourceStart":"0","length":"8000"})",
                 R"({"op":"bus.add","busId":"bus_fx","name":"FX"})",
                 R"({"op":"send.add","sendId":"snd_b","trackId":"trk_b","busId":"bus_fx"})",
             }) {
            exec(json);
        }
    }

    void exec(const std::string& json) { session.commit({cmd(json)}, "test", "t"); }
    const Document& doc() const { return session.history().head().document; }
    MediaLibrary library() const { return loadMedia(doc(), session.bundlePath()); }
};

struct Point {
    std::int64_t position;
    std::int32_t value;
};

std::string pointsJson(const std::vector<Point>& points) {
    std::string out = "[";
    for (std::size_t i = 0; i < points.size(); ++i) {
        out += (i == 0 ? "" : ",") + std::string(R"({"position":")") + std::to_string(points[i].position) +
               R"(","value":)" + std::to_string(points[i].value) + "}";
    }
    return out + "]";
}

std::string addLane(const std::string& id, const std::string& ref, const std::string& param,
                    const std::vector<Point>& points) {
    return R"({"op":"automation.add_lane","laneId":")" + id + R"(","target":{"ref":")" + ref + R"(","param":")" +
           param + R"("},"points":)" + pointsJson(points) + "}";
}

// The spec's closed form, holding before the first point and after the last.
double laneValue(const std::vector<Point>& points, std::int64_t t) {
    if (t <= points.front().position) {
        return points.front().value;
    }
    for (std::size_t k = 1; k < points.size(); ++k) {
        if (t <= points[k].position) {
            const Point& a = points[k - 1];
            const Point& b = points[k];
            return a.value + (static_cast<double>(b.value) - a.value) * static_cast<double>(t - a.position) /
                                 static_cast<double>(b.position - a.position);
        }
    }
    return points.back().value;
}

double gainAt(const std::vector<Point>& points, std::int64_t t) {
    return std::pow(10.0, laneValue(points, t) / 20'000.0);
}

// Points that land mid-block for 512-frame blocks.
const std::vector<Point> kTrackGain{{300, 0}, {301, -6'000}, {2'900, -1'500}, {6'003, -20'000}};
const std::vector<Point> kTrackPan{{777, 0}, {4'444, -10'000}, {5'001, 6'000}};
const std::vector<Point> kBusGain{{1'000, -12'000}, {7'000, 0}};
const std::vector<Point> kSendLevel{{0, -3'000}, {3'333, -30'000}, {3'334, -1'000}};
const std::vector<Point> kMasterGain{{2'048, -500}, {7'777, -9'000}};

void addAllLanes(Fixture& f) {
    f.exec(addLane("aut_tg", "track:trk_a", "gain", kTrackGain));
    f.exec(addLane("aut_tp", "track:trk_a", "pan", kTrackPan));
    f.exec(addLane("aut_bg", "bus:bus_fx", "gain", kBusGain));
    f.exec(addLane("aut_sl", "send:snd_b", "level", kSendLevel));
    f.exec(addLane("aut_mg", "master:master", "gain", kMasterGain));
}

float sample(const AudioBuffer& b, std::int64_t frame, int channel) {
    return b.samples[static_cast<std::size_t>(frame * 2 + channel)];
}

// The slots' nodes: a DoublePlugin per slot id; others pass through.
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

std::string trackInsert(const std::string& slotId, const std::string& trackId) {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":9,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"double"},"stateBlob":null})";
}

AudioBuffer renderWith(const Document& doc, const MediaLibrary& library, const Plugins* plugins, int block = 128) {
    auto graph = siann::engine::compileDocument(doc, library, block, plugins);
    return siann::engine::renderGraph(*graph, 0, kFrames, 48'000);
}

}  // namespace

TEST_CASE("The offline render with lanes on every built-in target equals the closed form",
          "[engine][automation]") {
    Fixture f;
    addAllLanes(f);
    const AudioBuffer out = renderOffline(f.doc(), f.library());
    REQUIRE(out.info.frames == kFrames);
    std::size_t misses = 0;
    double worst = 0.0;
    for (std::int64_t t = 0; t < kFrames; ++t) {
        const double p = std::clamp(laneValue(kTrackPan, t) / 10'000.0, -1.0, 1.0);
        const double gA = gainAt(kTrackGain, t);
        const double send = gainAt(kSendLevel, t) * gainAt(kBusGain, t);
        const double master = gainAt(kMasterGain, t);
        const double left = master * (kLeftDc * gA * std::min(1.0, 1.0 - p) + kLeftDc + kLeftDc * send);
        const double right = master * (kRightDc * gA * std::min(1.0, 1.0 + p) + kRightDc + kRightDc * send);
        const double dl = std::abs(sample(out, t, 0) - left);
        const double dr = std::abs(sample(out, t, 1) - right);
        worst = std::max({worst, dl, dr});
        if (dl > kTolerance || dr > kTolerance) {
            ++misses;
        }
    }
    INFO("worst " << worst);
    CHECK(misses == 0);
    // Sample accuracy of the mid-block pair at 300 and 301 on the track gain:
    // the difference to the render without that lane changes first at 301.
    f.exec(R"({"op":"automation.set_read","laneId":"aut_tg","read":false})");
    const AudioBuffer without = renderOffline(f.doc(), f.library());
    for (std::int64_t t = 0; t <= 300; ++t) {
        CHECK(sample(out, t, 0) == sample(without, t, 0));
    }
    CHECK(sample(out, 301, 0) != sample(without, 301, 0));
}

TEST_CASE("Lanes render the same for any block size", "[engine][automation]") {
    Fixture f(true);
    addAllLanes(f);
    const AudioBuffer a = renderOffline(f.doc(), f.library(), RenderOptions{0, -1, 512});
    for (const int block : {1, 37, 64, 4'096}) {
        INFO(block);
        CHECK(renderOffline(f.doc(), f.library(), RenderOptions{0, -1, block}).samples == a.samples);
    }
    // A render that starts in the middle of a segment gives the same samples.
    const AudioBuffer tail = renderOffline(f.doc(), f.library(), RenderOptions{3'000, -1, 512});
    CHECK(tail.samples == std::vector<float>(a.samples.begin() + 6'000, a.samples.end()));
}

TEST_CASE("A latent insert before the fader keeps each automation change on its timeline sample",
          "[engine][automation][pdc]") {
    Fixture f(true);
    addAllLanes(f);
    f.exec(trackInsert("slt_a", "trk_a"));
    const AudioBuffer reference = renderWith(f.doc(), f.library(), nullptr);
    DoublePlugin latent(333);
    Plugins plugins;
    plugins.plugins = {{"slt_a", &latent}};
    auto graph = siann::engine::compileDocument(f.doc(), f.library(), 128, &plugins);
    CHECK(graph->totalLatency() == 333);
    const AudioBuffer delayed = siann::engine::renderGraph(*graph, 0, kFrames, 48'000);
    CHECK(delayed.samples == reference.samples);
    CHECK(latent.calls.load() > 0);
}

TEST_CASE("A document without lanes, or with lanes that do not read, renders as before", "[engine][automation]") {
    Fixture f(true);
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-2500})");
    f.exec(R"({"op":"track.set_pan","trackId":"trk_a","pan":3000})");
    f.exec(R"({"op":"send.set_level","sendId":"snd_b","levelMilliDb":-4000})");
    f.exec(R"({"op":"master.set_gain","gainMilliDb":-700})");
    const auto hash = f.doc().documentHash();
    const AudioBuffer before = renderOffline(f.doc(), f.library());

    addAllLanes(f);
    CHECK(renderOffline(f.doc(), f.library()).samples != before.samples);
    for (const char* id : {"aut_tg", "aut_tp", "aut_bg", "aut_sl", "aut_mg"}) {
        f.exec(R"({"op":"automation.set_read","laneId":")" + std::string(id) + R"(","read":false})");
    }
    CHECK(renderOffline(f.doc(), f.library()).samples == before.samples);
    for (const char* id : {"aut_tg", "aut_tp", "aut_bg", "aut_sl", "aut_mg"}) {
        f.exec(R"({"op":"automation.set_read","laneId":")" + std::string(id) + R"(","read":true})");
        f.exec(R"({"op":"automation.set_points","laneId":")" + std::string(id) + R"(","points":[]})");
    }
    CHECK(renderOffline(f.doc(), f.library()).samples == before.samples);
    for (const char* id : {"aut_tg", "aut_tp", "aut_bg", "aut_sl", "aut_mg"}) {
        f.exec(R"({"op":"automation.remove_lane","laneId":")" + std::string(id) + R"("})");
    }
    REQUIRE(f.doc().documentHash() == hash);
    CHECK(renderOffline(f.doc(), f.library()).samples == before.samples);
}

TEST_CASE("flattenAutomation keys reading lanes by target and leaves out the others", "[engine][automation]") {
    Fixture f;
    addAllLanes(f);
    f.exec(R"({"op":"automation.set_read","laneId":"aut_bg","read":false})");
    f.exec(R"({"op":"automation.set_points","laneId":"aut_mg","points":[]})");
    const auto flat = siann::engine::flattenAutomation(f.doc());
    REQUIRE(flat.count("track:trk_a") == 1);
    CHECK_FALSE(flat.at("track:trk_a").gain.empty());
    CHECK_FALSE(flat.at("track:trk_a").pan.empty());
    REQUIRE(flat.count("send:snd_b") == 1);
    CHECK_FALSE(flat.at("send:snd_b").gain.empty());
    CHECK(flat.count("bus:bus_fx") == 0);
    CHECK(flat.count("master:master") == 0);
    CHECK(flat.count("track:trk_b") == 0);
}
