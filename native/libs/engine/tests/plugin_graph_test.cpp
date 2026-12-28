#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <filesystem>
#include <map>
#include <random>
#include <string>
#include <vector>

#include "plugin_double.hpp"
#include "siann/engine/offline.hpp"
#include "siann/graph/plugin_node.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"

// compileDocument with plugin slots (m4-plugin-node): PluginNodes sit between a
// track's clip player and its fader, in inserts order.

namespace fs = std::filesystem;
using siann::command::Command;
using siann::engine::MediaLibrary;
using siann::engine::PluginNodeSource;
using siann::engine::compileDocument;
using siann::engine::loadMedia;
using siann::engine::renderGraph;
using siann::media::AudioBuffer;
using siann::media::AudioInfo;
using siann::model::Document;
using siann::session::Session;
using siann::test::DoublePlugin;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-engine-plugin-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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

// Stereo noise, so a misaligned sum cannot pass for an aligned one.
fs::path writeNoise(const fs::path& file, std::int64_t frames) {
    AudioBuffer buffer;
    buffer.info = AudioInfo{2, 48'000, frames};
    buffer.samples.resize(static_cast<std::size_t>(frames * 2));
    std::mt19937 rng(7);
    std::uniform_real_distribution<float> dist(-0.5f, 0.5f);
    for (float& s : buffer.samples) {
        s = dist(rng);
    }
    siann::io::writeFileAtomic(file, siann::media::encodeWavFloat32(buffer));
    return file;
}

Command cmd(const std::string& json) {
    return Command::fromJson(siann::json::parse(json));
}

std::string insert(const std::string& slotId, const std::string& trackId, int index) {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":)" + std::to_string(index) +
           R"(,"slotId":")" + slotId + R"(","descriptor":{"format":"clap","uid":"double"},"stateBlob":null})";
}

struct Fixture {
    TempDir dir;
    Session session;

    Fixture() : session(Session::create(dir.path() / "Song.siann", Document::create("Song", 48'000), "test", "t0")) {
        siann::session::importMedia(session, writeNoise(dir.path() / "noise.wav", 4'000), "med_n", "test", "t1");
        session.commit({cmd(R"({"op":"track.add","trackId":"trk_a","name":"A","channels":2})"),
                        cmd(R"({"op":"track.add","trackId":"trk_b","name":"B","channels":2})"),
                        cmd(R"({"op":"clip.place","clipId":"clp_a","trackId":"trk_a","mediaId":"med_n",
                            "position":{"domain":"audio","value":"100"},"sourceStart":"0","length":"4000"})"),
                        cmd(R"({"op":"clip.place","clipId":"clp_b","trackId":"trk_b","mediaId":"med_n",
                            "position":{"domain":"audio","value":"300"},"sourceStart":"0","length":"4000"})")},
                       "test", "t2");
    }

    void exec(const std::string& json) { session.commit({cmd(json)}, "test", "t"); }
    const Document& doc() const { return session.history().head().document; }
    MediaLibrary library() const { return loadMedia(doc(), session.bundlePath()); }
};

class Source final : public PluginNodeSource {
public:
    std::unique_ptr<siann::graph::Node> pluginNode(const siann::model::PluginSlot& slot, int channels) const override {
        const auto it = plugins.find(slot.id);
        if (it == plugins.end()) {
            return nullptr;
        }
        auto node = std::make_unique<siann::graph::PluginNode>(*it->second, channels, 48'000, false);
        node->setBypass(slot.bypass);
        return node;
    }
    std::map<std::string, DoublePlugin*> plugins;
};

AudioBuffer render(const Document& doc, const MediaLibrary& library, const PluginNodeSource* source,
                   std::int64_t frames = 5'000) {
    auto graph = compileDocument(doc, library, 128, source);
    return renderGraph(*graph, 0, frames, 48'000);
}

}  // namespace

TEST_CASE("compileDocument runs a track's inserts in order between player and fader", "[engine][plugin]") {
    Fixture f;
    f.exec(insert("slt_1", "trk_a", 0));
    f.exec(insert("slt_0", "trk_a", 0));  // inserts: slt_0, slt_1
    std::atomic<int> sequence{0};
    DoublePlugin first(0, 2.0f);
    DoublePlugin second(0, 0.25f);
    first.sequence = &sequence;
    second.sequence = &sequence;
    Source source;
    source.plugins = {{"slt_0", &first}, {"slt_1", &second}};

    f.exec(R"({"op":"track.set_mute","trackId":"trk_b","mute":true})");
    const AudioBuffer dry = render(f.doc(), f.library(), nullptr);
    const AudioBuffer wet = render(f.doc(), f.library(), &source);
    CHECK(first.firstCall == 0);
    CHECK(second.firstCall == 1);
    REQUIRE(dry.samples.size() == wet.samples.size());
    bool halved = true;
    for (std::size_t i = 0; i < dry.samples.size(); ++i) {
        halved = halved && wet.samples[i] == dry.samples[i] * 0.5f;
    }
    CHECK(halved);

    // The fader comes after the inserts: a muted track still runs them.
    f.exec(R"({"op":"track.set_mute","trackId":"trk_a","mute":true})");
    const int callsBefore = first.calls.load();
    (void)render(f.doc(), f.library(), &source);
    CHECK(first.calls.load() > callsBefore);
}

TEST_CASE("A slot without an instance passes audio through", "[engine][plugin]") {
    Fixture f;
    const AudioBuffer before = render(f.doc(), f.library(), nullptr);
    f.exec(insert("slt_1", "trk_a", 0));
    Source empty;
    CHECK(render(f.doc(), f.library(), &empty).samples == before.samples);
    CHECK(render(f.doc(), f.library(), nullptr).samples == before.samples);
}

TEST_CASE("A bypassed slot passes audio through without processing", "[engine][plugin]") {
    Fixture f;
    const AudioBuffer before = render(f.doc(), f.library(), nullptr);
    f.exec(insert("slt_1", "trk_a", 0));
    f.exec(R"({"op":"plugin.set_bypass","slotId":"slt_1","bypass":true})");
    DoublePlugin plugin(300, 3.0f);
    Source source;
    source.plugins = {{"slt_1", &plugin}};
    CHECK(render(f.doc(), f.library(), &source).samples == before.samples);
    CHECK(plugin.calls.load() == 0);
}

TEST_CASE("PDC null test: a latency-reporting plugin on one track still lines up with the other", "[engine][plugin][pdc]") {
    Fixture f;
    const AudioBuffer reference = render(f.doc(), f.library(), nullptr);
    f.exec(insert("slt_1", "trk_a", 0));
    DoublePlugin plugin(333);
    Source source;
    source.plugins = {{"slt_1", &plugin}};
    auto graph = compileDocument(f.doc(), f.library(), 128, &source);
    CHECK(graph->totalLatency() == 333);
    const AudioBuffer delayed = renderGraph(*graph, 0, 5'000, 48'000);
    REQUIRE(delayed.samples.size() == reference.samples.size());
    // Null: the compensated render minus the plugin-free one is silence.
    float worst = 0.0f;
    for (std::size_t i = 0; i < reference.samples.size(); ++i) {
        worst = std::max(worst, std::abs(delayed.samples[i] - reference.samples[i]));
    }
    CHECK(worst == 0.0f);
}

namespace {

const char* kKeysTrack =
    R"({"op":"track.add","trackId":"trk_k","name":"Keys","channels":2,"kind":"instrument"})";
// A quarter note at 0, 24000 samples at 120 BPM.
const char* kNote = R"({"op":"midi_clip.place","clipId":"mcl_1","trackId":"trk_k",
    "position":{"domain":"music","value":"0"},"length":"1920","events":[["100",144,60,100],["1920",128,60,0]]})";

int midiEvents(const DoublePlugin& plugin) {
    return static_cast<int>(std::count_if(plugin.received.begin(),
                                          plugin.received.begin() + static_cast<std::ptrdiff_t>(plugin.receivedCount),
                                          [](const siann::host::BlockEvent& event) {
                                              return event.kind == siann::host::BlockEventKind::midi;
                                          }));
}

}  // namespace

TEST_CASE("An instrument track's first slot gets its MIDI clips, the others none", "[engine][plugin][midi]") {
    Fixture f;
    f.exec(kKeysTrack);
    f.exec(kNote);
    f.exec(insert("slt_i", "trk_k", 0));
    f.exec(insert("slt_e", "trk_k", 1));
    DoublePlugin instrument;
    DoublePlugin effect;
    instrument.midiInput = true;
    effect.midiInput = true;
    Source source;
    source.plugins = {{"slt_i", &instrument}, {"slt_e", &effect}};
    auto graph = compileDocument(f.doc(), f.library(), 2'048, &source);
    CHECK(graph->holdsMidi());
    // The note-on at tick 100 is at sample 1250, the note-off at 24000.
    graph->process(siann::graph::ProcessContext{0, 2'048});
    REQUIRE(midiEvents(instrument) == 1);
    CHECK(instrument.received[0].sampleOffset == 1'250);
    CHECK(siann::host::midiStatus(instrument.received[0]) == 0x90);
    CHECK(midiEvents(effect) == 0);
    CHECK(graph->takeDroppedMidi() == 0);
}

TEST_CASE("An instrument track without an instrument is silent and counts no error", "[engine][plugin][midi]") {
    Fixture f;
    const AudioBuffer before = render(f.doc(), f.library(), nullptr);
    f.exec(kKeysTrack);
    f.exec(kNote);
    Source source;
    DoublePlugin effect;
    DoublePlugin second;
    second.midiInput = true;
    SECTION("no slot") {}
    SECTION("the first slot takes no MIDI, whatever the second one does") {
        f.exec(insert("slt_1", "trk_k", 0));
        f.exec(insert("slt_2", "trk_k", 1));
        source.plugins = {{"slt_1", &effect}, {"slt_2", &second}};
    }
    SECTION("the first slot's plugin is missing") {
        f.exec(insert("slt_1", "trk_k", 0));
        f.exec(insert("slt_2", "trk_k", 1));
        source.plugins = {{"slt_2", &second}};
    }
    SECTION("the first slot is bypassed") {
        f.exec(insert("slt_2", "trk_k", 0));
        f.exec(R"({"op":"plugin.set_bypass","slotId":"slt_2","bypass":true})");
        source.plugins = {{"slt_2", &second}};
    }
    auto graph = compileDocument(f.doc(), f.library(), 128, &source);
    CHECK(renderGraph(*graph, 0, 5'000, 48'000).samples == before.samples);
    CHECK(graph->takeDroppedMidi() == 0);
    CHECK(midiEvents(effect) == 0);
    CHECK(midiEvents(second) == 0);
}

// ---- m6c-engine-master-channel: the master's inserts and mute in the offline graph

namespace {

std::string masterInsert(const std::string& slotId, int index) {
    return R"({"op":"plugin.insert","master":true,"index":)" + std::to_string(index) + R"(,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"double"},"stateBlob":null})";
}

std::string busInsert(const std::string& slotId, const std::string& busId) {
    return R"({"op":"plugin.insert","busId":")" + busId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"double"},"stateBlob":null})";
}

// Clips every sample to [-limit, limit]: not linear, so it does not commute
// with a gain, and its place before or after the master gain is audible.
class ClipPlugin final : public siann::host::PluginInstance {
public:
    explicit ClipPlugin(float limitValue) : limit(limitValue) {}
    siann::host::PluginCapabilities capabilities() const override { return {}; }
    int latencyFrames() const override { return 0; }
    int tailFrames() const override { return 0; }
    void process(const siann::host::AudioBufferView& input, const siann::host::AudioBufferView& output,
                 siann::host::EventList) noexcept override {
        calls.fetch_add(1);
        for (int c = 0; c < output.channelCount; ++c) {
            for (int i = 0; i < output.frames; ++i) {
                output.channel(c)[i] = std::clamp(input.channel(c)[i], -limit, limit);
            }
        }
    }
    siann::host::PluginControl& control() override { return control_; }
    std::uint64_t midiOutputOverflows() const noexcept override { return 0; }
    std::uint64_t midiOutputSysex() const noexcept override { return 0; }

    float limit;
    std::atomic<int> calls{0};

private:
    siann::test::NullControl control_;
};

class AnySource final : public PluginNodeSource {
public:
    std::unique_ptr<siann::graph::Node> pluginNode(const siann::model::PluginSlot& slot, int channels) const override {
        const auto it = plugins.find(slot.id);
        if (it == plugins.end()) {
            return nullptr;
        }
        channelsSeen[slot.id] = channels;
        auto node = std::make_unique<siann::graph::PluginNode>(*it->second, channels, 48'000, false);
        node->setBypass(slot.bypass);
        return node;
    }
    std::map<std::string, siann::host::PluginInstance*> plugins;
    mutable std::map<std::string, int> channelsSeen;
};

bool allZero(const AudioBuffer& buffer) {
    return std::all_of(buffer.samples.begin(), buffer.samples.end(), [](float s) { return s == 0.0f; });
}

}  // namespace

TEST_CASE("A muted master renders all-zero frames, and unmuting restores the render", "[engine][master]") {
    Fixture f;
    const AudioBuffer before = render(f.doc(), f.library(), nullptr);
    REQUIRE_FALSE(allZero(before));
    f.exec(R"({"op":"master.set_mute","muted":true})");
    CHECK(allZero(render(f.doc(), f.library(), nullptr)));
    f.exec(R"({"op":"master.set_mute","muted":false})");
    CHECK(render(f.doc(), f.library(), nullptr).samples == before.samples);
}

TEST_CASE("The master's inserts run in order, stereo, before the master gain and mute", "[engine][plugin][master]") {
    Fixture f;
    f.exec(masterInsert("slt_b", 0));
    f.exec(masterInsert("slt_a", 0));  // inserts: slt_a, slt_b
    f.exec(R"({"op":"master.set_gain","gainMilliDb":-12000})");
    ClipPlugin clip(0.1f);
    DoublePlugin halve(0, 0.5f);
    AnySource source;
    source.plugins = {{"slt_a", &clip}, {"slt_b", &halve}};
    const AudioBuffer wet = render(f.doc(), f.library(), &source);
    CHECK(source.channelsSeen.at("slt_a") == 2);
    CHECK(source.channelsSeen.at("slt_b") == 2);

    // The expected output from the plugin-free render at 0 dB: clip, halve, then the gain.
    Fixture plain;
    const AudioBuffer dry = render(plain.doc(), plain.library(), nullptr);
    const float gain = siann::graph::gainFromMilliDb(-12'000);
    REQUIRE(dry.samples.size() == wet.samples.size());
    bool asExpected = true;
    bool clipped = false;
    for (std::size_t i = 0; i < dry.samples.size(); ++i) {
        const float expected = std::clamp(dry.samples[i], -0.1f, 0.1f) * 0.5f * gain;
        asExpected = asExpected && wet.samples[i] == expected;
        clipped = clipped || std::abs(dry.samples[i]) > 0.1f;
    }
    CHECK(clipped);  // the clip is audible, so the order is shown
    CHECK(asExpected);

    // A muted master still runs its inserts: they come before the fader.
    f.exec(R"({"op":"master.set_mute","muted":true})");
    const int callsBefore = clip.calls.load();
    CHECK(allZero(render(f.doc(), f.library(), &source)));
    CHECK(clip.calls.load() > callsBefore);
}

TEST_CASE("A master slot whose plugin did not load, or that is bypassed, passes audio through", "[engine][plugin][master]") {
    Fixture f;
    const AudioBuffer before = render(f.doc(), f.library(), nullptr);
    f.exec(masterInsert("slt_m", 0));
    AnySource empty;
    CHECK(render(f.doc(), f.library(), &empty).samples == before.samples);
    CHECK(render(f.doc(), f.library(), nullptr).samples == before.samples);
    f.exec(R"({"op":"plugin.set_bypass","slotId":"slt_m","bypass":true})");
    DoublePlugin plugin(300, 3.0f);
    AnySource source;
    source.plugins = {{"slt_m", &plugin}};
    CHECK(render(f.doc(), f.library(), &source).samples == before.samples);
    CHECK(plugin.calls.load() == 0);
}

TEST_CASE("PDC null test: a latent plugin on the master equals the same plugin on a bus every track feeds",
          "[engine][plugin][master][pdc]") {
    // On a bus: both tracks into bus_b (0 dB), the plugin on the bus.
    Fixture onBus;
    onBus.exec(R"({"op":"bus.add","busId":"bus_b","name":"B"})");
    onBus.exec(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_b"}})");
    onBus.exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_b"}})");
    onBus.exec(busInsert("slt_p", "bus_b"));
    DoublePlugin busPlugin(333, 0.75f);
    AnySource busSource;
    busSource.plugins = {{"slt_p", &busPlugin}};
    auto busGraph = compileDocument(onBus.doc(), onBus.library(), 128, &busSource);

    // On the master: both tracks straight into the master, the plugin on the master.
    Fixture onMaster;
    onMaster.exec(masterInsert("slt_p", 0));
    DoublePlugin masterPlugin(333, 0.75f);
    AnySource masterSource;
    masterSource.plugins = {{"slt_p", &masterPlugin}};
    auto masterGraph = compileDocument(onMaster.doc(), onMaster.library(), 128, &masterSource);

    CHECK(masterGraph->totalLatency() == 333);
    CHECK(masterGraph->totalLatency() == busGraph->totalLatency());
    const AudioBuffer viaBus = renderGraph(*busGraph, 0, 5'000, 48'000);
    const AudioBuffer viaMaster = renderGraph(*masterGraph, 0, 5'000, 48'000);
    REQUIRE_FALSE(allZero(viaMaster));
    CHECK(viaMaster.samples == viaBus.samples);
    // And both line up with the plugin-free render (the plugin scales by 0.75).
    Fixture plain;
    const AudioBuffer reference = render(plain.doc(), plain.library(), nullptr);
    bool lined = true;
    for (std::size_t i = 0; i < reference.samples.size(); ++i) {
        lined = lined && viaMaster.samples[i] == reference.samples[i] * 0.75f;
    }
    CHECK(lined);
}

TEST_CASE("PDC null test: a latent master insert behind a latent insert on one of two tracks keeps them aligned",
          "[engine][plugin][master][pdc]") {
    // The Latency model: a master insert gets no compensation delay of its own,
    // because every edge into the master is aligned before it. Here the two
    // edges differ: trk_a has a 200-frame insert, trk_b has none.
    Fixture onMaster;
    onMaster.exec(insert("slt_a", "trk_a", 0));
    onMaster.exec(masterInsert("slt_p", 0));
    DoublePlugin trackPlugin(200);
    DoublePlugin masterPlugin(333, 0.75f);
    AnySource masterSource;
    masterSource.plugins = {{"slt_a", &trackPlugin}, {"slt_p", &masterPlugin}};
    auto masterGraph = compileDocument(onMaster.doc(), onMaster.library(), 128, &masterSource);
    CHECK(masterGraph->totalLatency() == 200 + 333);
    const AudioBuffer viaMaster = renderGraph(*masterGraph, 0, 5'000, 48'000);
    REQUIRE_FALSE(allZero(viaMaster));

    // The same chain with the 333-frame plugin on a bus both tracks feed.
    Fixture onBus;
    onBus.exec(R"({"op":"bus.add","busId":"bus_b","name":"B"})");
    onBus.exec(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_b"}})");
    onBus.exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_b"}})");
    onBus.exec(insert("slt_a", "trk_a", 0));
    onBus.exec(busInsert("slt_p", "bus_b"));
    DoublePlugin busTrackPlugin(200);
    DoublePlugin busPlugin(333, 0.75f);
    AnySource busSource;
    busSource.plugins = {{"slt_a", &busTrackPlugin}, {"slt_p", &busPlugin}};
    auto busGraph = compileDocument(onBus.doc(), onBus.library(), 128, &busSource);
    CHECK(busGraph->totalLatency() == masterGraph->totalLatency());
    CHECK(viaMaster.samples == renderGraph(*busGraph, 0, 5'000, 48'000).samples);

    // Null against the plugin-free render: were trk_b not delayed by trk_a's 200
    // frames before the master's insert, the sum of the two noise clips would
    // differ (the master plugin scales by 0.75).
    Fixture plain;
    const AudioBuffer reference = render(plain.doc(), plain.library(), nullptr);
    REQUIRE(viaMaster.samples.size() == reference.samples.size());
    bool lined = true;
    for (std::size_t i = 0; i < reference.samples.size(); ++i) {
        lined = lined && viaMaster.samples[i] == reference.samples[i] * 0.75f;
    }
    CHECK(lined);
}

// m6c-sidechain (spec, "Latency model" and "Channels and I/O"): a slot's sidechain
// from the document compiles to an edge from the source's post-fader tap into the
// slot's second port, aligned with the main input like any summing input.
namespace {

// The node a keyed source builds: the key port when the slot has a sidechain, is
// not bypassed and the instance reports the capability (engine::keyChannels).
class KeyedSource final : public PluginNodeSource {
public:
    std::unique_ptr<siann::graph::Node> pluginNode(const siann::model::PluginSlot& slot, int channels) const override {
        const auto it = plugins.find(slot.id);
        if (it == plugins.end()) {
            return nullptr;
        }
        auto node = std::make_unique<siann::graph::PluginNode>(*it->second, channels, 48'000, false);
        node->setBypass(slot.bypass);
        node->setKeyChannels(siann::engine::keyChannels(slot, *it->second));
        return node;
    }
    std::map<std::string, DoublePlugin*> plugins;
};

// Tracks A and B carrying the same clip at the same place; B outputs to a muted
// bus, so only A reaches the master unless a test reroutes it.
struct KeyFixture : Fixture {
    KeyFixture() {
        exec(R"({"op":"clip.move","clipId":"clp_b","position":{"domain":"audio","value":"100"}})");
        exec(R"({"op":"bus.add","busId":"bus_m","name":"Muted"})");
        exec(R"({"op":"bus.set_mute","busId":"bus_m","mute":true})");
        exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_m"}})");
    }
    void key(const std::string& slotId, const std::string& source) {
        exec(R"({"op":"plugin.set_sidechain","slotId":")" + slotId + R"(","source":)" + source + "}");
    }
};

}  // namespace

TEST_CASE("PDC null test: a sidechain from the document lines up with the main input", "[engine][plugin][sidechain][pdc]") {
    KeyFixture f;
    f.exec(insert("slt_delay", "trk_a", 0));
    f.exec(insert("slt_key", "trk_a", 1));
    f.key("slt_key", R"({"trackId":"trk_b"})");
    DoublePlugin delay(300);
    DoublePlugin keyed;
    keyed.keyed = true;
    KeyedSource source;
    source.plugins = {{"slt_delay", &delay}, {"slt_key", &keyed}};
    auto graph = compileDocument(f.doc(), f.library(), 128, &source);
    CHECK(graph->totalLatency() == 300);
    const AudioBuffer nulled = renderGraph(*graph, 0, 5'000, 48'000);
    CHECK(allZero(nulled));
    CHECK(keyed.lastKeyChannels.load() == 2);

    // Without the key the track is heard.
    f.key("slt_key", "null");
    DoublePlugin delay2(300);
    DoublePlugin keyed2;
    keyed2.keyed = true;
    KeyedSource unkeyed;
    unkeyed.plugins = {{"slt_delay", &delay2}, {"slt_key", &keyed2}};
    CHECK_FALSE(allZero(render(f.doc(), f.library(), &unkeyed)));
    CHECK(keyed2.lastKeyChannels.load() == 0);
}

TEST_CASE("PDC null test: a sidechain still nulls with the latent insert on the key's track", "[engine][plugin][sidechain][pdc]") {
    KeyFixture f;
    f.exec(insert("slt_delay", "trk_b", 0));
    f.exec(insert("slt_key", "trk_a", 0));
    f.key("slt_key", R"({"trackId":"trk_b"})");
    DoublePlugin delay(300);
    DoublePlugin keyed;
    keyed.keyed = true;
    KeyedSource source;
    source.plugins = {{"slt_delay", &delay}, {"slt_key", &keyed}};
    auto graph = compileDocument(f.doc(), f.library(), 128, &source);
    // The key arrives 300 frames late, so the main edge into the keyed slot waits.
    CHECK(graph->totalLatency() == 300);
    CHECK(allZero(renderGraph(*graph, 0, 5'000, 48'000)));
}

TEST_CASE("PDC null test: a bus as the sidechain source", "[engine][plugin][sidechain][pdc]") {
    KeyFixture f;
    f.exec(R"({"op":"bus.add","busId":"bus_s","name":"Source"})");
    f.exec(R"({"op":"bus.set_output","busId":"bus_s","output":{"busId":"bus_m"}})");
    f.exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_s"}})");
    f.exec(insert("slt_delay", "trk_a", 0));
    f.exec(insert("slt_key", "trk_a", 1));
    f.key("slt_key", R"({"busId":"bus_s"})");
    DoublePlugin delay(300);
    DoublePlugin keyed;
    keyed.keyed = true;
    KeyedSource source;
    source.plugins = {{"slt_delay", &delay}, {"slt_key", &keyed}};
    CHECK(allZero(render(f.doc(), f.library(), &source)));
}

TEST_CASE("PDC null test: a keyed slot on a bus and on the master", "[engine][plugin][sidechain][pdc]") {
    SECTION("on a bus") {
        KeyFixture f;
        f.exec(R"({"op":"bus.add","busId":"bus_k","name":"Keyed"})");
        f.exec(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_k"}})");
        f.exec(insert("slt_delay", "trk_a", 0));
        f.exec(busInsert("slt_key", "bus_k"));
        f.key("slt_key", R"({"trackId":"trk_b"})");
        DoublePlugin delay(300);
        DoublePlugin keyed;
        keyed.keyed = true;
        KeyedSource source;
        source.plugins = {{"slt_delay", &delay}, {"slt_key", &keyed}};
        CHECK(allZero(render(f.doc(), f.library(), &source)));
    }
    SECTION("on the master") {
        KeyFixture f;
        f.exec(insert("slt_delay", "trk_a", 0));
        f.exec(masterInsert("slt_key", 0));
        f.key("slt_key", R"({"trackId":"trk_b"})");
        DoublePlugin delay(300);
        DoublePlugin keyed;
        keyed.keyed = true;
        KeyedSource source;
        source.plugins = {{"slt_delay", &delay}, {"slt_key", &keyed}};
        auto graph = compileDocument(f.doc(), f.library(), 128, &source);
        CHECK(graph->totalLatency() == 300);
        CHECK(allZero(renderGraph(*graph, 0, 5'000, 48'000)));
    }
}

TEST_CASE("A slot whose instance has no sidechain, or that is bypassed, gets no key edge", "[engine][plugin][sidechain]") {
    KeyFixture f;
    f.exec(insert("slt_delay", "trk_b", 0));
    f.exec(insert("slt_key", "trk_a", 0));
    const auto renderWith = [&](bool capability) {
        DoublePlugin delay(300);
        DoublePlugin plugin;
        plugin.keyed = capability;
        KeyedSource source;
        source.plugins = {{"slt_delay", &delay}, {"slt_key", &plugin}};
        auto graph = compileDocument(f.doc(), f.library(), 128, &source);
        return std::make_pair(graph->totalLatency(), renderGraph(*graph, 0, 5'000, 48'000));
    };
    const auto [plainLatency, plain] = renderWith(false);
    f.key("slt_key", R"({"trackId":"trk_b"})");
    const auto [incapableLatency, incapable] = renderWith(false);
    CHECK_FALSE(allZero(incapable));
    CHECK(incapable.samples == plain.samples);
    CHECK(incapableLatency == plainLatency);
    // Bypassed: no edge, no latency from the key's track.
    f.exec(R"({"op":"plugin.set_bypass","slotId":"slt_key","bypass":true})");
    const auto [bypassedLatency, bypassed] = renderWith(true);
    CHECK(bypassed.samples == plain.samples);
    CHECK(bypassedLatency == plainLatency);
    CHECK(siann::engine::keyChannels(*f.doc().pluginSlot("slt_key"), DoublePlugin{}) == 0);
}

// The capability flag alone gives no key port: the port follows the channels the
// instance reports for its sidechain port (a JUCE format whose plugin refused the
// bus reports none).
TEST_CASE("A slot whose instance reports no sidechain channels gets no key port, edge or latency",
          "[engine][plugin][sidechain]") {
    KeyFixture f;
    f.exec(insert("slt_delay", "trk_b", 0));
    f.exec(insert("slt_key", "trk_a", 0));
    const auto renderWith = [&](bool refuses, int* keyChannelsSeen) {
        DoublePlugin delay(300);
        DoublePlugin plugin;
        plugin.keyed = true;
        plugin.refusesKey = refuses;
        KeyedSource source;
        source.plugins = {{"slt_delay", &delay}, {"slt_key", &plugin}};
        auto graph = compileDocument(f.doc(), f.library(), 128, &source);
        auto out = std::make_pair(graph->totalLatency(), renderGraph(*graph, 0, 5'000, 48'000));
        *keyChannelsSeen = plugin.lastKeyChannels.load();
        return out;
    };
    int seen = -1;
    const auto [plainLatency, plain] = renderWith(true, &seen);  // no key in the document yet
    f.key("slt_key", R"({"trackId":"trk_b"})");
    const auto [refusedLatency, refused] = renderWith(true, &seen);
    CHECK(seen == 0);  // the node has its one port and hands the instance no key
    CHECK(refused.samples == plain.samples);
    CHECK(refusedLatency == plainLatency);
    DoublePlugin refusing;
    refusing.keyed = true;
    refusing.refusesKey = true;
    CHECK(refusing.capabilities().sidechain);
    CHECK(siann::engine::keyChannels(*f.doc().pluginSlot("slt_key"), refusing) == 0);
    // The same slot on an instance that takes the key: the edge and its latency.
    const auto [keyedLatency, keyed] = renderWith(false, &seen);
    CHECK(seen == 2);
    CHECK(keyedLatency == 300);
    CHECK(allZero(keyed));
}

// Spec, "Channels and I/O": a key route does not count for solo reach.
TEST_CASE("Soloing the keyed channel silences its key unless the source is soloed too", "[engine][plugin][sidechain][solo]") {
    KeyFixture f;
    f.exec(insert("slt_key", "trk_a", 0));
    const auto rendered = [&] {
        DoublePlugin keyed;
        keyed.keyed = true;
        KeyedSource source;
        source.plugins = {{"slt_key", &keyed}};
        return render(f.doc(), f.library(), &source);
    };
    f.exec(R"({"op":"track.set_solo","trackId":"trk_a","solo":true})");
    const AudioBuffer unkeyed = rendered();  // A soloed, no key: A is heard
    REQUIRE_FALSE(allZero(unkeyed));
    f.key("slt_key", R"({"trackId":"trk_b"})");
    // B is not soloed and the key gives it no reach: solo-silenced, it keys silence.
    CHECK(rendered().samples == unkeyed.samples);
    f.exec(R"({"op":"track.set_solo","trackId":"trk_b","solo":true})");
    CHECK(allZero(rendered()));
    // Without any solo the key is back as well.
    f.exec(R"({"op":"track.set_solo","trackId":"trk_a","solo":false})");
    f.exec(R"({"op":"track.set_solo","trackId":"trk_b","solo":false})");
    CHECK(allZero(rendered()));
}

// Spec, "Channels and I/O": the key is what the source's fader outputs. The keyed
// slot's output, A minus the key, is compared with A alone minus B alone, B heard
// through the master with the same fader.
TEST_CASE("The key follows the source's gain, pan and VCA", "[engine][plugin][sidechain]") {
    const auto check = [](const std::vector<std::string>& edits, bool keySilent) {
        const auto rendered = [](KeyFixture& f) {
            DoublePlugin keyed;
            keyed.keyed = true;
            KeyedSource source;
            source.plugins = {{"slt_key", &keyed}};
            return render(f.doc(), f.library(), &source);
        };
        KeyFixture f;
        f.exec(insert("slt_key", "trk_a", 0));
        for (const std::string& edit : edits) {
            f.exec(edit);
        }
        const AudioBuffer alone = rendered(f);  // A, unkeyed
        f.key("slt_key", R"({"trackId":"trk_b"})");
        const AudioBuffer keyed = rendered(f);
        f.key("slt_key", "null");
        f.exec(R"({"op":"track.set_mute","trackId":"trk_a","mute":true})");
        f.exec(R"({"op":"track.set_output","trackId":"trk_b","output":null})");
        const AudioBuffer source = rendered(f);  // B's post-fader signal
        REQUIRE(keyed.samples.size() == alone.samples.size());
        REQUIRE(source.samples.size() == alone.samples.size());
        CHECK(allZero(source) == keySilent);
        // Not the null of an unchanged key: the edit is heard through the key.
        CHECK_FALSE(allZero(keyed));
        bool follows = true;
        for (std::size_t i = 0; i < keyed.samples.size(); ++i) {
            follows = follows && std::abs(keyed.samples[i] - (alone.samples[i] - source.samples[i])) <= 1e-6f;
        }
        CHECK(follows);
    };
    const std::string vca = R"({"op":"vca.add","vcaId":"vca_1","name":"VCA"})";
    const std::string group = R"({"op":"group.add","groupId":"grp_1","name":"G","members":["track:trk_b"],"vcaId":"vca_1"})";
    SECTION("gain") { check({R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-6000})"}, false); }
    SECTION("pan") { check({R"({"op":"track.set_pan","trackId":"trk_b","pan":5000})"}, false); }
    SECTION("a VCA's gain") {
        check({vca, group, R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-6000})"}, false);
    }
    SECTION("a VCA's mute") { check({vca, group, R"({"op":"vca.set_mute","vcaId":"vca_1","mute":true})"}, true); }
}
