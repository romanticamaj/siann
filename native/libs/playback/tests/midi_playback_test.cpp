// MIDI clips played by an instrument plugin in the live graph and in a render
// (m6b-midi-graph; spec, "MIDI", MIDI playback, and "Latency model"), with the
// instrument layout of siann_test_plugin: it adds 1 to its input at the sample of each
// note-on and counts the keys that are down in "heldNotes".

#include <catch2/catch_test_macros.hpp>

#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <string>
#include <vector>

#include "support/live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/held_notes.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/plugin_instances.hpp"

using namespace live_rig;

namespace {

void setLayout(const char* value) {
#if defined(_WIN32)
    _putenv_s("SIANN_TEST_PLUGIN_LAYOUT", value);
#else
    setenv("SIANN_TEST_PLUGIN_LAYOUT", value, 1);
#endif
}

// Every siann_test_plugin loaded meanwhile is the instrument layout.
struct InstrumentLayout {
    InstrumentLayout() { setLayout("instrument"); }
    ~InstrumentLayout() { setLayout(""); }
    InstrumentLayout(const InstrumentLayout&) = delete;
    InstrumentLayout& operator=(const InstrumentLayout&) = delete;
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

std::string insertPlugin(const std::string& slotId, const std::string& trackId,
                         const std::string& stateBlob = "null") {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":)" + stateBlob + "}";
}

int parameterIndex(host::PluginInstance& instance, const std::string& name) {
    const auto parameters = instance.control().parameters();
    for (std::size_t i = 0; i < parameters.size(); ++i) {
        if (parameters[i].name == name) {
            return static_cast<int>(i);
        }
    }
    FAIL("no parameter " << name);
    return -1;
}

double heldNotes(Live& live) {
    host::PluginInstance* instance = live.engine.plugins().instance("slt_keys");
    REQUIRE(instance != nullptr);
    return std::round(instance->control().getParameter(parameterIndex(*instance, "heldNotes")) *
                      static_cast<double>(host::HeldNotes::kKeys));
}

// A MIDI clip of one quarter note's length per note, `key` from `tick` for `length`.
std::string note(const std::string& clipId, std::int64_t tick, std::int64_t length, int key = 60) {
    return R"({"op":"midi_clip.place","clipId":")" + clipId +
           R"(","trackId":"trk_keys","position":{"domain":"music","value":")" + std::to_string(tick) +
           R"("},"length":")" + std::to_string(length) + R"(","events":[["0",144,)" + std::to_string(key) +
           R"(,100],[")" + std::to_string(length) + R"(",128,)" + std::to_string(key) + ",0]]}";
}

// trk_a is audio behind a plugin of 512 frames' latency, trk_keys an instrument track
// whose plugin has none; trk_b is audio without a plugin.
struct KeysFixture : Fixture {
    InstrumentLayout layout;
    host::ClapPluginHost host;

    KeysFixture() {
        host::PluginDescriptor descriptor;
        descriptor.format = "clap";
        descriptor.uid = "org.siann.test-plugin";
        descriptor.path = SIANN_TEST_PLUGIN_CLAP;
        auto instance = host.instantiate(descriptor, 48'000, kBlock);
        instance->control().setParameter(parameterIndex(*instance, "latency"), 1.0);
        const auto state = instance->control().getState();
        const std::string text(state.begin(), state.end());
        const std::string hash = hash::formatHash(hash::sha256(text));
        fs::create_directories(bundle() / "blobs");
        io::writeFileAtomic(playback::blobPath(bundle(), hash), text);
        exec(insertPlugin("slt_late", "trk_a", "\"" + hash + "\""));
        exec(R"({"op":"track.add","trackId":"trk_keys","name":"Keys","channels":2,"kind":"instrument"})");
        exec(insertPlugin("slt_keys", "trk_keys"));
    }

    // The restored plugin asks for a restart to its latency, which the host services.
    void makeLate(host::PluginInstance* instance) {
        REQUIRE(instance != nullptr);
        host.runMainThreadCallbacks();
        REQUIRE(instance->latencyFrames() == 512);
    }

    PlaybackOptions options() {
        PlaybackOptions o = testOptions();
        o.playOnStart = false;
        o.pluginHosts = playback::PluginHosts{{"clap", &host}};
        o.pluginRegistry = &registry();
        return o;
    }
};

void pump(Live& live, host::ClapPluginHost& host, int blocks) {
    for (int b = 0; b < blocks; ++b) {
        live.device.pumpAll(1, live.out);
        host.runMainThreadCallbacks();
        live.engine.tick();
        live.engine.butler().runOnce();
        live.engine.tick();
    }
}

// The transport plays from 0; returns the output frame of the first playing block.
std::size_t play(Live& live, host::ClapPluginHost& host) {
    live.engine.transport().play();
    for (int i = 0; i < 64; ++i) {
        const std::size_t at = live.out[0].size();
        pump(live, host, 1);
        if (live.engine.driver().playing()) {
            return at;
        }
    }
    FAIL("the transport never started");
    return 0;
}

}  // namespace

TEST_CASE("midi playback: an instrument track is compensated like an audio track", "[playback][midi][pdc]") {
    KeysFixture f;
    // An impulse at frame 1250 of the audio track, and a note there (tick 100).
    media::AudioBuffer impulse;
    impulse.info = media::AudioInfo{2, 48'000, 100};
    impulse.samples.assign(200, 0.0f);
    impulse.samples[0] = impulse.samples[1] = 0.25f;
    io::writeFileAtomic(f.dir.path() / "impulse.wav", media::encodeWavFloat32(impulse));
    session::importMedia(f.session, f.dir.path() / "impulse.wav", "med_imp", "test", "t");
    f.exec(R"({"op":"clip.remove","clipId":"clp_a"})");
    f.exec(R"({"op":"clip.remove","clipId":"clp_b"})");
    f.exec(place("clp_i", "trk_a", "med_imp", 1'250, 0, 100));
    Live live(f.session, f.options());
    f.makeLate(live.engine.plugins().instance("slt_late"));
    f.exec(note("mcl_1", 100, 1'920));
    live.engine.update(f.doc());
    pump(live, f.host, 4);
    REQUIRE(live.engine.plugins().status("slt_keys")->latencyFrames == 0);
    REQUIRE(live.engine.driver().liveGraph()->totalLatency() == 512);
    const std::size_t start = play(live, f.host);
    pump(live, f.host, 12);
    std::vector<float> expected(live.out[0].size(), 0.0f);
    expected[start + 1'250 + 512] = 1.25f;  // both at timeline frame 1250
    CHECK(live.out[0] == expected);
    CHECK(live.out[1] == expected);
    // The instrument track streams nothing.
    CHECK(live.engine.streamFor("trk_keys") == nullptr);
}

TEST_CASE("midi playback: the offline render equals the live graph bit for bit", "[playback][midi][render]") {
    KeysFixture f;
    f.exec(note("mcl_1", 40, 500));
    f.exec(note("mcl_2", 41, 2'000, 64));  // overlaps it
    f.exec(note("mcl_3", 1'001, 333));
    f.exec(R"({"op":"track.set_gain","trackId":"trk_keys","gainMilliDb":-7000})");
    f.exec(R"({"op":"track.set_pan","trackId":"trk_keys","pan":-30})");
    constexpr std::int64_t frames = 100 * kBlock;

    playback::RenderInstanceSet instances(f.doc(), f.options().pluginHosts, &registry(), f.bundle(), kBlock);
    REQUIRE(instances.failures().empty());
    f.makeLate(instances.instance("slt_late"));
    const media::AudioBuffer rendered =
        engine::renderOffline(f.doc(), engine::loadMedia(f.doc(), f.bundle()), engine::RenderOptions{0, frames, 192},
                              &instances);
    const media::AudioBuffer dry =
        engine::renderOffline(f.doc(), engine::loadMedia(f.doc(), f.bundle()), engine::RenderOptions{0, frames, kBlock});
    CHECK(rendered.samples != dry.samples);  // the notes are in it

    Live live(f.session, f.options());
    f.makeLate(live.engine.plugins().instance("slt_late"));
    f.exec(addTrack("trk_empty"));  // compiled again, for the latency
    live.engine.update(f.doc());
    pump(live, f.host, 4);
    REQUIRE(live.engine.driver().liveGraph()->totalLatency() == 512);
    const std::size_t start = play(live, f.host);
    pump(live, f.host, 104);
    const std::size_t latency = start + 512;
    std::size_t different = 0;
    for (std::size_t i = 2 * kBlock; i < static_cast<std::size_t>(frames); ++i) {  // past the rise
        for (std::size_t c = 0; c < 2; ++c) {
            different += live.out[c][i + latency] != rendered.samples[i * 2 + c] ? 1 : 0;
        }
    }
    CHECK(different == 0);
    CHECK(live.engine.driver().midiEventsDropped() == 0);
}

TEST_CASE("midi playback: editing a sounding clip ends its note", "[playback][midi]") {
    KeysFixture f;
    Live live(f.session, f.options());
    f.makeLate(live.engine.plugins().instance("slt_late"));  // or its restart swaps the graph
    f.exec(note("mcl_1", 0, 192'000));
    live.engine.update(f.doc());
    pump(live, f.host, 4);
    play(live, f.host);
    pump(live, f.host, 4);
    CHECK(heldNotes(live) == 1.0);
    SECTION("mute") { f.exec(R"({"op":"midi_clip.set_mute","clipId":"mcl_1","muted":true})"); }
    SECTION("remove") { f.exec(R"({"op":"midi_clip.remove","clipId":"mcl_1"})"); }
    SECTION("another edit: a graph swap does not start the note again") {
        f.exec(note("mcl_2", 96'000, 960));
    }
    SECTION("the plugin is no longer the first slot") {
        f.exec(insertPlugin("slt_new", "trk_keys"));
    }
    live.engine.update(f.doc());
    pump(live, f.host, 8);
    CHECK_FALSE(live.engine.driver().transitionInFlight());
    CHECK(heldNotes(live) == 0.0);
}

TEST_CASE("midi playback: an instrument track costs no stream", "[playback][midi]") {
    KeysFixture f;
    f.exec(note("mcl_1", 0, 960));
    Live live(f.session, f.options());
    const auto before = live.engine.estimateCost(f.doc());
    CHECK(before.newStreams == 0);
    f.exec(R"({"op":"track.add","trackId":"trk_2","name":"2","channels":2,"kind":"instrument"})");
    const auto after = live.engine.estimateCost(f.doc());
    CHECK(after.newStreams == 0);
    CHECK(after.bytes == before.bytes);
    CHECK(after.nodes == before.nodes + 3);
}
