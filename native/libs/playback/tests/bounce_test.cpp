// Bounce and stems (m6c-bounce; spec, "siann-graph and siann-engine", Bounce and
// stems, and "Graph ownership", Bounce). PlaybackEngine::beginBounce takes the
// live graph from a playing engine, BounceRun::render drives it offline in one
// pass, and endBounce gives it back. Every expectation comes from
// engine::renderOffline of a document (the full one for the mix, one reduced to
// the channel for a stem) or from the manual device's realtime output, never from
// the bounce itself. The test thread plays both the command thread and the
// offline-render thread; the butler is driven by the bounce (butlerThread off).

#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <cstdint>
#include <optional>
#include <string>
#include <vector>

#include "support/live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/plugin_instances.hpp"

using namespace live_rig;
using playback::BounceError;
using playback::PluginHosts;
using playback::RenderInstanceSet;

namespace {

using Outputs = std::vector<media::AudioBuffer>;

Outputs bounce(Live& live, const std::vector<std::string>& targets, std::int64_t start = 0,
               std::optional<std::int64_t> frames = std::nullopt) {
    auto run = live.engine.beginBounce(start, frames, targets);
    REQUIRE(run != nullptr);
    Outputs out = run->render();
    live.engine.endBounce();
    return out;
}

media::AudioBuffer reference(const Document& document, const fs::path& bundle, std::int64_t start, std::int64_t frames,
                             const engine::PluginNodeSource* plugins = nullptr) {
    return engine::renderOffline(document, engine::loadMedia(document, bundle),
                                 engine::RenderOptions{start, frames, kBlock}, plugins);
}

Document withCommands(Document document, const std::vector<std::string>& commands) {
    for (const std::string& json : commands) {
        document = command::prepare(document, cmd(json)).result;
    }
    return document;
}

bool silent(const media::AudioBuffer& buffer) {
    for (const float s : buffer.samples) {
        if (s != 0.0f) {
            return false;
        }
    }
    return true;
}

// Interleaved stereo frames [from, to) of a buffer.
std::vector<float> frames(const media::AudioBuffer& buffer, std::int64_t from, std::int64_t to) {
    return {buffer.samples.begin() + from * 2, buffer.samples.begin() + to * 2};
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
std::string masterGain(int milliDb) {
    return R"({"op":"master.set_gain","gainMilliDb":)" + std::to_string(milliDb) + "}";
}

// Plays a few blocks first, so the graph the bounce takes carries state from playback.
void checkMix(Fixture& f, const PlaybackOptions& options = testOptions(),
              const engine::PluginNodeSource* plugins = nullptr) {
    Live live(f.session, options);
    live.pump(6);
    const std::int64_t end = engine::documentEnd(f.doc());
    const Outputs out = bounce(live, {"mix"});
    REQUIRE(out.size() == 1);
    const media::AudioBuffer expected = reference(f.doc(), f.bundle(), 0, end, plugins);
    CHECK(out[0].info.channels == 2);
    CHECK(out[0].info.sampleRate == 48'000);
    CHECK(out[0].info.frames == end);
    CHECK(out[0].samples == expected.samples);
    CHECK(live.engine.underruns() == 0);
}

// ---- plugins --------------------------------------------------------------------

const host::PluginRegistry& approvedTestPlugin() {
    static const host::PluginRegistry registry = [] {
        host::PluginRegistry r;
        r.addScanned("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin");
        r.setProbed("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin", "org.siann.test-plugin");
        r.approve("clap", SIANN_TEST_PLUGIN_CLAP, true);
        return r;
    }();
    return registry;
}

std::string descriptor() {
    return R"("descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})";
}
std::string trackSlot(const std::string& slotId, const std::string& trackId) {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":0,"slotId":")" + slotId + R"(",)" +
           descriptor();
}
std::string masterSlot(const std::string& slotId) {
    return R"({"op":"plugin.insert","master":true,"index":0,"slotId":")" + slotId + R"(",)" + descriptor();
}

PlaybackOptions pluginOptions(host::ClapPluginHost& host) {
    PlaybackOptions o = testOptions();
    o.pluginHosts = PluginHosts{{"clap", &host}};
    o.pluginRegistry = &approvedTestPlugin();
    return o;
}

}  // namespace

// ---- 1. the mix equals renderOffline from frame 0 ----------------------------------

TEST_CASE("The mix of a bounce equals renderOffline from frame 0: overlapping gained clips", "[bounce]") {
    Fixture f;
    f.exec(place("clp_a2", "trk_a", "med_st", 20'000, 5'000, 25'000));
    f.exec(R"({"op":"clip.set_gain","clipId":"clp_a2","gainMilliDb":-6000})");
    f.exec(R"({"op":"track.set_pan","trackId":"trk_b","pan":-4000})");
    checkMix(f);
}

TEST_CASE("The mix of a bounce equals renderOffline: buses, sends and a three-level bus chain", "[bounce]") {
    Fixture f;
    for (const char* id : {"bus_1", "bus_2", "bus_3", "bus_fx"}) {
        f.exec(addBus(id));
    }
    f.exec(routeTrack("trk_a", "bus_1"));
    f.exec(routeBus("bus_1", "bus_2"));
    f.exec(routeBus("bus_2", "bus_3"));
    f.exec(R"({"op":"send.add","sendId":"snd_b","trackId":"trk_b","busId":"bus_fx","pre":true})");
    f.exec(R"({"op":"send.set_level","sendId":"snd_b","levelMilliDb":-6000})");
    f.exec(R"({"op":"bus.set_gain","busId":"bus_2","gainMilliDb":-2000})");
    f.exec(R"({"op":"bus.set_pan","busId":"bus_fx","pan":3000})");
    checkMix(f);
}

TEST_CASE("The mix of a bounce equals renderOffline: a VCA", "[bounce][vca]") {
    Fixture f;
    f.exec(addBus("bus_g"));
    f.exec(routeTrack("trk_b", "bus_g"));
    f.exec(R"({"op":"vca.add","vcaId":"vca_1","name":"VCA"})");
    f.exec(R"({"op":"group.add","groupId":"grp_1","name":"G","members":["bus:bus_g","track:trk_a"],"vcaId":"vca_1"})");
    f.exec(R"({"op":"vca.set_gain","vcaId":"vca_1","gainMilliDb":-4500})");
    checkMix(f);
}

TEST_CASE("The mix of a bounce equals renderOffline: the master at -6 dB, then muted", "[bounce][master]") {
    Fixture f;
    f.exec(masterGain(-6'000));
    checkMix(f);
    f.exec(R"({"op":"master.set_mute","muted":true})");
    checkMix(f);
}

TEST_CASE("The mix of a bounce equals renderOffline: faded and muted clips", "[bounce][fades]") {
    Fixture f;
    f.exec(place("clp_a2", "trk_a", "med_st", 15'000, 5'000, 30'000));
    f.exec(R"({"op":"clip.set_fade","clipId":"clp_a","fadeIn":{"length":"4801","curve":"linear"},)"
           R"("fadeOut":{"length":"6000","curve":"equal_power"}})");
    f.exec(R"({"op":"clip.set_fade","clipId":"clp_b","fadeIn":{"length":"9500","curve":"equal_power"}})");
    f.exec(R"({"op":"clip.set_mute","clipId":"clp_a2","muted":true})");
    checkMix(f);
}

TEST_CASE("The mix of a bounce equals renderOffline: an automation lane", "[bounce][automation]") {
    Fixture f;
    f.exec(R"({"op":"automation.add_lane","laneId":"aut_g","target":{"ref":"track:trk_a","param":"gain"},)"
           R"("points":[{"position":"1000","value":0},{"position":"1001","value":-6000},)"
           R"({"position":"30003","value":-30000}]})");
    checkMix(f);
}

TEST_CASE("The mix of a bounce equals renderOffline: a latent track insert and a latent master insert",
          "[bounce][plugin][pdc]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(trackSlot("slt_t", "trk_a"));
    f.exec(masterSlot("slt_m"));
    // The reference renders through its own, fresh instances of the same plugin.
    const RenderInstanceSet set(f.doc(), PluginHosts{{"clap", &host}}, &approvedTestPlugin(), f.bundle(), kBlock);
    Live live(f.session, pluginOptions(host));
    REQUIRE(live.engine.driver().liveGraph() != nullptr);
    CHECK(live.engine.driver().liveGraph()->totalLatency() == 128);
    live.pump(6);
    host.runMainThreadCallbacks();
    const std::int64_t end = engine::documentEnd(f.doc());
    const Outputs out = bounce(live, {"mix"});
    const media::AudioBuffer expected = reference(f.doc(), f.bundle(), 0, end, &set);
    CHECK(out[0].samples == expected.samples);
    CHECK_FALSE(silent(out[0]));
}

// ---- 2. offline equals realtime ------------------------------------------------------

TEST_CASE("The mix of a bounce equals the manual device's realtime output after the fade-in", "[bounce][null]") {
    Fixture f;
    f.exec(addBus("bus_fx"));
    f.exec(R"({"op":"send.add","sendId":"snd_a","trackId":"trk_a","busId":"bus_fx"})");
    f.exec(masterGain(-3'000));
    Live live(f.session);
    const std::int64_t end = engine::documentEnd(f.doc());
    const int n = static_cast<int>(end / kBlock);
    live.pump(n);
    const Outputs out = bounce(live, {"mix"}, 0, static_cast<std::int64_t>(n) * kBlock);
    std::vector<float> bounced[2];
    for (std::int64_t i = 0; i < static_cast<std::int64_t>(n) * kBlock; ++i) {
        bounced[0].push_back(out[0].samples[static_cast<std::size_t>(i * 2)]);
        bounced[1].push_back(out[0].samples[static_cast<std::size_t>(i * 2 + 1)]);
    }
    CHECK(blocks(live.out[0], 1, n) == blocks(bounced[0], 1, n));
    CHECK(blocks(live.out[1], 1, n) == blocks(bounced[1], 1, n));
}

// ---- 3. stems ------------------------------------------------------------------------

namespace {

// trk_a (-2 dB, pan right) to the master with a post-fader send to bus_x; trk_b
// (mono) into bus_fx (-3 dB); the master at -6 dB.
void stemSession(Fixture& f) {
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-2000})");
    f.exec(R"({"op":"track.set_pan","trackId":"trk_a","pan":3000})");
    f.exec(addBus("bus_fx"));
    f.exec(addBus("bus_x"));
    f.exec(routeTrack("trk_b", "bus_fx"));
    f.exec(R"({"op":"bus.set_gain","busId":"bus_fx","gainMilliDb":-3000})");
    f.exec(R"({"op":"send.add","sendId":"snd_a","trackId":"trk_a","busId":"bus_x"})");
    f.exec(masterGain(-6'000));
}

}  // namespace

TEST_CASE("A track stem and a bus stem equal renderOffline of the document reduced to that channel",
          "[bounce][stems]") {
    Fixture f;
    stemSession(f);
    Live live(f.session);
    live.pump(4);
    const std::int64_t end = engine::documentEnd(f.doc());
    const Outputs out = bounce(live, {"track:trk_a", "track:trk_b", "bus:bus_fx", "mix"});
    REQUIRE(out.size() == 4);
    const Document doc = f.doc();
    const Document onlyA = withCommands(doc, {R"({"op":"track.remove","trackId":"trk_b"})",
                                              R"({"op":"bus.remove","busId":"bus_fx"})",
                                              R"({"op":"bus.remove","busId":"bus_x"})", masterGain(0)});
    const Document onlyB = withCommands(doc, {R"({"op":"track.set_output","trackId":"trk_b","output":null})",
                                              R"({"op":"track.remove","trackId":"trk_a"})",
                                              R"({"op":"bus.remove","busId":"bus_fx"})",
                                              R"({"op":"bus.remove","busId":"bus_x"})", masterGain(0)});
    const Document onlyFx = withCommands(doc, {R"({"op":"track.remove","trackId":"trk_a"})",
                                               R"({"op":"bus.remove","busId":"bus_x"})", masterGain(0)});
    CHECK(out[0].samples == reference(onlyA, f.bundle(), 0, end).samples);
    CHECK(out[1].samples == reference(onlyB, f.bundle(), 0, end).samples);
    CHECK(out[2].samples == reference(onlyFx, f.bundle(), 0, end).samples);
    CHECK(out[3].samples == reference(doc, f.bundle(), 0, end).samples);
    for (const media::AudioBuffer& output : out) {
        CHECK(output.info.channels == 2);
        CHECK(output.info.frames == end);
        CHECK_FALSE(silent(output));
    }
}

TEST_CASE("A mono track's stem is stereo, and a muted or solo-silenced track's stem is silent", "[bounce][stems]") {
    Fixture f;
    Live live(f.session);
    live.pump(2);
    SECTION("mono is stereo") {
        const Outputs out = bounce(live, {"track:trk_b"});
        REQUIRE(out[0].info.channels == 2);
        bool left = false;
        bool right = false;
        for (std::size_t i = 0; i + 1 < out[0].samples.size(); i += 2) {
            left = left || out[0].samples[i] != 0.0f;
            right = right || out[0].samples[i + 1] != 0.0f;
        }
        CHECK(left);
        CHECK(right);
    }
    SECTION("muted") {
        f.exec(R"({"op":"track.set_mute","trackId":"trk_a","mute":true})");
        live.engine.update(f.doc());
        live.pump(2);
        const Outputs out = bounce(live, {"track:trk_a", "track:trk_b"});
        CHECK(silent(out[0]));
        CHECK_FALSE(silent(out[1]));
    }
    SECTION("solo-silenced") {
        f.exec(R"({"op":"track.set_solo","trackId":"trk_a","solo":true})");
        live.engine.update(f.doc());
        live.pump(8);
        const Outputs out = bounce(live, {"track:trk_a", "track:trk_b"});
        CHECK_FALSE(silent(out[0]));
        CHECK(silent(out[1]));
    }
}

TEST_CASE("Unknown or malformed targets are refused before anything stops", "[bounce][stems]") {
    Fixture f;
    Live live(f.session);
    live.pump(2);
    const auto code = [&](const std::vector<std::string>& targets) {
        try {
            (void)live.engine.beginBounce(0, std::nullopt, targets);
        } catch (const BounceError& error) {
            return error.code();
        }
        return std::string("none");
    };
    CHECK(code({"track:trk_zz"}) == "not_found");
    CHECK(code({"bus:bus_zz"}) == "not_found");
    CHECK(code({"master"}) == "invalid_params");
    CHECK(code({}) == "invalid_params");
    CHECK_FALSE(live.engine.bouncing());
    CHECK(live.engine.driver().state() == realtime::DriverState::realtime);
    CHECK(live.engine.transport().playing());
}

// ---- 4. stems line up ------------------------------------------------------------------

TEST_CASE("Stems line up under a latent insert and, without master processing, sum to the mix",
          "[bounce][stems][pdc]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(trackSlot("slt_t", "trk_a"));
    Live live(f.session, pluginOptions(host));
    live.pump(4);
    host.runMainThreadCallbacks();
    const std::int64_t end = engine::documentEnd(f.doc());
    const Outputs out = bounce(live, {"track:trk_a", "track:trk_b", "mix"});
    const Document onlyA = withCommands(f.doc(), {R"({"op":"track.remove","trackId":"trk_b"})"});
    const Document onlyB = withCommands(f.doc(), {R"({"op":"track.remove","trackId":"trk_a"})"});
    const RenderInstanceSet set(onlyA, PluginHosts{{"clap", &host}}, &approvedTestPlugin(), f.bundle(), kBlock);
    CHECK(out[0].samples == reference(onlyA, f.bundle(), 0, end, &set).samples);
    CHECK(out[1].samples == reference(onlyB, f.bundle(), 0, end).samples);
    // Every track at unity into the master, no master insert: the stems, summed in
    // the master's order, are the mix.
    std::vector<float> sum(out[0].samples.size());
    for (std::size_t i = 0; i < sum.size(); ++i) {
        sum[i] = out[0].samples[i] + out[1].samples[i];
    }
    CHECK(sum == out[2].samples);
}

// ---- 5. range, transport and edits --------------------------------------------------

TEST_CASE("A bounce honours start and frames", "[bounce]") {
    Fixture f;
    Live live(f.session);
    live.pump(2);
    const Outputs out = bounce(live, {"mix", "track:trk_b"}, 3'000, 10'001);
    REQUIRE(out.size() == 2);
    CHECK(out[0].info.frames == 10'001);
    CHECK(out[0].samples == reference(f.doc(), f.bundle(), 3'000, 10'001).samples);
}

TEST_CASE("A bounce while playing stops the transport, restores the playhead and plays on afterwards as renderOffline",
          "[bounce][transport]") {
    Fixture f;
    Live live(f.session);
    live.pump(12);
    REQUIRE(live.engine.transport().playing());
    const std::int64_t playhead = live.engine.driver().playhead();
    REQUIRE(playhead > 0);

    auto run = live.engine.beginBounce(0, 20'000, {"mix"});
    CHECK(live.engine.bouncing());
    CHECK(live.engine.driver().state() == realtime::DriverState::offline);
    CHECK_FALSE(live.engine.transport().playing());
    // Edits meanwhile: a fader edit (a parameter set) and a structural one. Neither
    // is in the output; both are heard afterwards.
    const Document before = f.doc();
    f.exec(R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-9000})");
    live.engine.update(f.doc());
    f.exec(R"({"op":"clip.set_mute","clipId":"clp_b","muted":true})");
    live.engine.update(f.doc());
    live.engine.tick();
    const std::size_t compiles = live.engine.compileCount();
    const Outputs out = run->render();
    CHECK(live.engine.compileCount() == compiles);  // nothing compiled while offline
    live.engine.endBounce();
    CHECK_FALSE(live.engine.bouncing());
    CHECK(out[0].samples == reference(before, f.bundle(), 0, 20'000).samples);

    CHECK(live.engine.driver().state() == realtime::DriverState::realtime);  // the device runs again
    live.out.assign(2, {});
    live.pump(4);
    CHECK_FALSE(live.engine.transport().playing());
    CHECK(live.engine.driver().playhead() == playhead + kBlock);  // where the fade-out left it

    // Playing again from 0 is renderOffline of the newest document after the fade-in.
    live.engine.transport().locate(0);
    live.engine.transport().play();
    live.engine.butler().runOnce();
    live.engine.tick();
    live.out.assign(2, {});
    const std::int64_t end = engine::documentEnd(f.doc());
    const int n = static_cast<int>(end / kBlock);
    live.pump(n);
    const auto expected = offline(f.doc(), f.bundle(), static_cast<std::int64_t>(n) * kBlock);
    CHECK(blocks(live.out[0], 1, n) == blocks(expected[0], 1, n));
    CHECK(blocks(live.out[1], 1, n) == blocks(expected[1], 1, n));
    CHECK(live.engine.underruns() == 0);
}

TEST_CASE("A bounce while playing ducks the output to silence over the fade before the device stops",
          "[bounce][transport]") {
    Fixture f;
    Live live(f.session);
    live.pump(12);
    REQUIRE(live.engine.transport().playing());
    const std::int64_t playhead = live.engine.driver().playhead();
    const std::size_t heard = live.out[0].size();
    const auto expected = offline(f.doc(), f.bundle(), playhead + 2 * kBlock);

    auto run = live.engine.beginBounce(0, 1'000, {"mix"});
    // The engine waited for the callback (the rig pumps the manual device while it
    // waits): one more block, the fade-out from full level, rendered while rolling.
    REQUIRE(live.out[0].size() == heard + static_cast<std::size_t>(kBlock));
    for (int c = 0; c < 2; ++c) {
        INFO("channel " << c);
        const auto& out = live.out[static_cast<std::size_t>(c)];
        bool ramp = true;
        for (int i = 0; i < kBlock; ++i) {
            const float gain = static_cast<float>(kBlock - i) / static_cast<float>(kBlock);
            const float want = expected[static_cast<std::size_t>(c)][static_cast<std::size_t>(playhead + i)] * gain;
            ramp = ramp && out[heard + static_cast<std::size_t>(i)] == want;
        }
        CHECK(ramp);
        CHECK(out[heard] != 0.0f);  // the fade starts at full level: no cut at the stop
    }
    CHECK_FALSE(live.engine.transport().playing());
    (void)run->render();
    live.engine.endBounce();
    CHECK(live.engine.driver().playhead() == playhead + kBlock);
}

TEST_CASE("A bounce while stopped does not wait for a fade", "[bounce][transport]") {
    Fixture f;
    Live live(f.session);
    live.pump(4);
    live.engine.transport().stop();
    live.pump(2);
    const std::size_t heard = live.out[0].size();
    auto run = live.engine.beginBounce(0, 1'000, {"mix"});
    CHECK(live.out[0].size() == heard);
    (void)run->render();
    live.engine.endBounce();
}

// ---- monitoring: offline rendering ignores `monitor` and renders the clips --------

TEST_CASE("A track monitoring its input, or armed on auto while stopped, bounces its clips as renderOffline",
          "[bounce][monitor]") {
    Fixture f;
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_a","monitor":"input"})");
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_b","monitor":"auto"})");
    f.exec(place("clp_b0", "trk_b", "med_mono", 0, 0, 1'000));  // trk_b sounds from frame 0
    Live live(f.session);
    live.engine.monitorGate("trk_b").armed = true;
    live.pump(4);
    live.engine.transport().stop();
    live.pump(4);  // stopped and armed: trk_b's monitor has moved to the input
    const std::int64_t end = engine::documentEnd(f.doc());
    const Outputs out = bounce(live, {"mix", "track:trk_a", "track:trk_b"});
    REQUIRE(out.size() == 3);
    const Document doc = f.doc();
    const Document onlyA = withCommands(doc, {R"({"op":"track.remove","trackId":"trk_b"})"});
    const Document onlyB = withCommands(doc, {R"({"op":"track.remove","trackId":"trk_a"})"});
    CHECK(out[0].samples == reference(doc, f.bundle(), 0, end).samples);
    CHECK(out[1].samples == reference(onlyA, f.bundle(), 0, end).samples);
    CHECK(out[2].samples == reference(onlyB, f.bundle(), 0, end).samples);
    CHECK_FALSE(silent(out[1]));
    CHECK_FALSE(silent(out[2]));
}

TEST_CASE("A track monitoring its input behind another track's latent insert bounces its compensated clips",
          "[bounce][monitor][plugin][pdc]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(trackSlot("slt_t", "trk_b"));
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_a","monitor":"input"})");
    const RenderInstanceSet set(f.doc(), PluginHosts{{"clap", &host}}, &approvedTestPlugin(), f.bundle(), kBlock);
    Live live(f.session, pluginOptions(host));
    REQUIRE(live.engine.driver().liveGraph() != nullptr);
    REQUIRE(live.engine.driver().liveGraph()->totalLatency() == 64);
    live.pump(6);  // trk_a's compensation line stored none of its monitored input
    host.runMainThreadCallbacks();
    const std::int64_t end = engine::documentEnd(f.doc());
    const Outputs out = bounce(live, {"mix"});
    CHECK(out[0].samples == reference(f.doc(), f.bundle(), 0, end, &set).samples);
}

TEST_CASE("A second bounce while one runs is bounce_active", "[bounce]") {
    Fixture f;
    Live live(f.session);
    live.pump(2);
    auto run = live.engine.beginBounce(0, 1'000, {"mix"});
    try {
        (void)live.engine.beginBounce(0, 1'000, {"mix"});
        FAIL("a second bounce started");
    } catch (const BounceError& error) {
        CHECK(error.code() == "bounce_active");
    }
    (void)run->render();
    live.engine.endBounce();
}

// The bounce renders the document of sourceRevision and its automation, never a
// value only the dispatcher's overlay holds (spec, "Graph ownership", Bounce, item 4).
TEST_CASE("A bounce is gesture_open while a gesture or an armed lane's write entry holds a parameter, before "
          "anything stops",
          "[bounce][gesture]") {
    Fixture f;
    f.exec(R"({"op":"automation.add_lane","laneId":"aut_g","target":{"ref":"track:trk_a","param":"gain"},)"
           R"("points":[{"position":"0","value":-12000},{"position":"20000","value":0}]})");
    Live live(f.session);
    live.pump(4);
    const auto code = [&] {
        try {
            auto run = live.engine.beginBounce(0, 20'000, {"mix"});
            (void)run->render();
            live.engine.endBounce();
        } catch (const BounceError& error) {
            return error.code();
        }
        return std::string("none");
    };
    const auto untouched = [&] {
        CHECK_FALSE(live.engine.bouncing());
        CHECK(live.engine.driver().state() == realtime::DriverState::realtime);
        CHECK(live.engine.transport().playing());
    };
    const std::uint32_t gain = graph::TrackFaderNode::kGainMilliDb;
    SECTION("a gesture that moved") {
        live.engine.beginGesture("trk_a", gain);
        live.engine.updateGesture("trk_a", gain, -30'000, 0);
        live.pump(2);
        CHECK(code() == "gesture_open");
        untouched();
        live.engine.cancelGesture("trk_a", gain);
        live.pump(2);
    }
    SECTION("an armed Write lane, whose entry holds the fader over the lane") {
        live.engine.arm({playback::LaneTargetRef{"track:trk_a", "gain"}}, playback::PassMode::write, false, "tester");
        live.pump(2);
        CHECK(code() == "gesture_open");
        untouched();
        live.engine.arm({playback::LaneTargetRef{"track:trk_a", "gain"}}, playback::PassMode::off, false, "tester");
        live.pump(4);  // the entry's close reaches the audio thread and the override is released
    }
    // Once nothing holds a parameter, the bounce is the document's.
    auto run = live.engine.beginBounce(0, 20'000, {"mix"});
    const Outputs out = run->render();
    live.engine.endBounce();
    CHECK(out[0].samples == reference(f.doc(), f.bundle(), 0, 20'000).samples);
}

TEST_CASE("A cancelled bounce stops at its next block and gives the graph back", "[bounce]") {
    Fixture f;
    Live live(f.session);
    live.pump(2);
    auto run = live.engine.beginBounce(0, std::nullopt, {"mix"});
    std::atomic<bool> cancel{true};
    try {
        (void)run->render(&cancel);
        FAIL("the render did not stop");
    } catch (const BounceError& error) {
        CHECK(error.code() == "cancelled");
    }
    live.engine.endBounce();
    CHECK(live.engine.driver().state() == realtime::DriverState::realtime);
}

// ---- a head whose graph cannot be built (spec, "Graph ownership", Bounce, item 5) ----

namespace {

// Commits a clip of new media on trk_a and removes the media's file: the head
// is a document compile() refuses with media_missing. Returns the file's path
// and bytes, to put it back.
struct MissingMedia {
    fs::path file;
    std::string bytes;

    explicit MissingMedia(Fixture& f) {
        f.importWav("med_x", 2, 30'000);
        f.exec(place("clp_x", "trk_a", "med_x", 2'000, 0, 20'000));
        file = session::mediaPath(f.bundle(), f.doc().media("med_x")->contentHash);
        bytes = io::readFile(file);
        fs::remove(file);
    }
    void putBack() const { io::writeFileAtomic(file, bytes); }
};

std::string beginCode(Live& live) {
    try {
        (void)live.engine.beginBounce(0, 20'000, {"mix"});
    } catch (const engine::EngineError& error) {
        return error.code();
    }
    return "none";
}

// The device runs (a stopped manual device throws on a pump), nothing is offline,
// the transport is stopped where the fade-out left it.
void checkGivenBack(Live& live, std::int64_t playhead) {
    CHECK_FALSE(live.engine.bouncing());
    CHECK(live.engine.driver().state() == realtime::DriverState::realtime);
    CHECK_FALSE(live.engine.transport().playing());
    live.pump(2);
    CHECK(live.engine.driver().playhead() == playhead + kBlock);
}

}  // namespace

TEST_CASE("A bounce while a commit with missing media waits to compile fails with media_missing and gives the "
          "device and the playhead back",
          "[bounce][media_missing]") {
    Fixture f;
    Live live(f.session);
    live.pump(12);
    REQUIRE(live.engine.transport().playing());
    const std::int64_t playhead = live.engine.driver().playhead();
    const MissingMedia missing(f);
    live.engine.update(f.doc());  // no tick: the commit waits for its compile

    CHECK(beginCode(live) == "media_missing");
    checkGivenBack(live, playhead);

    // The head still has no graph: a second bounce is not one of the older graph.
    CHECK(beginCode(live) == "media_missing");
    checkGivenBack(live, playhead);

    // With the file back the bounce is the head's.
    missing.putBack();
    const Outputs out = bounce(live, {"mix"}, 0, 20'000);
    CHECK(out[0].samples == reference(f.doc(), f.bundle(), 0, 20'000).samples);
    CHECK(live.engine.driver().state() == realtime::DriverState::realtime);
}

TEST_CASE("A bounce after the tick's compile failed does not render the older graph as the head's",
          "[bounce][media_missing]") {
    Fixture f;
    Live live(f.session);
    live.pump(12);
    const std::int64_t playhead = live.engine.driver().playhead();
    const Document older = f.doc();
    const MissingMedia missing(f);
    live.engine.update(f.doc());
    try {
        live.engine.tick();  // the host's tick: the compile fails, the older graph plays on
        FAIL("the compile went through");
    } catch (const engine::EngineError& error) {
        CHECK(error.code() == "media_missing");
    }
    live.pump(2);
    REQUIRE(live.engine.transport().playing());

    SECTION("the file is still missing: media_missing, and the device and the playhead are given back") {
        CHECK(beginCode(live) == "media_missing");
        checkGivenBack(live, playhead + 2 * kBlock);
    }
    SECTION("the file is back: the bounce compiles the head and renders it") {
        missing.putBack();
        const Outputs out = bounce(live, {"mix"}, 0, 20'000);
        CHECK(out[0].samples == reference(f.doc(), f.bundle(), 0, 20'000).samples);
        CHECK(out[0].samples != reference(older, f.bundle(), 0, 20'000).samples);
    }
    SECTION("a later fader edit compiles the head it belongs to, not only a parameter of the older graph") {
        missing.putBack();
        f.exec(R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-6000})");
        live.engine.update(f.doc());
        live.pump(4);
        const Outputs out = bounce(live, {"mix"}, 0, 20'000);
        CHECK(out[0].samples == reference(f.doc(), f.bundle(), 0, 20'000).samples);
    }
}
