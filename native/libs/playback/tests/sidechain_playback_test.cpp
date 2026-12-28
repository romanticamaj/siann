#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <cstdlib>
#include <functional>
#include <initializer_list>
#include <memory>
#include <string>
#include <vector>

#include "support/live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/plugin_instances.hpp"

// m6c-sidechain (spec, "Channels and I/O" and "Latency model"): the realtime graph
// wires a slot's sidechain like the offline graph, from the source's post-fader
// tap into the slot's key port. siann_test_plugin's "sidechain" layout outputs
// main minus key, 64 frames late: tracks A and B carry the same clip, A's slot is
// keyed by B, B outputs to a muted bus, so the output nulls. The PDC cases put an
// unkeyed instance of the same layout (64 frames late, nothing subtracted) on the
// main or the key's path, so the two arrive at different latencies and only the
// compiler's alignment of the key edge makes them null.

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

// `target` is the insert's owner as command fields: R"("trackId":"trk_a")",
// R"("busId":"bus_k")" or R"("master":true)".
std::string insertAt(const std::string& slotId, const std::string& target, int index) {
    return R"({"op":"plugin.insert",)" + target + R"(,"index":)" + std::to_string(index) + R"(,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})";
}

std::string insertSlot(const std::string& slotId, const std::string& trackId, int index = 0) {
    return insertAt(slotId, R"("trackId":")" + trackId + "\"", index);
}

// A and B with the same clip; B into a muted bus; no slot yet.
struct SourceFixture : Fixture {
    SourceFixture() {
        exec(R"({"op":"clip.remove","clipId":"clp_b"})");
        exec(place("clp_b2", "trk_b", "med_st", 0, 0, 50'000));
        exec(R"({"op":"bus.add","busId":"bus_m","name":"Muted"})");
        exec(R"({"op":"bus.set_mute","busId":"bus_m","mute":true})");
        exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_m"}})");
    }
    void key(const std::string& slotId, const std::string& source) {
        exec(R"({"op":"plugin.set_sidechain","slotId":")" + slotId + R"(","source":)" + source + "}");
    }
};

// The same with a sidechain-layout slot on A.
struct KeyFixture : SourceFixture {
    KeyFixture() { exec(insertSlot("slt_key", "trk_a")); }
};

// An instance whose sidechain bus exists only while its owner has enabled it, as
// a JUCE format's does (PluginControl::setSidechainEnabled): it passes its main
// input through and records what it was told and the key it was handed. With
// `refuses` the bus never comes: the capability stays and no channels are reported.
class BusOnDemandInstance final : public host::PluginInstance, private host::PluginControl {
public:
    explicit BusOnDemandInstance(bool refuses) : refuses_(refuses) {}

    host::PluginCapabilities capabilities() const override {
        host::PluginCapabilities out;
        out.sidechain = true;
        return out;
    }
    int latencyFrames() const override { return 0; }
    int tailFrames() const override { return 0; }
    void process(const host::AudioBufferView& input, const host::AudioBufferView& output,
                 host::EventList events) noexcept override {
        processWithKey(input, host::AudioBufferView{}, output, events);
    }
    void processWithKey(const host::AudioBufferView& input, const host::AudioBufferView& key,
                        const host::AudioBufferView& output, host::EventList) noexcept override {
        keyChannelsSeen.store(key.channelCount);
        for (int c = 0; c < output.channelCount; ++c) {
            for (int i = 0; i < output.frames; ++i) {
                output.channels[c][i] = c < input.channelCount ? input.channels[c][i] : 0.0f;
            }
        }
    }
    int sidechainChannels() const noexcept override { return enabled.load() && !refuses_ ? 2 : 0; }
    std::uint64_t midiOutputOverflows() const noexcept override { return 0; }
    std::uint64_t midiOutputSysex() const noexcept override { return 0; }
    host::PluginControl& control() override { return *this; }

    std::atomic<bool> enabled{false};
    std::atomic<int> enableCalls{0};
    std::atomic<int> keyChannelsSeen{-1};

private:
    std::vector<std::uint8_t> getState() override { return {}; }
    void setState(const std::vector<std::uint8_t>&) override {}
    std::vector<host::PluginParameterInfo> parameters() const override { return {}; }
    double getParameter(int) const override { return 0.0; }
    void setParameter(int, double) override {}
    void openEditor(host::EditorOwner) override {}
    void closeEditor() override {}
    bool editorOpen() const override { return false; }
    std::uintptr_t editorNativeHandle() const override { return 0; }
    void setEventSink(std::function<void(const host::PluginEvent&)>) override {}
    void pollStale() override {}
    void setSidechainEnabled(bool on) override {
        enabled.store(on);
        enableCalls.fetch_add(1);
    }

    bool refuses_;
};

// Hosts BusOnDemandInstance as the format "vst3"; the install is the registry's.
class BusOnDemandHost final : public host::PluginHost {
public:
    std::vector<host::PluginDescriptor> scan(const std::vector<std::string>&) override { return {}; }
    std::vector<host::PluginDescriptor> scanPath(const std::string&) override { return {}; }
    std::unique_ptr<host::PluginInstance> instantiate(const host::PluginDescriptor&, std::int64_t, int) override {
        auto instance = std::make_unique<BusOnDemandInstance>(refuses);
        last = instance.get();
        return instance;
    }
    bool refuses = false;
    BusOnDemandInstance* last = nullptr;
};

const host::PluginRegistry& approvedBusOnDemand() {
    static const host::PluginRegistry registry = [] {
        host::PluginRegistry r;
        r.addScanned("vst3", SIANN_TEST_PLUGIN_CLAP, "org.siann.bus-on-demand");
        r.setProbed("vst3", SIANN_TEST_PLUGIN_CLAP, "org.siann.bus-on-demand", "org.siann.bus-on-demand");
        r.approve("vst3", SIANN_TEST_PLUGIN_CLAP, true);
        return r;
    }();
    return registry;
}

std::string insertBusOnDemand(const std::string& slotId, const std::string& trackId) {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"vst3","uid":"org.siann.bus-on-demand","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})";
}

PlaybackOptions busOnDemandOptions(BusOnDemandHost& host) {
    PlaybackOptions o = testOptions();
    o.pluginHosts = playback::PluginHosts{{"vst3", &host}};
    o.pluginRegistry = &approvedBusOnDemand();
    return o;
}

void pumpPlain(Live& live, int blocks) {
    for (int b = 0; b < blocks; ++b) {
        live.inFlightBefore.push_back(live.engine.driver().transitionInFlight());
        live.device.pumpAll(1, live.out);
        live.engine.tick();
        live.engine.butler().runOnce();
        live.engine.tick();
    }
}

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

void edit(SourceFixture& f, Live& live, const std::string& json) {
    f.exec(json);
    live.engine.update(f.doc());
}

// Plays the document with the test plugin on `slots` and reports whether the
// output stays all-zero for 40 blocks, start-up included.
bool nulls(SourceFixture& f, std::initializer_list<const char*> slots) {
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    for (const char* slot : slots) {
        REQUIRE(live.engine.plugins().instance(slot) != nullptr);
    }
    pump(live, host, 40);
    return silent(live, 0, 40);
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

// Spec, "siann-host": an instance's sidechain bus follows its slot's key. The
// table tells the instance before each compile, so the node gets its key port
// only while the instance reports the bus's channels.
TEST_CASE("The table enables an instance's sidechain bus while its slot is keyed, and only then",
          "[playback][plugin][sidechain]") {
    SourceFixture f;
    f.exec(insertBusOnDemand("slt_key", "trk_a"));
    BusOnDemandHost host;
    Live live(f.session, busOnDemandOptions(host));
    BusOnDemandInstance* instance = host.last;
    REQUIRE(instance != nullptr);
    REQUIRE(live.engine.plugins().instance("slt_key") == instance);
    pumpPlain(live, 6);
    CHECK(instance->enableCalls.load() > 0);  // told, with the unkeyed slot
    CHECK_FALSE(instance->enabled.load());
    CHECK(instance->keyChannelsSeen.load() == 0);

    edit(f, live, R"({"op":"plugin.set_sidechain","slotId":"slt_key","source":{"trackId":"trk_b"}})");
    pumpPlain(live, 12);
    CHECK(instance->enabled.load());
    CHECK(instance->keyChannelsSeen.load() == 2);
    CHECK(live.engine.plugins().instance("slt_key") == instance);

    // A render's own instance of the keyed slot is told too.
    {
        BusOnDemandHost renderHost;
        playback::RenderInstanceSet set(f.doc(), playback::PluginHosts{{"vst3", &renderHost}}, &approvedBusOnDemand(),
                                        f.session.bundlePath(), 128);
        REQUIRE(renderHost.last != nullptr);
        CHECK(renderHost.last->enabled.load());
        const auto node = set.pluginNode(*f.doc().pluginSlot("slt_key"), 2);
        REQUIRE(node != nullptr);
        CHECK(node->inputPorts() == std::vector<int>{2, 2});
    }

    edit(f, live, R"({"op":"plugin.set_sidechain","slotId":"slt_key","source":null})");
    pumpPlain(live, 12);
    CHECK_FALSE(instance->enabled.load());
    CHECK(instance->keyChannelsSeen.load() == 0);
}

TEST_CASE("A keyed slot whose instance refuses its sidechain bus gets no key port", "[playback][plugin][sidechain]") {
    SourceFixture f;
    f.exec(insertBusOnDemand("slt_key", "trk_a"));
    f.key("slt_key", R"({"trackId":"trk_b"})");
    BusOnDemandHost host;
    host.refuses = true;
    Live live(f.session, busOnDemandOptions(host));
    BusOnDemandInstance* instance = host.last;
    REQUIRE(instance != nullptr);
    pumpPlain(live, 8);
    CHECK(instance->enabled.load());  // asked for
    CHECK(instance->capabilities().sidechain);
    CHECK(instance->sidechainChannels() == 0);  // and refused
    CHECK(instance->keyChannelsSeen.load() == 0);
    CHECK_FALSE(silent(live, 2, 8));  // A is heard, with nothing subtracted
    BusOnDemandHost renderHost;
    renderHost.refuses = true;
    playback::RenderInstanceSet set(f.doc(), playback::PluginHosts{{"vst3", &renderHost}}, &approvedBusOnDemand(),
                                    f.session.bundlePath(), 128);
    const auto node = set.pluginNode(*f.doc().pluginSlot("slt_key"), 2);
    REQUIRE(node != nullptr);
    CHECK(node->inputPorts() == std::vector<int>{2});
}

// Spec, "Latency model": when the key arrives later than the main signal, the main
// edge into the keyed insert waits for it, and on a monitored track that wait is
// part of the track's own path (monitorInputPathFrames); the key edge stays an
// ordinary, compensated edge, so the output still nulls.
TEST_CASE("A monitored track's keyed insert adds the main edge's wait to the monitoring path",
          "[playback][plugin][sidechain][monitor][pdc]") {
    const ScopedLayout layout("sidechain");
    SourceFixture f;
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_a","monitor":"auto"})");
    f.exec(insertSlot("slt_lat", "trk_b", 0));  // the key's track is 64 frames late
    f.exec(insertSlot("slt_key", "trk_a", 0));
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    REQUIRE(live.engine.plugins().instance("slt_lat") != nullptr);
    REQUIRE(live.engine.plugins().instance("slt_key") != nullptr);
    pump(live, host, 8);
    REQUIRE(live.engine.driver().liveGraph() != nullptr);
    CHECK(live.engine.driver().liveGraph()->totalLatency() == 64);
    const realtime::LatencyReport before = live.engine.driver().latency();

    edit(f, live, R"({"op":"plugin.set_sidechain","slotId":"slt_key","source":{"trackId":"trk_b"}})");
    pump(live, host, 12);
    const int swapped = live.lastDuckBlock();
    REQUIRE(swapped >= 0);
    REQUIRE(live.engine.driver().liveGraph() != nullptr);
    // The main edge waits 64 frames for the key, in front of the slot's own 64.
    CHECK(live.engine.driver().liveGraph()->totalLatency() == 128);
    const realtime::LatencyReport after = live.engine.driver().latency();
    CHECK(after.monitorInputPathFrames == before.monitorInputPathFrames + 64);
    CHECK(after.recordOffsetFrames == before.recordOffsetFrames + 64);
    pump(live, host, 20);
    CHECK(silent(live, swapped + 3, live.blockCount()));
}

// The PDC null tests through the graph driver (spec, "Latency model"): the latent
// insert's 64 frames make the main input and the key arrive apart.

TEST_CASE("A realtime sidechain nulls with a latent insert before the keyed slot", "[playback][plugin][sidechain][pdc]") {
    const ScopedLayout layout("sidechain");
    SourceFixture f;
    f.exec(insertSlot("slt_lat", "trk_a", 0));
    f.exec(insertSlot("slt_key", "trk_a", 1));
    CHECK_FALSE(nulls(f, {"slt_lat", "slt_key"}));  // unkeyed: A is heard, through both
    f.key("slt_key", R"({"trackId":"trk_b"})");
    CHECK(nulls(f, {"slt_lat", "slt_key"}));
}

TEST_CASE("A realtime sidechain nulls with the latent insert on the key's track", "[playback][plugin][sidechain][pdc]") {
    const ScopedLayout layout("sidechain");
    SourceFixture f;
    f.exec(insertSlot("slt_lat", "trk_b", 0));
    f.exec(insertSlot("slt_key", "trk_a", 0));
    f.key("slt_key", R"({"trackId":"trk_b"})");
    CHECK(nulls(f, {"slt_lat", "slt_key"}));
}

TEST_CASE("A realtime sidechain nulls with a bus as its source", "[playback][plugin][sidechain][pdc]") {
    const ScopedLayout layout("sidechain");
    SourceFixture f;
    f.exec(R"({"op":"bus.add","busId":"bus_s","name":"Source"})");
    f.exec(R"({"op":"bus.set_output","busId":"bus_s","output":{"busId":"bus_m"}})");
    f.exec(R"({"op":"track.set_output","trackId":"trk_b","output":{"busId":"bus_s"}})");
    f.exec(insertSlot("slt_lat", "trk_a", 0));
    f.exec(insertSlot("slt_key", "trk_a", 1));
    f.key("slt_key", R"({"busId":"bus_s"})");
    CHECK(nulls(f, {"slt_lat", "slt_key"}));
}

TEST_CASE("A realtime sidechain nulls on a keyed bus slot and on a keyed master slot", "[playback][plugin][sidechain][pdc]") {
    const ScopedLayout layout("sidechain");
    SECTION("on a bus") {
        SourceFixture f;
        f.exec(R"({"op":"bus.add","busId":"bus_k","name":"Keyed"})");
        f.exec(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_k"}})");
        f.exec(insertSlot("slt_lat", "trk_a", 0));
        f.exec(insertAt("slt_key", R"("busId":"bus_k")", 0));
        f.key("slt_key", R"({"trackId":"trk_b"})");
        CHECK(nulls(f, {"slt_lat", "slt_key"}));
    }
    SECTION("on the master") {
        SourceFixture f;
        f.exec(insertSlot("slt_lat", "trk_a", 0));
        f.exec(insertAt("slt_key", R"("master":true)", 0));
        f.key("slt_key", R"({"trackId":"trk_b"})");
        CHECK(nulls(f, {"slt_lat", "slt_key"}));
    }
}
