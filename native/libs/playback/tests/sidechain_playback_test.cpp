#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdlib>

#include "support/live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/plugin_instances.hpp"

// m6c-sidechain (spec, "Channels and I/O" and "Latency model"): the realtime graph
// wires a slot's sidechain like the offline graph, from the source's post-fader
// tap into the slot's key port. siann_test_plugin's "sidechain" layout outputs
// main minus key, 64 frames late: tracks A and B carry the same clip, A's slot is
// keyed by B, B outputs to a muted bus, so the output nulls.

using namespace live_rig;

namespace {

class ScopedLayout {
public:
    explicit ScopedLayout(const char* layout) { set(layout); }
    ~ScopedLayout() { set(""); }
    ScopedLayout(const ScopedLayout&) = delete;
    ScopedLayout& operator=(const ScopedLayout&) = delete;

private:
    static void set(const char* value) {
#if defined(_WIN32)
        _putenv_s("SIANN_TEST_PLUGIN_LAYOUT", value);
#else
        setenv("SIANN_TEST_PLUGIN_LAYOUT", value, 1);
#endif
    }
};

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

std::string insertSlot(const std::string& slotId, const std::string& trackId) {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})";
}

// A and B with the same clip; B into a muted bus; a sidechain-layout slot on A.
struct KeyFixture : Fixture {
    KeyFixture() {
        exec(R"({"op":"clip.remove","clipId":"clp_b"})");
        exec(place("clp_b2", "trk_b", "med_st", 0, 0, 50'000));
        exec(R"({"op":"bus.add","busId":"bus_m","name":"Muted"})");
        exec(R"({"op":"bus.set_mute","busId":"bus_m","mute":true})");
        exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_m"}})");
        exec(insertSlot("slt_key", "trk_a"));
    }
};

PlaybackOptions pluginOptions(host::ClapPluginHost& host) {
    PlaybackOptions o = testOptions();
    o.pluginHosts = playback::PluginHosts{{"clap", &host}};
    o.pluginRegistry = &approvedTestPlugin();
    return o;
}

void pump(Live& live, host::ClapPluginHost& host, int blocks) {
    for (int b = 0; b < blocks; ++b) {
        live.inFlightBefore.push_back(live.engine.driver().transitionInFlight());
        live.device.pumpAll(1, live.out);
        host.runMainThreadCallbacks();
        live.engine.tick();
        live.engine.butler().runOnce();
        live.engine.tick();
    }
}

bool silent(const Live& live, int from, int to) {
    for (int c = 0; c < 2; ++c) {
        const std::vector<float> span = blocks(live.out[static_cast<std::size_t>(c)], from, to);
        if (!std::all_of(span.begin(), span.end(), [](float s) { return s == 0.0f; })) {
            return false;
        }
    }
    return true;
}

void edit(KeyFixture& f, Live& live, const std::string& json) {
    f.exec(json);
    live.engine.update(f.doc());
}

}  // namespace

TEST_CASE("A sidechain in the realtime graph lines up with the main input and nulls", "[playback][plugin][sidechain]") {
    const ScopedLayout layout("sidechain");
    KeyFixture f;
    f.exec(R"({"op":"plugin.set_sidechain","slotId":"slt_key","source":{"trackId":"trk_b"}})");
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    REQUIRE(live.engine.plugins().instance("slt_key") != nullptr);
    CHECK(live.engine.plugins().instance("slt_key")->sidechainChannels() == 2);
    pump(live, host, 40);
    CHECK(silent(live, 0, 40));
}

TEST_CASE("plugin.set_sidechain during playback recompiles and the output nulls after the swap",
          "[playback][plugin][sidechain][live]") {
    const ScopedLayout layout("sidechain");
    KeyFixture f;
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    host::PluginInstance* instance = live.engine.plugins().instance("slt_key");
    REQUIRE(instance != nullptr);
    pump(live, host, 8);
    CHECK_FALSE(silent(live, 2, 8));  // unkeyed: A is heard

    const std::size_t compiles = live.engine.compileCount();
    edit(f, live, R"({"op":"plugin.set_sidechain","slotId":"slt_key","source":{"trackId":"trk_b"}})");
    pump(live, host, 12);
    CHECK(live.engine.compileCount() == compiles + 1);  // structural, not a fader change
    CHECK(live.engine.plugins().instance("slt_key") == instance);
    const int swapped = live.lastDuckBlock();
    REQUIRE(swapped >= 0);
    // The plugin's 64-frame line still holds unkeyed input for one block after the rise.
    pump(live, host, 20);
    CHECK(silent(live, swapped + 3, live.blockCount()));
}

TEST_CASE("Muting the sidechain's source track silences the key", "[playback][plugin][sidechain][live]") {
    const ScopedLayout layout("sidechain");
    KeyFixture f;
    f.exec(R"({"op":"plugin.set_sidechain","slotId":"slt_key","source":{"trackId":"trk_b"}})");
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    pump(live, host, 10);
    CHECK(silent(live, 0, 10));
    edit(f, live, R"({"op":"track.set_mute","trackId":"trk_b","mute":true})");
    pump(live, host, 10);
    // The key is post-fader: muted, A minus nothing is heard.
    CHECK_FALSE(silent(live, 14, 20));
}
