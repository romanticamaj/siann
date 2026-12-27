#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <atomic>
#include <chrono>
#include <thread>

#include "support/live_rig.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/host/fake_audio_device.hpp"
#include "siann/host/plugin_error.hpp"
#include "siann/host/plugin_registry.hpp"
#include "siann/playback/plugin_instances.hpp"

// The instance table of the live graph and the render's own instance set
// (m4-plugin-node), with siann_test_plugin as a CLAP.

using namespace live_rig;
using Catch::Approx;
using playback::PluginHosts;
using playback::PluginInstanceTable;
using playback::RenderInstanceSet;

namespace {

std::string insertSlot(const std::string& slotId, const std::string& trackId, const std::string& path,
                       const std::string& stateBlob = "null", const std::string& uid = "org.siann.test-plugin") {
    return R"({"op":"plugin.insert","trackId":")" + trackId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":")" + uid + R"(","path":)" + jcs::canonicalize(json::Value(path)) +
           R"(},"stateBlob":)" + stateBlob + "}";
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

// Saves a state blob of the test plugin with `gain` into <bundle>/blobs, as
// plugin.instantiate does; returns its "sha256:<hex>".
std::string writeBlob(host::ClapPluginHost& host, const fs::path& bundle, double gain) {
    host::PluginDescriptor descriptor;
    descriptor.format = "clap";
    descriptor.uid = "org.siann.test-plugin";
    descriptor.path = SIANN_TEST_PLUGIN_CLAP;
    auto instance = host.instantiate(descriptor, 48'000, kBlock);
    instance->control().setParameter(parameterIndex(*instance, "gain"), gain);
    host.runMainThreadCallbacks();
    const std::vector<std::uint8_t> state = instance->control().getState();
    const std::string text(state.begin(), state.end());
    const std::string hash = hash::formatHash(hash::sha256(text));
    fs::create_directories(bundle / "blobs");
    io::writeFileAtomic(playback::blobPath(bundle, hash), text);
    return hash;
}

// The registry the tests load through (m5-plugin-registry): siann_test_plugin and
// siann_hostile_plugin at their build paths, probed and approved.
const host::PluginRegistry& approvedTestPlugins() {
    static const host::PluginRegistry registry = [] {
        host::PluginRegistry r;
        const std::pair<const char*, const char*> plugins[] = {
            {SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin"},
            {SIANN_HOSTILE_PLUGIN_CLAP, "org.siann.hostile-plugin"},
        };
        for (const auto& [path, uid] : plugins) {
            r.addScanned("clap", path, uid);
            r.setProbed("clap", path, uid, uid);
            r.approve("clap", path, true);
        }
        return r;
    }();
    return registry;
}

PlaybackOptions pluginOptions(host::ClapPluginHost& host,
                              const host::PluginRegistry* registry = &approvedTestPlugins()) {
    PlaybackOptions o = testOptions();
    o.pluginHosts = PluginHosts{{"clap", &host}};
    o.pluginRegistry = registry;
    return o;
}

// Sets an environment variable for the length of a scope; empty is unset for the
// test plugin.
class ScopedEnvironment {
public:
    ScopedEnvironment(const char* name, const std::string& value) : name_(name) { set(value.c_str()); }
    ~ScopedEnvironment() { set(""); }
    ScopedEnvironment(const ScopedEnvironment&) = delete;
    ScopedEnvironment& operator=(const ScopedEnvironment&) = delete;

private:
    void set(const char* value) {
#if defined(_WIN32)
        _putenv_s(name_, value);
#else
        setenv(name_, value, 1);
#endif
    }

    const char* name_;
};

// A copy of siann_test_plugin no scan lists, in <directory>/siann-unscanned-copy.
fs::path unscannedCopy(const fs::path& directory) {
    const fs::path original(SIANN_TEST_PLUGIN_CLAP);
    const fs::path home = directory / "siann-unscanned-copy";
    fs::create_directories(home);
    const fs::path copy = home / original.filename();
    fs::copy(original, copy, fs::copy_options::recursive);
    return copy;
}

// What siann_test_plugin's entry point wrote to SIANN_TEST_PLUGIN_MARKER: one line
// per library it ran in.
std::string markerText(const fs::path& marker) {
    std::error_code ec;
    return fs::exists(marker, ec) ? io::readFile(marker) : std::string();
}

// Pumps like Live::pump, and services the CLAP host on the main thread as the
// engine host's tick does.
void pump(Live& live, host::ClapPluginHost& host, int blocks) {
    for (int b = 0; b < blocks; ++b) {
        live.device.pumpAll(1, live.out);
        host.runMainThreadCallbacks();
        live.engine.tick();
        live.engine.butler().runOnce();
        live.engine.tick();
    }
}

void edit(Fixture& f, Live& live, const std::string& json) {
    f.exec(json);
    live.engine.update(f.doc());
}

template <class Predicate>
bool eventually(Predicate predicate, std::chrono::seconds timeout = std::chrono::seconds(10)) {
    const auto end = std::chrono::steady_clock::now() + timeout;
    while (!predicate()) {
        if (std::chrono::steady_clock::now() > end) {
            return false;
        }
        std::this_thread::yield();
    }
    return true;
}

}  // namespace

TEST_CASE("plugin table: an instance survives unrelated edits through its pins", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    PluginInstanceTable& table = live.engine.plugins();
    host::PluginInstance* first = table.instance("slt_1");
    REQUIRE(first != nullptr);
    CHECK(table.pins("slt_1") == 1);
    const auto status = table.status("slt_1");
    REQUIRE(status.has_value());
    CHECK(status->running);
    CHECK_FALSE(status->error.has_value());
    CHECK(status->latencyFrames == 64);
    REQUIRE(status->capabilities.has_value());
    CHECK(status->capabilities->variableLatency);
    pump(live, host, 4);
    CHECK(table.status("slt_1")->callbacks == 4);

    const std::size_t compiles = live.engine.compileCount();
    edit(f, live, addTrack("trk_c"));
    pump(live, host, 6);
    CHECK(live.engine.compileCount() == compiles + 1);
    CHECK(table.instance("slt_1") == first);
    edit(f, live, R"({"op":"track.set_gain","trackId":"trk_b","gainMilliDb":-3000})");
    pump(live, host, 4);
    CHECK(table.instance("slt_1") == first);
    CHECK(table.pins("slt_1") == 1);  // the retired graphs let go of it
    CHECK(table.size() == 1);
}

TEST_CASE("plugin table: a plugin that fails while running reports plugin_failed", "[playback][plugin][hostile]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_h", "trk_a", SIANN_HOSTILE_PLUGIN_CLAP, "null", "org.siann.hostile-plugin"));
    Live live(f.session, pluginOptions(host));
    PluginInstanceTable& table = live.engine.plugins();
    host::PluginInstance* instance = table.instance("slt_h");
    REQUIRE(instance != nullptr);
    pump(live, host, 2);
    CHECK_FALSE(table.status("slt_h")->error.has_value());
    // Its next main-thread callback throws, which fails the instance.
    instance->control().setParameter(parameterIndex(*instance, "throwMainThread"), 1.0);
    for (int i = 0; i < 50 && !table.status("slt_h")->error; ++i) {
        pump(live, host, 1);
    }
    const auto status = table.status("slt_h");
    REQUIRE(status->error.has_value());
    CHECK(status->error->code == "plugin_failed");
    CHECK(status->running);  // passes its input through until the command layer replaces it
    CHECK(table.instance("slt_h") == instance);
}

TEST_CASE("plugin table: a plugin that cannot load passes audio through and reports missing", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    // An approved install that has gone since it was registered.
    const fs::path gone = f.dir.path() / "missing.clap";
    host::PluginRegistry registry;
    registry.addScanned("clap", gone.string(), "missing");
    registry.setProbed("clap", gone.string(), "org.siann.gone", "Gone");
    registry.approve("clap", gone.string(), true);
    const std::string blob = "\"sha256:" + std::string(64, 'e') + "\"";
    f.exec(insertSlot("slt_gone", "trk_a", gone.string(), blob, "org.siann.gone"));
    Live live(f.session, pluginOptions(host, &registry));
    pump(live, host, 8);
    const auto status = live.engine.plugins().status("slt_gone");
    REQUIRE(status.has_value());
    CHECK_FALSE(status->running);
    REQUIRE(status->error.has_value());
    CHECK(status->error->code == "plugin_not_found");
    CHECK_FALSE(status->capabilities.has_value());
    CHECK(live.engine.plugins().instance("slt_gone") == nullptr);
    // The slot keeps its state blob in the document and the track sounds dry.
    CHECK(f.doc().pluginSlot("slt_gone")->stateBlob.has_value());
    CHECK(matches(live, offline(f.doc(), f.bundle(), framesOf(live)), 1, live.blockCount()));  // after the rise
}

TEST_CASE("plugin table: a format without a host is missing with no_plugin_host", "[playback][plugin]") {
    Fixture f;
    f.exec(R"({"op":"plugin.insert","trackId":"trk_a","index":0,"slotId":"slt_v","descriptor":{"format":"vst3","uid":"x"},"stateBlob":null})");
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    const auto status = live.engine.plugins().status("slt_v");
    REQUIRE(status.has_value());
    CHECK_FALSE(status->running);
    CHECK(status->error->code == "no_plugin_host");
}

TEST_CASE("plugin table: a state blob loads, and a missing one loads the default state", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    const std::string hash = writeBlob(host, f.bundle(), 0.25);
    f.exec(insertSlot("slt_s", "trk_a", SIANN_TEST_PLUGIN_CLAP, "\"" + hash + "\""));
    f.exec(insertSlot("slt_d", "trk_b", SIANN_TEST_PLUGIN_CLAP, "\"sha256:" + std::string(64, 'f') + "\""));
    Live live(f.session, pluginOptions(host));
    PluginInstanceTable& table = live.engine.plugins();
    host::PluginInstance* loaded = table.instance("slt_s");
    REQUIRE(loaded != nullptr);
    CHECK(loaded->control().getParameter(parameterIndex(*loaded, "gain")) == Approx(0.25));
    CHECK(table.status("slt_s")->running);
    CHECK_FALSE(table.status("slt_s")->error.has_value());

    host::PluginInstance* fresh = table.instance("slt_d");
    REQUIRE(fresh != nullptr);
    CHECK(fresh->control().getParameter(parameterIndex(*fresh, "gain")) == Approx(1.0));
    const auto status = table.status("slt_d");
    CHECK(status->running);
    REQUIRE(status->error.has_value());
    CHECK(status->error->code == "state_missing");
}

TEST_CASE("plugin table: set_bypass recompiles and keeps the instance", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 4);
    host::PluginInstance* instance = live.engine.plugins().instance("slt_1");
    const std::size_t compiles = live.engine.compileCount();
    edit(f, live, R"({"op":"plugin.set_bypass","slotId":"slt_1","bypass":true})");
    pump(live, host, 6);
    CHECK(live.engine.compileCount() == compiles + 1);
    CHECK(live.engine.plugins().instance("slt_1") == instance);
    const std::uint64_t callbacks = live.engine.plugins().status("slt_1")->callbacks;
    pump(live, host, 4);
    CHECK(live.engine.plugins().status("slt_1")->callbacks == callbacks);  // bypassed: not called
}

TEST_CASE("plugin table: a removed slot's instance goes once its graph retired", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 4);
    f.exec(R"({"op":"plugin.remove","slotId":"slt_1"})");
    live.engine.update(f.doc());
    live.engine.tick();  // compiles and sends the new graph; the old one still plays
    CHECK(live.engine.plugins().instance("slt_1") != nullptr);
    pump(live, host, 6);
    CHECK(live.engine.plugins().instance("slt_1") == nullptr);
    CHECK(live.engine.plugins().size() == 0);
}

TEST_CASE("plugin table: a reused slot id with another state loads it while the old graph pins the id",
          "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    const std::string quiet = writeBlob(host, f.bundle(), 0.25);
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    PluginInstanceTable& table = live.engine.plugins();
    pump(live, host, 4);
    host::PluginInstance* old = table.instance("slt_1");
    REQUIRE(old != nullptr);
    CHECK(old->control().getParameter(parameterIndex(*old, "gain")) == Approx(1.0));

    // The same id comes back with another state in one update: the playing
    // graph still pins slt_1 when the next one is compiled.
    f.exec(R"({"op":"plugin.remove","slotId":"slt_1"})");
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP, "\"" + quiet + "\""));
    live.engine.update(f.doc());
    live.engine.tick();
    host::PluginInstance* reloaded = table.instance("slt_1");
    REQUIRE(reloaded != nullptr);
    CHECK(reloaded != old);
    CHECK(reloaded->control().getParameter(parameterIndex(*reloaded, "gain")) == Approx(0.25));
    CHECK(table.status("slt_1")->callbacks == 0);  // a new entry, its own counters
    pump(live, host, 8);
    CHECK(table.instance("slt_1") == reloaded);
    CHECK(table.status("slt_1")->callbacks > 0);
    CHECK(table.pins("slt_1") == 1);
    CHECK(table.size() == 1);
    // What plays is the new state: the document rendered with its own instances
    // (gain 0.25), the plugin's 64 frames late as in playback.
    RenderInstanceSet set(f.doc(), PluginHosts{{"clap", &host}}, &approvedTestPlugins(), f.bundle(), kBlock);
    auto graph = engine::compileDocument(f.doc(), engine::loadMedia(f.doc(), f.bundle()), kBlock, &set);
    const media::AudioBuffer reference = engine::renderGraph(*graph, 0, framesOf(live), 48'000);
    const int latency = reloaded->latencyFrames();
    bool same = true;
    for (int c = 0; c < 2; ++c) {
        for (int i = (live.blockCount() - 4) * kBlock; i < live.blockCount() * kBlock; ++i) {
            const float expected = reference.samples[static_cast<std::size_t>((i - latency) * 2 + c)];
            same = same && live.out[static_cast<std::size_t>(c)][static_cast<std::size_t>(i)] == expected;
        }
    }
    CHECK(same);
}

TEST_CASE("plugin table: an instance adopted under a pinned slot id replaces the old one", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    PluginInstanceTable& table = live.engine.plugins();
    pump(live, host, 4);
    host::PluginInstance* old = table.instance("slt_1");
    REQUIRE(old != nullptr);
    f.exec(R"({"op":"plugin.remove","slotId":"slt_1"})");
    live.engine.update(f.doc());
    live.engine.tick();  // the graph without slt_1 is out; the old one still pins it

    // plugin.instantiate loaded another plugin for the same id.
    host::PluginDescriptor descriptor;
    descriptor.format = "clap";
    descriptor.uid = "org.siann.test-plugin";
    descriptor.path = SIANN_TEST_PLUGIN_CLAP;
    auto fresh = host.instantiate(descriptor, 48'000, kBlock);
    fresh->control().setParameter(parameterIndex(*fresh, "gain"), 0.5);
    host.runMainThreadCallbacks();
    host::PluginInstance* adopted = fresh.get();
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    table.adopt(*f.doc().pluginSlot("slt_1"), std::move(fresh));
    REQUIRE(table.instance("slt_1") == adopted);
    live.engine.update(f.doc());
    pump(live, host, 8);
    REQUIRE(table.instance("slt_1") == adopted);
    CHECK(adopted->control().getParameter(parameterIndex(*adopted, "gain")) == Approx(0.5));
    CHECK(table.status("slt_1")->callbacks > 0);
    CHECK(table.size() == 1);
}

TEST_CASE("plugin table: a restart to a new latency recompiles and PDC still lines up", "[playback][plugin][pdc]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 4);
    host::PluginInstance* instance = live.engine.plugins().instance("slt_1");
    instance->control().setParameter(parameterIndex(*instance, "latency"), 1.0);
    REQUIRE(eventually([&] {
        pump(live, host, 1);
        return instance->latencyFrames() == 512 && live.engine.driver().liveGraph() != nullptr &&
               live.engine.driver().liveGraph()->totalLatency() == 512;
    }));
    CHECK(live.engine.plugins().instance("slt_1") == instance);
    CHECK(live.engine.plugins().status("slt_1")->latencyFrames == 512);
    CHECK(live.engine.plugins().restartsSeen() >= 1);
    // Settled: the output is the plugin-free render, 512 frames late, on both tracks.
    pump(live, host, 40);
    const int from = live.blockCount() - 16;
    const auto reference = offline(f.doc(), f.bundle(), framesOf(live));
    bool aligned = true;
    for (int c = 0; c < 2; ++c) {
        for (int i = from * kBlock; i < live.blockCount() * kBlock; ++i) {
            const float expected = reference[static_cast<std::size_t>(c)][static_cast<std::size_t>(i - 512)];
            aligned = aligned && live.out[static_cast<std::size_t>(c)][static_cast<std::size_t>(i)] == expected;
        }
    }
    CHECK(aligned);
}

TEST_CASE("plugin table: a full event queue resyncs the entry on the next tick", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    PlaybackOptions options = pluginOptions(host);
    options.pluginEventCapacity = 2;  // the smallest queue
    Live live(f.session, options);
    pump(live, host, 2);
    host::PluginInstance* instance = live.engine.plugins().instance("slt_1");
    // Each restart to a new latency reports restartRequested and latencyChanged.
    // Two restarts before the engine's next tick overflow the queue.
    const int latency = parameterIndex(*instance, "latency");
    for (const double value : {1.0, 0.0}) {
        instance->control().setParameter(latency, value);
        const int wanted = value > 0.5 ? 512 : 64;
        REQUIRE(eventually([&] {
            live.device.pumpAll(1, live.out);
            host.runMainThreadCallbacks();
            return instance->latencyFrames() == wanted;
        }));
    }
    CHECK(live.engine.plugins().resyncs() == 0);
    live.engine.tick();
    CHECK(live.engine.plugins().resyncs() == 1);
    CHECK(live.engine.plugins().status("slt_1")->latencyFrames == 64);
    live.engine.tick();
    CHECK(live.engine.plugins().resyncs() == 1);  // the flag is cleared
}

TEST_CASE("plugin table: holdProcessBlock is an xrun of the driver and of that instance only", "[playback][plugin][timing]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_slow", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    f.exec(insertSlot("slt_fast", "trk_b", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 2);
    host::PluginInstance* slow = live.engine.plugins().instance("slt_slow");
    slow->control().setParameter(parameterIndex(*slow, "holdProcessBlock"), 1.0);
    pump(live, host, 1);  // delivers the value
    const std::uint64_t misses = live.engine.driver().callbackTiming().misses();
    pump(live, host, 4);  // each block holds 20 ms against a 5.3 ms period
    CHECK(live.engine.driver().callbackTiming().misses() >= misses + 4);
    CHECK(live.engine.plugins().status("slt_slow")->xruns >= 4);
    CHECK(live.engine.plugins().status("slt_slow")->maxCallbackNanos >= 20'000'000);
    CHECK(live.engine.plugins().status("slt_fast")->xruns == 0);
    CHECK(live.engine.plugins().status("slt_fast")->callbacks == live.engine.plugins().status("slt_slow")->callbacks);
}

TEST_CASE("plugin table: blocks are coming while the device runs", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    host::FakeAudioDevice device(host::FakeAudioDevice::Options{true});
    PlaybackOptions options = pluginOptions(host);
    options.butlerThread = true;
    PlaybackEngine engine(f.session, options);
    engine.load();
    CHECK(engine.plugins().blocksComingTold("slt_1") == std::optional<bool>{});
    engine.start(device, deviceConfig());
    CHECK(engine.plugins().blocksComingTold("slt_1") == std::optional<bool>{true});
    host::PluginInstance* instance = engine.plugins().instance("slt_1");
    instance->control().setParameter(parameterIndex(*instance, "watchSave"), 1.0);
    REQUIRE(eventually([&] {
        host.runMainThreadCallbacks();
        engine.tick();
        return device.callbacks() > 8;
    }));

    // A slot added while the device runs is told at once.
    f.exec(insertSlot("slt_2", "trk_b", SIANN_TEST_PLUGIN_CLAP));
    engine.update(f.doc());
    REQUIRE(eventually([&] {
        host.runMainThreadCallbacks();
        engine.tick();
        return engine.plugins().instance("slt_2") != nullptr && engine.plugins().pins("slt_2") > 0;
    }));
    CHECK(engine.plugins().blocksComingTold("slt_2") == std::optional<bool>{true});

    // getState during playback waits for a block and pauses nothing.
    const std::int64_t before = device.callbacks();
    const auto state = instance->control().getState();
    CHECK_FALSE(state.empty());
    CHECK(instance->control().getParameter(parameterIndex(*instance, "savedWhileProcessing")) > 0.5);
    REQUIRE(eventually([&] { return device.callbacks() > before + 4; }));
    CHECK(engine.driver().state() == realtime::DriverState::realtime);

    engine.stop();
    CHECK(engine.plugins().blocksComingTold("slt_1") == std::optional<bool>{false});
    CHECK(engine.plugins().blocksComingTold("slt_2") == std::optional<bool>{false});
}

TEST_CASE("plugin table: restarts asked for from the audio thread leave it running", "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    host::FakeAudioDevice device(host::FakeAudioDevice::Options{true});
    PlaybackOptions options = pluginOptions(host);
    options.butlerThread = true;
    PlaybackEngine engine(f.session, options);
    engine.load();
    engine.start(device, deviceConfig());
    host::PluginInstance* instance = engine.plugins().instance("slt_1");
    REQUIRE(eventually([&] { return device.callbacks() > 4; }));
    // The plugin asks inside process() (the audio thread); the restart runs in
    // runMainThreadCallbacks and reports latencyChanged from there.
    instance->control().setParameter(parameterIndex(*instance, "requestRestart"), 1.0);
    instance->control().setParameter(parameterIndex(*instance, "latency"), 1.0);
    REQUIRE(eventually([&] {
        host.runMainThreadCallbacks();
        engine.tick();
        return instance->latencyFrames() == 512 &&
               instance->control().getParameter(parameterIndex(*instance, "restarted")) > 0.5;
    }));
    const std::int64_t before = device.callbacks();
    REQUIRE(eventually([&] {
        host.runMainThreadCallbacks();
        engine.tick();
        return device.callbacks() > before + 8;
    }));
    CHECK(engine.driver().state() == realtime::DriverState::realtime);
    CHECK(engine.plugins().restartsSeen() >= 1);
    engine.stop();
}

TEST_CASE("plugin table: a render drives its own instances beside the live graph", "[playback][plugin][render]") {
    Fixture f;
    host::ClapPluginHost host;
    const std::string hash = writeBlob(host, f.bundle(), 0.5);
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP, "\"" + hash + "\""));
    host::FakeAudioDevice device(host::FakeAudioDevice::Options{true});
    PlaybackOptions options = pluginOptions(host);
    options.butlerThread = true;
    PlaybackEngine engine(f.session, options);
    engine.load();
    engine.start(device, deviceConfig());
    REQUIRE(eventually([&] { return device.callbacks() > 4; }));

    // Instantiated on this thread from the slots' blobs, driven on another.
    auto set = std::make_unique<RenderInstanceSet>(f.doc(), options.pluginHosts, options.pluginRegistry, f.bundle(), kBlock);
    host::PluginInstance* rendering = set->instance("slt_1");
    REQUIRE(rendering != nullptr);
    CHECK(rendering != engine.plugins().instance("slt_1"));
    CHECK(rendering->control().getParameter(parameterIndex(*rendering, "gain")) == Approx(0.5));
    media::AudioBuffer rendered;
    std::atomic<bool> done{false};
    const Document snapshot = f.doc();
    const auto library = engine::loadMedia(snapshot, f.bundle());
    std::thread render([&] {
        auto graph = engine::compileDocument(snapshot, library, kBlock, set.get());
        rendered = engine::renderGraph(*graph, 0, 48'000, 48'000);
        done.store(true);
    });
    while (!done.load()) {
        host.runMainThreadCallbacks();
        engine.tick();
        std::this_thread::yield();
    }
    render.join();
    CHECK(rendered.info.frames == 48'000);
    host::PluginInstance* live = engine.plugins().instance("slt_1");
    const int concurrent = parameterIndex(*live, "concurrentProcess");
    CHECK(live->control().getParameter(concurrent) * 4.0 == Approx(1.0));
    CHECK(rendering->control().getParameter(concurrent) * 4.0 == Approx(1.0));
    set.reset();  // back on the control thread
    engine.stop();
}

// m4-crash-recovery: plugin.set_parameter's path into a CLAP slot (spec, Protocol v0
// item 20): the dispatcher addresses the slot's PluginNode by pluginSlotKey(slotId).
TEST_CASE("plugin table: compileForPlayback makes every loaded slot addressable", "[playback][plugin][param]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    f.exec(insertSlot("slt_gone", "trk_b", (f.dir.path() / "missing.clap").string(), "null", "org.siann.gone"));
    CHECK(playback::pluginSlotKey("slt_1") != playback::trackSlotKey("slt_1"));
    PlaybackOptions options = pluginOptions(host);
    PluginInstanceTable table(options.pluginHosts, options.pluginRegistry, f.bundle(), 48'000, kBlock);
    playback::CompiledPlayback compiled = playback::compileForPlayback(f.doc(), f.bundle(), options, &table);
    const auto found = compiled.slots.find(playback::pluginSlotKey("slt_1"));
    REQUIRE(found != compiled.slots.end());
    const auto* node = dynamic_cast<const graph::PluginNode*>(compiled.graph->nodeAt(found->second));
    REQUIRE(node != nullptr);
    CHECK(&node->instance() == table.instance("slt_1"));
    // Room for a pending value of every parameter, so none set while stopped is lost.
    const std::size_t parameterCount = table.instance("slt_1")->control().parameters().size();
    CHECK(parameterCount > 0);
    CHECK(node->pendingParameterCapacity() == parameterCount);
    CHECK(table.pendingParameterCapacity("slt_1") == parameterCount);
    CHECK(table.pendingParameterCapacity("slt_none") == 0);
    // A missing plugin has no node, so no key.
    CHECK(compiled.slots.count(playback::pluginSlotKey("slt_gone")) == 0);
    compiled.graph.reset();
}

TEST_CASE("plugin table: a parameter set through the dispatcher reaches a CLAP slot in the next block",
          "[playback][plugin][param]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 2);
    REQUIRE(live.engine.slots().count(playback::pluginSlotKey("slt_1")) == 1);
    host::PluginInstance* instance = live.engine.plugins().instance("slt_1");
    REQUIRE(instance != nullptr);
    const int gain = parameterIndex(*instance, "gain");
    const double before = instance->control().getParameter(gain);
    REQUIRE(before != Approx(0.25));

    live.engine.dispatcher().setParameter(
        realtime::ParamKey{playback::pluginSlotKey("slt_1"), static_cast<std::uint32_t>(gain)}, 0.25, 0);
    live.engine.dispatcher().tick();  // on paramInbox: nothing reached the plugin yet
    host.runMainThreadCallbacks();
    CHECK(instance->control().getParameter(gain) == Approx(before));
    live.device.pumpAll(1, live.out);  // the block that carries the event
    CHECK(instance->control().getParameter(gain) == Approx(0.25));
    pump(live, host, 2);
    CHECK(instance->control().getParameter(gain) == Approx(0.25));
}

// ---- m5-plugin-registry (Protocol v0 item 21) ---------------------------------

namespace {

std::string blobPathError(const std::string& stateBlob) {
    try {
        (void)playback::blobPath("bundle", stateBlob);
    } catch (const host::PluginError& error) {
        return error.code();
    }
    return "no error";
}

model::PluginSlot testSlot(const std::string& path, const std::string& uid = "org.siann.test-plugin") {
    model::PluginSlot slot;
    slot.id = "slt_1";
    slot.trackId = "trk_a";
    slot.format = "clap";
    slot.uid = uid;
    slot.path = path;
    return slot;
}

}  // namespace

TEST_CASE("plugin table: blobPath names a file only for sha256 and 64 lowercase hex digits", "[playback][plugin]") {
    const std::string hex(64, 'a');
    CHECK(playback::blobPath("bundle", "sha256:" + hex) == fs::path("bundle") / "blobs" / hex);
    CHECK(blobPathError("sha256:../../x") == "bad_state");
    CHECK(blobPathError("sha256:" + std::string(63, 'a')) == "bad_state");
    CHECK(blobPathError("sha256:" + std::string(64, 'A')) == "bad_state");
    CHECK(blobPathError(hex) == "bad_state");
}

TEST_CASE("plugin table: a state blob that is not a hash reads nothing outside the bundle's blobs",
          "[playback][plugin]") {
    Fixture f;
    host::ClapPluginHost host;
    // A real state with gain 0.25, planted where sha256:../../x would lead.
    const std::string hash = writeBlob(host, f.bundle(), 0.25);
    const fs::path planted = f.bundle() / "blobs" / ".." / ".." / "x";
    fs::copy_file(playback::blobPath(f.bundle(), hash), planted, fs::copy_options::overwrite_existing);
    model::PluginSlot slot = testSlot(SIANN_TEST_PLUGIN_CLAP);
    slot.stateBlob = "sha256:../../x";
    const playback::LoadedPlugin loaded = playback::loadPlugin(slot, PluginHosts{{"clap", &host}}, &approvedTestPlugins(),
                                                               f.bundle(), 48'000, kBlock);
    REQUIRE(loaded.instance != nullptr);
    REQUIRE(loaded.error.has_value());
    CHECK(loaded.error->code == "bad_state");
    CHECK(loaded.instance->control().getParameter(parameterIndex(*loaded.instance, "gain")) == Approx(1.0));
}

TEST_CASE("plugin table: a slot loads its uid's registered install, never the path it names",
          "[playback][plugin][registry]") {
    Fixture f;
    host::ClapPluginHost host;
    const fs::path marker = f.dir.path() / "marker.txt";
    const ScopedEnvironment watch("SIANN_TEST_PLUGIN_MARKER", marker.string());
    const fs::path copy = unscannedCopy(f.dir.path());
    f.exec(insertSlot("slt_1", "trk_a", copy.string()));
    Live live(f.session, pluginOptions(host));
    PluginInstanceTable& table = live.engine.plugins();
    REQUIRE(table.instance("slt_1") != nullptr);
    CHECK_FALSE(table.status("slt_1")->error.has_value());
    pump(live, host, 2);
    CHECK(markerText(marker).find("siann-unscanned-copy") == std::string::npos);
    // The marker does see the copy once something opens it.
    (void)host.scanPath(copy.string());
    CHECK(markerText(marker).find("siann-unscanned-copy") != std::string::npos);
}

TEST_CASE("plugin table: an unknown uid never opens the library its path names", "[playback][plugin][registry]") {
    Fixture f;
    host::ClapPluginHost host;
    const fs::path marker = f.dir.path() / "marker.txt";
    const ScopedEnvironment watch("SIANN_TEST_PLUGIN_MARKER", marker.string());
    const fs::path copy = unscannedCopy(f.dir.path());
    const std::string blob = "\"sha256:" + std::string(64, 'e') + "\"";
    f.exec(insertSlot("slt_1", "trk_a", copy.string(), blob, "org.example.unknown"));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 4);
    const auto status = live.engine.plugins().status("slt_1");
    REQUIRE(status.has_value());
    CHECK_FALSE(status->running);
    REQUIRE(status->error.has_value());
    CHECK(status->error->code == "plugin_not_registered");
    CHECK(status->error->message.find("unregistered_path") != std::string::npos);
    CHECK(f.doc().pluginSlot("slt_1")->stateBlob.has_value());
    CHECK(markerText(marker).find("siann-unscanned-copy") == std::string::npos);
    CHECK(matches(live, offline(f.doc(), f.bundle(), framesOf(live)), 1, live.blockCount()));  // dry
}

TEST_CASE("plugin table: a registered install that is not approved does not load", "[playback][plugin][registry]") {
    Fixture f;
    host::ClapPluginHost host;
    host::PluginRegistry registry;
    registry.addScanned("clap", SIANN_TEST_PLUGIN_CLAP, "siann_test_plugin");
    registry.setProbed("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin", "SIANN Test Plugin");
    f.exec(insertSlot("slt_1", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    Live live(f.session, pluginOptions(host, &registry));
    const auto status = live.engine.plugins().status("slt_1");
    REQUIRE(status.has_value());
    CHECK_FALSE(status->running);
    REQUIRE(status->error.has_value());
    CHECK(status->error->code == "plugin_not_approved");

    // A render loads through the same registry: the slot renders dry.
    RenderInstanceSet set(f.doc(), PluginHosts{{"clap", &host}}, &registry, f.bundle(), kBlock);
    CHECK(set.instance("slt_1") == nullptr);
    REQUIRE(set.failures().count("slt_1") == 1);
    CHECK(set.failures().at("slt_1").code == "plugin_not_approved");

    // Without any registry nothing loads.
    RenderInstanceSet none(f.doc(), PluginHosts{{"clap", &host}}, nullptr, f.bundle(), kBlock);
    CHECK(none.instance("slt_1") == nullptr);
    CHECK(none.failures().at("slt_1").code == "plugin_not_registered");
}

TEST_CASE("plugin table: a refused hint is never opened and its reason is in the message",
          "[playback][plugin][registry]") {
    Fixture f;
    host::ClapPluginHost host;
    const fs::path marker = f.dir.path() / "marker.txt";
    const ScopedEnvironment watch("SIANN_TEST_PLUGIN_MARKER", marker.string());
    const PluginHosts hosts{{"clap", &host}};

    // A real library inside the bundle.
    const fs::path inside = unscannedCopy(f.bundle() / "plugins");
    const auto fromBundle = playback::loadPlugin(testSlot(inside.string(), "org.example.unknown"), hosts,
                                                 &approvedTestPlugins(), f.bundle(), 48'000, kBlock);
    CHECK(fromBundle.instance == nullptr);
    REQUIRE(fromBundle.error.has_value());
    CHECK(fromBundle.error->code == "plugin_not_registered");
    CHECK(fromBundle.error->message.find("inside_bundle") != std::string::npos);

    const auto unc = playback::loadPlugin(testSlot(R"(\\server\share\siann_test_plugin.clap)", "org.example.unknown"),
                                          hosts, &approvedTestPlugins(), f.bundle(), 48'000, kBlock);
    CHECK(unc.instance == nullptr);
    REQUIRE(unc.error.has_value());
    CHECK(unc.error->code == "plugin_not_registered");
    CHECK(unc.error->message.find("unc_path") != std::string::npos);

    // A refused hint on a known uid: ignored, and the registered install loads.
    const auto known = playback::loadPlugin(testSlot(inside.string()), hosts, &approvedTestPlugins(), f.bundle(),
                                            48'000, kBlock);
    CHECK(known.instance != nullptr);
    CHECK_FALSE(known.error.has_value());
    CHECK(markerText(marker).find("siann-unscanned-copy") == std::string::npos);
}

TEST_CASE("plugin table: an approved install inside the bundle or on a share is never opened",
          "[playback][plugin][registry]") {
    Fixture f;
    host::ClapPluginHost host;
    const fs::path marker = f.dir.path() / "marker.txt";
    const ScopedEnvironment watch("SIANN_TEST_PLUGIN_MARKER", marker.string());
    const PluginHosts hosts{{"clap", &host}};

    // However it got into the registry, an install inside the bundle is not
    // opened: neither by its uid alone nor with the slot's path naming it.
    const fs::path inside = unscannedCopy(f.bundle() / "plugins");
    host::PluginRegistry registry;
    registry.addScanned("clap", inside.string(), "copy");
    registry.setProbed("clap", inside.string(), "org.siann.test-plugin", "SIANN Test Plugin");
    REQUIRE(registry.approve("clap", inside.string(), true) == host::ApproveOutcome::done);
    for (const std::string& hint : {std::string(), inside.string()}) {
        INFO(hint);
        const auto loaded = playback::loadPlugin(testSlot(hint), hosts, &registry, f.bundle(), 48'000, kBlock);
        CHECK(loaded.instance == nullptr);
        REQUIRE(loaded.error.has_value());
        CHECK(loaded.error->code == "plugin_not_registered");
        CHECK(loaded.error->message.find("inside_bundle") != std::string::npos);
    }
    CHECK(markerText(marker).find("siann-unscanned-copy") == std::string::npos);

    // An approved install on a share.
    host::PluginRegistry shared;
    const std::string unc = R"(\\server\share\siann_test_plugin.clap)";
    shared.addScanned("clap", unc, "share");
    shared.setProbed("clap", unc, "org.siann.test-plugin", "SIANN Test Plugin");
    REQUIRE(shared.approve("clap", unc, true) == host::ApproveOutcome::done);
    const auto fromShare = playback::loadPlugin(testSlot(""), hosts, &shared, f.bundle(), 48'000, kBlock);
    CHECK(fromShare.instance == nullptr);
    REQUIRE(fromShare.error.has_value());
    CHECK(fromShare.error->code == "plugin_not_registered");
    CHECK(fromShare.error->message.find("unc_path") != std::string::npos);
}

// m5b-engine-buses-sends: latent inserts on buses in the live graph.
namespace {

std::string insertBusSlot(const std::string& slotId, const std::string& busId) {
    return R"({"op":"plugin.insert","busId":")" + busId + R"(","index":0,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})";
}

std::string addBusJson(const std::string& id) {
    return R"({"op":"bus.add","busId":")" + id + R"(","name":")" + id + R"("})";
}

// Settled: the live output is `reference` (the plugin-free render) `latency` frames late.
bool lateBy(const Live& live, const std::vector<std::vector<float>>& reference, int latency, int fromBlock) {
    for (int c = 0; c < 2; ++c) {
        for (int i = fromBlock * kBlock; i < live.blockCount() * kBlock; ++i) {
            const float expected = reference[static_cast<std::size_t>(c)][static_cast<std::size_t>(i - latency)];
            if (live.out[static_cast<std::size_t>(c)][static_cast<std::size_t>(i)] != expected) {
                return false;
            }
        }
    }
    return true;
}

}  // namespace

TEST_CASE("plugin table: a bus's slot loads with two channels and reports its busId", "[playback][plugin][buses]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(addBusJson("bus_fx"));
    f.exec(insertBusSlot("slt_b", "bus_fx"));
    Live live(f.session, pluginOptions(host));
    const auto status = live.engine.plugins().status("slt_b");
    REQUIRE(status.has_value());
    CHECK(status->running);
    CHECK(status->busId == "bus_fx");
    CHECK(status->trackId.empty());
    CHECK(live.engine.slots().count(playback::pluginSlotKey("slt_b")) == 1);
    pump(live, host, 4);
    CHECK(live.engine.plugins().status("slt_b")->callbacks == 4);
}

TEST_CASE("plugin table: PDC nulls in realtime across a send and a three-level bus chain with latent inserts",
          "[playback][plugin][buses][pdc]") {
    Fixture f;
    host::ClapPluginHost host;
    for (const char* id : {"bus_1", "bus_2", "bus_3", "bus_fx"}) {
        f.exec(addBusJson(id));
    }
    f.exec(R"({"op":"track.set_output","trackId":"trk_a","output":{"busId":"bus_1"}})");
    f.exec(R"({"op":"bus.set_output","busId":"bus_1","output":{"busId":"bus_2"}})");
    f.exec(R"({"op":"bus.set_output","busId":"bus_2","output":{"busId":"bus_3"}})");
    f.exec(R"({"op":"send.add","sendId":"snd_b","trackId":"trk_b","busId":"bus_fx","pre":true})");
    const Document plain = f.doc();  // the same routing, no plugins
    f.exec(insertSlot("slt_0", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    f.exec(insertBusSlot("slt_1", "bus_1"));
    f.exec(insertBusSlot("slt_2", "bus_2"));
    f.exec(insertBusSlot("slt_3", "bus_3"));
    f.exec(insertBusSlot("slt_fx", "bus_fx"));
    Live live(f.session, pluginOptions(host));
    pump(live, host, 40);
    REQUIRE(live.engine.driver().liveGraph() != nullptr);
    const int latency = static_cast<int>(live.engine.driver().liveGraph()->totalLatency());
    CHECK(latency == 4 * 64);  // the chain: one insert per level
    const auto reference = offline(plain, f.bundle(), framesOf(live));
    CHECK(lateBy(live, reference, latency, live.blockCount() - 16));
}

// m6a-precision (architecture spec, "Automation", "Precision contract", M6a
// amendments 2): a lane on siann_test_plugin's "gain", as a CLAP, measured on a
// DC input. The plugin applies "gain" per sample at each event's offset to its
// delayed signal, so a value that reaches it at timeline sample t scales its
// output sample t, which the render's delay compensation moves to t - latency.
// Expectations come from the lane's points alone.

namespace {

constexpr float kDc = 0.5f;
constexpr std::int64_t kPrecisionFrames = 16'384;

// trk_dc (stereo, DC kDc over the whole render) with siann_test_plugin on slt_p
// as its only insert; the fixture's other tracks are removed.
void precisionSession(Fixture& f) {
    media::AudioBuffer dc;
    dc.info = media::AudioInfo{2, 48'000, kPrecisionFrames + 4'096};
    dc.samples.assign(static_cast<std::size_t>(dc.info.frames) * 2, kDc);
    const fs::path file = f.dir.path() / "dc.wav";
    io::writeFileAtomic(file, media::encodeWavFloat32(dc));
    session::importMedia(f.session, file, "med_dc", "test", "t");
    f.exec(R"({"op":"track.remove","trackId":"trk_a"})");
    f.exec(R"({"op":"track.remove","trackId":"trk_b"})");
    f.exec(addTrack("trk_dc"));
    f.exec(place("clp_dc", "trk_dc", "med_dc", 0, 0, kPrecisionFrames + 4'096));
    f.exec(insertSlot("slt_p", "trk_dc", SIANN_TEST_PLUGIN_CLAP));
}

// The test plugin's "gain" id, as plugin.set_parameter and a lane name it.
std::string gainId(host::ClapPluginHost& host) {
    host::PluginDescriptor descriptor;
    descriptor.format = "clap";
    descriptor.uid = "org.siann.test-plugin";
    descriptor.path = SIANN_TEST_PLUGIN_CLAP;
    auto instance = host.instantiate(descriptor, 48'000, kBlock);
    const auto parameters = instance->control().parameters();
    return parameters[static_cast<std::size_t>(parameterIndex(*instance, "gain"))].id;
}

std::string gainLane(const std::string& id, const std::vector<std::pair<std::int64_t, int>>& points) {
    std::string json = R"({"op":"automation.add_lane","laneId":"aut_g","target":{"ref":"plugin_slot:slt_p","param":")" +
                       id + R"("},"points":[)";
    for (std::size_t i = 0; i < points.size(); ++i) {
        json += (i == 0 ? "" : ",") + std::string(R"({"position":")") + std::to_string(points[i].first) +
                R"(","value":)" + std::to_string(points[i].second) + "}";
    }
    return json + "]}";
}

// Channel 0 of an offline render of `frames` frames with the slots' own
// instances (as render.start does), in blocks of `block`, on another thread while
// this one services the CLAP host's main thread.
std::vector<float> renderWithPlugins(const Document& document, const fs::path& bundle, host::ClapPluginHost& host,
                                     int block, std::int64_t frames) {
    const PluginHosts hosts{{"clap", &host}};
    auto set = std::make_unique<RenderInstanceSet>(document, hosts, &approvedTestPlugins(), bundle, block);
    REQUIRE(set->instance("slt_p") != nullptr);
    const auto library = engine::loadMedia(document, bundle);
    media::AudioBuffer rendered;
    std::atomic<bool> done{false};
    std::thread render([&] {
        auto graph = engine::compileDocument(document, library, block, set.get());
        rendered = engine::renderGraph(*graph, 0, frames, 48'000);
        done.store(true);
    });
    while (!done.load()) {
        host.runMainThreadCallbacks();
        std::this_thread::yield();
    }
    render.join();
    std::vector<float> left;
    for (std::int64_t i = 0; i < frames; ++i) {
        left.push_back(rendered.samples[static_cast<std::size_t>(i * 2)]);
    }
    return left;
}

// Channel 0 of `blocks` realtime blocks of `block` frames on a manual device.
std::vector<float> playWithPlugins(Session& session, host::ClapPluginHost& host, int block, int blocks,
                                   std::int64_t& latency) {
    PlaybackOptions options = pluginOptions(host);
    options.maxBlockFrames = block;
    options.fadeFrames = block;
    host::ManualAudioDevice device;
    PlaybackEngine engine(session, options);
    engine.load();
    host::AudioDeviceConfig config = deviceConfig();
    config.bufferFrames = block;
    engine.start(device, config);
    std::vector<std::vector<float>> out(2);
    for (int b = 0; b < blocks; ++b) {
        device.pumpAll(1, out);
        host.runMainThreadCallbacks();
        engine.tick();
        engine.butler().runOnce();
        engine.tick();
    }
    REQUIRE(engine.driver().liveGraph() != nullptr);
    latency = engine.driver().liveGraph()->totalLatency();
    engine.stop();
    return out[0];
}

}  // namespace

TEST_CASE("plugin table: a CLAP lane's step is heard from its own sample at block sizes 64, 256 and 1024",
          "[playback][plugin][automation][precision]") {
    Fixture f;
    host::ClapPluginHost host;
    precisionSession(f);
    // A step at n, on no block boundary of 64, 256 or 1024, nor is n - 64.
    const std::int64_t n = 10'037;
    f.exec(gainLane(gainId(host), {{n - 1, 250'000}, {n, 750'000}}));
    const std::int64_t latency = 64;  // the test plugin's
    std::vector<float> first;
    for (const int block : {64, 256, 1'024}) {
        INFO("block " << block);
        const std::vector<float> rendered = renderWithPlugins(f.doc(), f.bundle(), host, block, kPrecisionFrames);
        // Settled past the plugin's warm-up: 0.25 before the step, 0.75 from it on.
        for (std::int64_t i = 2'048; i < kPrecisionFrames - latency; ++i) {
            const float expected = kDc * (i + latency < n ? 0.25f : 0.75f);
            if (rendered[static_cast<std::size_t>(i)] != Approx(expected)) {
                FAIL("sample " << i << ": " << rendered[static_cast<std::size_t>(i)] << " is not " << expected);
            }
        }
        if (first.empty()) {
            first = rendered;
        } else {
            CHECK(rendered == first);  // identical whatever the block size
        }
    }
}

TEST_CASE("plugin table: a CLAP lane plays in realtime as the offline render does, at two block sizes",
          "[playback][plugin][automation][precision]") {
    Fixture f;
    host::ClapPluginHost host;
    precisionSession(f);
    const std::int64_t n = 6'037;
    // A step, then a ramp whose corners are points.
    f.exec(gainLane(gainId(host), {{n - 1, 250'000}, {n, 750'000}, {n + 700, 100'000}, {n + 1'500, 900'000}}));
    for (const int block : {64, 256}) {
        INFO("block " << block);
        const int blocks = static_cast<int>(kPrecisionFrames / block) - 4;
        std::int64_t latency = 0;
        const std::vector<float> live = playWithPlugins(f.session, host, block, blocks, latency);
        CHECK(latency == 64);
        const std::vector<float> reference = renderWithPlugins(f.doc(), f.bundle(), host, block, kPrecisionFrames);
        // Settled past the start's rise: the live output is the render, `latency` late.
        for (std::int64_t i = 4 * block + latency; i < static_cast<std::int64_t>(live.size()); ++i) {
            if (live[static_cast<std::size_t>(i)] != reference[static_cast<std::size_t>(i - latency)]) {
                FAIL("sample " << i << ": live " << live[static_cast<std::size_t>(i)] << ", offline "
                               << reference[static_cast<std::size_t>(i - latency)]);
            }
        }
        // And the step is where the lane puts it.
        CHECK(live[static_cast<std::size_t>(n - 1)] == Approx(kDc * 0.25f));
        CHECK(live[static_cast<std::size_t>(n)] == Approx(kDc * 0.75f));
    }
}

TEST_CASE("plugin table: past the events a block takes, a CLAP lane's newest value lands at the next block's start",
          "[playback][plugin][automation][precision]") {
    Fixture f;
    host::ClapPluginHost host;
    precisionSession(f);
    // Block 4096..6143 holds 2000 points, one per sample from 4097: 0.2 and 0.8
    // alternating, the last (6096) at 1.0. The node sends one event at offset 0
    // and the first 1024 points (graph::kMaxLanePointEventsPerBlock); the
    // value of point 4096 + 1024 holds to the block's end, and the next block
    // starts on the lane's value there, 1.0.
    const std::int64_t blockStart = 4'096;
    std::vector<std::pair<std::int64_t, int>> points{{0, 500'000}};
    for (std::int64_t i = 1; i <= 2'000; ++i) {
        points.push_back({blockStart + i, i == 2'000 ? 1'000'000 : (i % 2 == 0 ? 800'000 : 200'000)});
    }
    f.exec(gainLane(gainId(host), points));
    const std::int64_t latency = 64;
    const std::vector<float> rendered = renderWithPlugins(f.doc(), f.bundle(), host, 2'048, kPrecisionFrames);
    const auto heard = [&](std::int64_t t) { return rendered[static_cast<std::size_t>(t - latency)]; };
    for (std::int64_t t = blockStart + 1; t <= blockStart + 1'024; ++t) {
        CHECK(heard(t) == Approx(kDc * ((t - blockStart) % 2 == 0 ? 0.8f : 0.2f)));
    }
    for (std::int64_t t = blockStart + 1'025; t < blockStart + 2'048; ++t) {
        CHECK(heard(t) == Approx(kDc * 0.8f));  // point 1024's value: the rest were not sent
    }
    CHECK(heard(blockStart + 2'048) == Approx(kDc * 1.0f));
}

// The lane swap of m6a-write-passes carries fader and send curves only, so an
// edit of a plugin lane has to recompile; swapped, it would never be heard.
TEST_CASE("plugin table: an edit of a plugin lane while playing is heard", "[playback][plugin][automation]") {
    Fixture f;
    host::ClapPluginHost host;
    precisionSession(f);
    f.exec(gainLane(gainId(host), {{0, 250'000}}));
    host::ManualAudioDevice device;
    PlaybackEngine engine(f.session, pluginOptions(host));
    engine.load();
    engine.start(device, deviceConfig());
    const auto play = [&] {
        std::vector<std::vector<float>> out(2);
        for (int b = 0; b < 16; ++b) {
            device.pumpAll(1, out);
            host.runMainThreadCallbacks();
            engine.tick();
            engine.butler().runOnce();
            engine.tick();
        }
        return out[0].back();
    };
    CHECK(play() == Approx(kDc * 0.25f));
    f.exec(R"({"op":"automation.set_points","laneId":"aut_g","points":[{"position":"0","value":750000}]})");
    engine.update(f.doc());
    CHECK(play() == Approx(kDc * 0.75f));
    engine.stop();
}

// m6c-engine-master-channel: a plugin slot on the master, in the live graph and in
// a render's own instance set.
namespace {

std::string insertMasterSlot(const std::string& slotId, int index = 0) {
    return R"({"op":"plugin.insert","master":true,"index":)" + std::to_string(index) + R"(,"slotId":")" + slotId +
           R"(","descriptor":{"format":"clap","uid":"org.siann.test-plugin","path":)" +
           jcs::canonicalize(json::Value(std::string(SIANN_TEST_PLUGIN_CLAP))) + R"(},"stateBlob":null})";
}

}  // namespace

TEST_CASE("plugin table: a master slot loads with two channels, runs, and its status names the master",
          "[playback][plugin][master]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertMasterSlot("slt_m"));
    Live live(f.session, pluginOptions(host));
    const auto status = live.engine.plugins().status("slt_m");
    REQUIRE(status.has_value());
    CHECK(status->running);
    CHECK(status->master);
    CHECK(status->trackId.empty());
    CHECK(status->busId.empty());
    CHECK(live.engine.slots().count(playback::pluginSlotKey("slt_m")) == 1);
    pump(live, host, 4);
    CHECK(live.engine.plugins().status("slt_m")->callbacks == 4);
    // The document's rows list the master's slots after the tracks' and the buses'.
    f.exec(insertSlot("slt_t", "trk_a", SIANN_TEST_PLUGIN_CLAP));
    const auto rows = live.engine.plugins().status(f.doc());
    REQUIRE(rows.size() == 2);
    CHECK(rows[0].slotId == "slt_t");
    CHECK(rows[1].slotId == "slt_m");
    CHECK(rows[1].master);
}

TEST_CASE("plugin table: a master insert, its bypass and its removal recompile and keep the instance until retired",
          "[playback][plugin][master]") {
    Fixture f;
    host::ClapPluginHost host;
    Live live(f.session, pluginOptions(host));
    pump(live, host, 4);
    std::size_t compiles = live.engine.compileCount();
    edit(f, live, insertMasterSlot("slt_m"));
    pump(live, host, 8);
    CHECK(live.engine.compileCount() == compiles + 1);
    host::PluginInstance* instance = live.engine.plugins().instance("slt_m");
    REQUIRE(instance != nullptr);
    CHECK(live.engine.plugins().status("slt_m")->callbacks > 0);

    compiles = live.engine.compileCount();
    edit(f, live, R"({"op":"plugin.set_bypass","slotId":"slt_m","bypass":true})");
    pump(live, host, 8);
    CHECK(live.engine.compileCount() == compiles + 1);
    CHECK(live.engine.plugins().instance("slt_m") == instance);
    const std::uint64_t callbacks = live.engine.plugins().status("slt_m")->callbacks;
    pump(live, host, 4);
    CHECK(live.engine.plugins().status("slt_m")->callbacks == callbacks);  // bypassed: not called

    compiles = live.engine.compileCount();
    edit(f, live, R"({"op":"plugin.remove","slotId":"slt_m"})");
    pump(live, host, 8);
    CHECK(live.engine.compileCount() == compiles + 1);
    CHECK(f.doc().master() == nullptr);
    CHECK(live.engine.plugins().instance("slt_m") == nullptr);
}

TEST_CASE("plugin table: a latent master insert is reported and lines up in realtime as the same insert on a bus",
          "[playback][plugin][master][pdc]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(R"({"op":"track.set_monitor","trackId":"trk_a","monitor":"auto"})");
    const Document plain = f.doc();
    Live live(f.session, pluginOptions(host));
    pump(live, host, 4);
    const realtime::LatencyReport before = live.engine.driver().latency();
    edit(f, live, insertMasterSlot("slt_m"));
    pump(live, host, 40);
    REQUIRE(live.engine.driver().liveGraph() != nullptr);
    const int latency = static_cast<int>(live.engine.driver().liveGraph()->totalLatency());
    CHECK(latency == 64);  // the test plugin's latency, after every summing input
    const realtime::LatencyReport after = live.engine.driver().latency();
    CHECK(after.monitoredPathLatencyFrames == before.monitoredPathLatencyFrames + 64);
    CHECK(after.recordOffsetFrames == before.recordOffsetFrames + 64);
    CHECK(after.monitorInputPathFrames == before.monitorInputPathFrames + 64);
    // Null: the output is the plugin-free render, 64 frames late.
    const auto reference = offline(plain, f.bundle(), framesOf(live));
    CHECK(lateBy(live, reference, latency, live.blockCount() - 16));
}

TEST_CASE("plugin table: render.start's instance set instantiates a master slot", "[playback][plugin][master][render]") {
    Fixture f;
    host::ClapPluginHost host;
    f.exec(insertMasterSlot("slt_m"));
    const PluginHosts hosts{{"clap", &host}};
    RenderInstanceSet set(f.doc(), hosts, &approvedTestPlugins(), f.bundle(), kBlock);
    CHECK(set.instance("slt_m") != nullptr);
    CHECK(set.pluginNode(*f.doc().pluginSlot("slt_m"), 2) != nullptr);
}
