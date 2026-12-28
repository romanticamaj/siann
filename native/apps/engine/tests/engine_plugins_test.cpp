// EngineHost as the protocol's PluginPort (m4-plugin-node; spec, Protocol v0
// items 18 and 19, "Commands and jobs", Jobs v0, plugins), with siann_test_plugin
// as a CLAP, through a ProtocolServer over the in-memory transport.

#include <catch2/catch_approx.hpp>
#include <catch2/catch_test_macros.hpp>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <map>
#include <memory>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "live_rig.hpp"
#include "siann/engine_app/engine_host.hpp"
#include "siann/host/fake_audio_device.hpp"
#include "siann/host/manual_audio_device.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"
#include "siann/session/media_import.hpp"
#include "support/protocol_fixture.hpp"

using namespace siann;
using Catch::Approx;
using engine_app::EngineHost;
using engine_app::EngineHostOptions;
using live_rig::Fixture;
using live_rig::kBlock;
using protocol::testing::Harness;
using protocol::testing::at;
using protocol::testing::errorCode;
using json::Object;
using json::Value;

namespace {

Value instantiateParams(const std::string& trackId, const std::string& format, const std::string& path) {
    return Value(Object{{"trackId", Value(trackId)},
                        {"index", Value(0)},
                        {"descriptor", Value(Object{{"format", Value(format)}, {"path", Value(path)}})}});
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

// The test plugins' build directories, as the launch tests pass them with
// --plugin-dir (m5-plugin-registry).
std::vector<std::string> testPluginDirs() {
    std::vector<std::string> dirs{std::filesystem::path(SIANN_TEST_PLUGIN_CLAP).parent_path().string(),
                                  std::filesystem::path(SIANN_HOSTILE_PLUGIN_CLAP).parent_path().string()};
#if defined(SIANN_ENGINE_WITH_JUCE) && defined(SIANN_TEST_PLUGIN_VST3)
    dirs.push_back(std::filesystem::path(SIANN_TEST_PLUGIN_VST3).parent_path().string());
#endif
#if defined(SIANN_ENGINE_WITH_HEADLESS)
    dirs.push_back(std::filesystem::path(SIANN_TEST_PLUGIN_LV2).parent_path().string());
#endif
    return dirs;
}

// The test plugins that may load: approved through the method, as a user would.
std::vector<std::pair<std::string, std::string>> testPlugins() {
    std::vector<std::pair<std::string, std::string>> plugins{{"clap", SIANN_TEST_PLUGIN_CLAP},
                                                             {"clap", SIANN_HOSTILE_PLUGIN_CLAP}};
#if defined(SIANN_ENGINE_WITH_JUCE) && defined(SIANN_TEST_PLUGIN_VST3)
    plugins.emplace_back("vst3", SIANN_TEST_PLUGIN_VST3);
#endif
#if defined(SIANN_ENGINE_WITH_HEADLESS)
    plugins.emplace_back("lv2", SIANN_TEST_PLUGIN_LV2);
#endif
    return plugins;
}

Value approveParams(const std::string& format, const std::string& path, bool approved = true) {
    return Value(Object{{"format", Value(format)}, {"path", Value(path)}, {"approved", Value(approved)}});
}

Value approveUidParams(const std::string& format, const std::string& path, const std::string& uid) {
    return Value(Object{{"format", Value(format)}, {"path", Value(path)}, {"approved", Value(true)}, {"uid", Value(uid)}});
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

void approveTestPlugins(Harness& harness, protocol::ConnectionId connection) {
    for (const auto& [format, path] : testPlugins()) {
        INFO(path);
        const Value entry = harness.ok(connection, "plugin.approve", approveParams(format, path));
        REQUIRE(at(entry, "approved").asBool());
    }
}

// The entry plugin.registry lists for `path`, or nullptr.
const Value* registryEntry(const Value& listed, const std::string& path) {
    for (const Value& entry : at(listed, "plugins").asArray()) {
        if (std::filesystem::path(at(entry, "path").asString()).lexically_normal() ==
            std::filesystem::path(path).lexically_normal()) {
            return &entry;
        }
    }
    return nullptr;
}

protocol::ServerOptions serverOptions(EngineHost& host) {
    protocol::ServerOptions options = protocol::testing::manualOptions();
    options.transportPort = &host;
    options.auditionPort = host.auditionPort();
    options.pluginPort = &host;
    options.bouncePort = &host;  // m6c-bounce
    options.jobs.workerThread = false;
    return options;
}

// An engine host on a manual device, served by a protocol server.
struct ManualRig {
    Fixture fixture;
    std::vector<std::string> diagnostics;  // before the host that reports into it
    host::ManualAudioDevice* device = nullptr;
    std::unique_ptr<EngineHost> host;
    std::unique_ptr<Harness> harness;
    protocol::ConnectionId connection = 0;

    explicit ManualRig(bool approve = true, std::vector<std::string> extraDirs = {}) {
        auto owned = std::make_unique<host::ManualAudioDevice>();
        device = owned.get();
        EngineHostOptions options;
        options.device = std::move(owned);
        options.deviceId = "manual";
        options.bufferFrames = kBlock;
        options.playback = live_rig::testOptions();
        options.pluginDirs = testPluginDirs();
        options.pluginDirs.insert(options.pluginDirs.end(), extraDirs.begin(), extraDirs.end());
        options.pluginRegistryFile = registryFile();
        options.diagnostic = [this](const std::string& line) { diagnostics.push_back(line); };
        host = std::make_unique<EngineHost>(fixture.session, std::move(options));
        harness = std::make_unique<Harness>(fixture.session, serverOptions(*host));
        connection = harness->authed();
        if (approve) {
            approveTestPlugins(*harness, connection);
        }
    }

    std::filesystem::path registryFile() const { return fixture.dir.path() / "plugin-registry.json"; }
    ~ManualRig() {
        harness.reset();
        host->shutdown();
    }

    Value ok(const std::string& method, Value params = Value(Object{})) {
        return harness->ok(connection, method, std::move(params));
    }

    void pump(int blocks) {
        for (int b = 0; b < blocks; ++b) {
            device->pump(1);
            host->tick();
            host->playback().butler().runOnce();
            host->tick();
        }
    }

    const Value* plugin(const Value& status, const std::string& slotId) {
        for (const Value& entry : at(status, "plugins").asArray()) {
            if (at(entry, "slotId").asString() == slotId) {
                return &entry;
            }
        }
        return nullptr;
    }
};

}  // namespace

TEST_CASE("plugin.instantiate through the engine host loads, inserts and reports the plugin", "[engine][plugin]") {
    ManualRig rig;
    rig.host->play();
    const Value loaded = rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    REQUIRE(at(loaded, "state").asString() == "done");
    const Value& result = at(loaded, "result");
    const std::string slotId = at(result, "slotId").asString();
    CHECK(at(at(result, "descriptor"), "uid").asString() == "org.siann.test-plugin");
    CHECK(at(result, "latencyFrames").asNumber() == 64);
    CHECK(at(at(result, "capabilities"), "variableLatency").asBool());
    CHECK(at(result, "stateBlob").kind() == Value::Kind::string);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);  // adopted: the next compile reuses it

    rig.pump(8);
    CHECK(rig.host->playback().plugins().instance(slotId) == instance);
    const Value status = rig.ok("engine.status");
    const Value* entry = rig.plugin(status, slotId);
    REQUIRE(entry != nullptr);
    CHECK(at(*entry, "state").asString() == "running");
    CHECK(at(*entry, "latencyFrames").asNumber() == 64);
    CHECK(at(*entry, "callbacks").asString() != "0");
    CHECK(at(*entry, "xruns").asString() == "0");
    CHECK(at(at(*entry, "capabilities"), "editor").kind() == Value::Kind::boolean);

    // Unrelated commits keep the instance.
    rig.ok("command.execute", Value(Object{{"commands", Value(json::Array{Value(Object{{"op", Value("track.add")},
                                                                                       {"trackId", Value("trk_c")},
                                                                                       {"name", Value("C")},
                                                                                       {"channels", Value(2)}})})}}));
    rig.pump(8);
    CHECK(rig.host->playback().plugins().instance(slotId) == instance);
    CHECK(rig.harness->server.waitJob(at(loaded, "jobId").asString(), std::chrono::milliseconds(0)));
}

TEST_CASE("a plugin that is not there fails the job and a missing slot shows as missing", "[engine][plugin]") {
    ManualRig rig;
    const Value failed = rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", "/nowhere/gone.clap"));
    CHECK(at(failed, "state").asString() == "failed");
    CHECK(at(at(failed, "error"), "code").asString() == "plugin_not_registered");

    // A slot whose plugin is gone (inserted by a command, as a reopened session has it).
    rig.fixture.exec(R"({"op":"plugin.insert","trackId":"trk_b","index":0,"slotId":"slt_gone",
        "descriptor":{"format":"clap","uid":"org.siann.gone","path":"/nowhere/gone.clap"},
        "stateBlob":"sha256:)" + std::string(64, 'c') + R"("})");
    rig.host->auditionPort()->mainCommitted();
    rig.pump(4);
    const Value status = rig.ok("engine.status");
    const Value* entry = rig.plugin(status, "slt_gone");
    REQUIRE(entry != nullptr);
    CHECK(at(*entry, "state").asString() == "missing");
    CHECK(at(at(*entry, "error"), "code").asString() == "plugin_not_registered");
    CHECK(at(*entry, "callbacks").kind() == Value::Kind::null);
    CHECK(rig.fixture.doc().pluginSlot("slt_gone")->stateBlob.has_value());
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.open_editor", Value(Object{{"slotId", Value("slt_gone")}}))) ==
          "plugin_missing");
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.open_editor", Value(Object{{"slotId", Value("slt_9")}}))) ==
          "not_found");
}

TEST_CASE("a plugin that holds its block is an xrun of the driver and of its own timer", "[engine][plugin][timing]") {
    ManualRig rig;
    rig.host->play();
    const std::string slow = at(at(rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP)),
                                   "result"),
                                "slotId")
                                 .asString();
    const std::string fast = at(at(rig.ok("plugin.instantiate", instantiateParams("trk_b", "clap", SIANN_TEST_PLUGIN_CLAP)),
                                   "result"),
                                "slotId")
                                 .asString();
    rig.pump(4);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slow);
    instance->control().setParameter(parameterIndex(*instance, "holdProcessBlock"), 1.0);
    rig.pump(1);
    const std::uint64_t before = rig.host->status().xruns;
    rig.pump(4);
    CHECK(rig.host->status().xruns >= before + 4);
    const Value status = rig.ok("engine.status");
    CHECK(std::stoull(at(*rig.plugin(status, slow), "xruns").asString()) >= 4);
    CHECK(at(*rig.plugin(status, slow), "maxCallbackMicros").asNumber() >= 20'000.0);
    CHECK(at(*rig.plugin(status, fast), "xruns").asString() == "0");
}

// m6b-midi-graph: the whole way from midi_clip.place to the plugin, and the events a
// full block lost in engine.status.
TEST_CASE("an instrument plugin plays the MIDI clips of its track", "[engine][plugin][midi]") {
    ManualRig rig;
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "instrument");
    json::Array flood;
    for (int i = 0; i < 2'100; ++i) {
        flood.push_back(Value(json::Array{Value("40"), Value(176), Value(1), Value(i % 128)}));
    }
    rig.ok("command.execute",
           Value(Object{{"commands",
                         Value(json::Array{json::parse(R"({"op":"track.add","trackId":"trk_keys","name":"Keys",
                                                           "channels":2,"kind":"instrument"})"),
                                           json::parse(R"({"op":"midi_clip.place","clipId":"mcl_1","trackId":"trk_keys",
                                                           "position":{"domain":"music","value":"0"},"length":"19200",
                                                           "events":[["20",144,60,100],["19200",128,60,0]]})"),
                                           Value(Object{{"op", Value("midi_clip.place")},
                                                        {"clipId", Value("mcl_2")},
                                                        {"trackId", Value("trk_keys")},
                                                        {"position", json::parse(R"({"domain":"music","value":"0"})")},
                                                        {"length", Value("19200")},
                                                        {"events", Value(std::move(flood))}})})}}));
    const Value loaded = rig.ok("plugin.instantiate", instantiateParams("trk_keys", "clap", SIANN_TEST_PLUGIN_CLAP));
    REQUIRE(at(loaded, "state").asString() == "done");
    CHECK(at(at(at(loaded, "result"), "capabilities"), "midiInput").asBool());
    const std::string slotId = at(at(loaded, "result"), "slotId").asString();
    rig.pump(8);
    CHECK(at(rig.ok("engine.status"), "midiEventsDropped").asString() == "0");
    rig.host->play();
    rig.pump(8);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "heldNotes")) * 2'048.0 == Approx(1.0));
    // 2100 controllers on one sample (tick 40), a block after the note-on.
    CHECK(at(rig.ok("engine.status"), "midiEventsDropped").asString() == "52");
}

#if !defined(SIANN_ENGINE_WITH_JUCE) && !defined(SIANN_ENGINE_WITH_HEADLESS)
TEST_CASE("a core build has no VST3, AU or LV2 host", "[engine][plugin]") {
    ManualRig rig;
    for (const char* format : {"vst3", "au", "lv2"}) {
        const Value failed = rig.ok("plugin.instantiate", instantiateParams("trk_a", format, "/x/plugin"));
        CHECK(at(failed, "state").asString() == "failed");
        CHECK(at(at(failed, "error"), "code").asString() == "no_plugin_host");
    }
    const Value capabilities = rig.ok("engine.capabilities");
    CHECK(protocol::testing::canonical(at(at(at(capabilities, "features"), "plugins"), "formats")) == R"(["clap"])");
}
#endif

#if defined(SIANN_ENGINE_WITH_HEADLESS)
// m7-headless-host: the headless target hosts CLAP and LV2, and no VST3 or AU.
TEST_CASE("a headless build hosts CLAP and LV2, and has no VST3 or AU host", "[engine][plugin][lv2]") {
    ManualRig rig;
    for (const char* format : {"vst3", "au"}) {
        const Value failed = rig.ok("plugin.instantiate", instantiateParams("trk_a", format, "/x/plugin"));
        CHECK(at(failed, "state").asString() == "failed");
        CHECK(at(at(failed, "error"), "code").asString() == "no_plugin_host");
    }
    const Value capabilities = rig.ok("engine.capabilities");
    const Value& features = at(capabilities, "features");
    CHECK(protocol::testing::canonical(at(at(features, "plugins"), "formats")) == R"(["clap","lv2"])");
    CHECK(protocol::testing::canonical(at(at(features, "automation"), "precision")) ==
          R"({"builtin":"sample","clap":"sample","lv2":"block"})");
}

TEST_CASE("plugin.instantiate loads the LV2 test plugin the registry scanned", "[engine][plugin][lv2]") {
    ManualRig rig;
    const Value listed = rig.ok("plugin.registry");
    const Value* entry = registryEntry(listed, SIANN_TEST_PLUGIN_LV2);
    REQUIRE(entry != nullptr);
    CHECK(at(*entry, "format").asString() == "lv2");
    rig.host->play();
    const Value loaded = rig.ok("plugin.instantiate", instantiateParams("trk_a", "lv2", SIANN_TEST_PLUGIN_LV2));
    REQUIRE(at(loaded, "state").asString() == "done");
    const Value& result = at(loaded, "result");
    CHECK(at(at(result, "descriptor"), "uid").asString() == "urn:siann:test-plugin");
    CHECK(at(result, "latencyFrames").asNumber() == 64);
    CHECK_FALSE(at(at(result, "capabilities"), "editor").asBool());
    CHECK_FALSE(at(at(result, "capabilities"), "sampleAccurateParameters").asBool());
    const std::string slotId = at(result, "slotId").asString();
    rig.pump(8);
    const Value status = rig.ok("engine.status");
    const Value* running = rig.plugin(status, slotId);
    REQUIRE(running != nullptr);
    CHECK(at(*running, "state").asString() == "running");
    CHECK(at(*running, "callbacks").asString() != "0");
}

namespace {

const std::string kLv2Variants = SIANN_TEST_PLUGIN_LV2_VARIANTS;
const std::string kLv2Instrument = "urn:siann:test-plugin-instrument";
const std::string kLv2Effect = "urn:siann:test-plugin-effect";

// plugin.registry's entries at the bundle of the variants: uid to approved.
std::map<std::string, bool> variantInstalls(ManualRig& rig) {
    std::map<std::string, bool> out;
    const Value listed = rig.ok("plugin.registry");
    for (const Value& entry : at(listed, "plugins").asArray()) {
        if (at(entry, "format").asString() == "lv2" &&
            std::filesystem::path(at(entry, "path").asString()).lexically_normal() ==
                std::filesystem::path(kLv2Variants).lexically_normal()) {
            CHECK(out.emplace(at(entry, "uid").asString(), at(entry, "approved").asBool()).second);
        }
    }
    return out;
}

Value lv2Instantiate(const std::string& uid, const std::string& path = "") {
    Object descriptor{{"format", Value("lv2")}, {"uid", Value(uid)}};
    if (!path.empty()) {
        descriptor.emplace_back("path", Value(path));
    }
    return Value(Object{{"trackId", Value("trk_a")}, {"index", Value(0)}, {"descriptor", Value(std::move(descriptor))}});
}

}  // namespace

// Spec, M7 amendment 6: an LV2 install is one plugin of a bundle, {path, plugin URI}.
// Bundles of several plugins are the rule in LV2, and each is approved on its own.
TEST_CASE("each plugin of an LV2 bundle is an install of its own, approved and loaded independently",
          "[engine][plugin][lv2][registry]") {
    ManualRig rig;
    // Listed from the Turtle, one entry per plugin, none approved.
    CHECK(variantInstalls(rig) == std::map<std::string, bool>{{kLv2Effect, false},
                                                              {kLv2Instrument, false},
                                                              {"urn:siann:test-plugin-needs-feature", false},
                                                              {"urn:siann:test-plugin-wide", false}});
    // The path alone names no one of them, and a uid the bundle does not hold names none.
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve", approveParams("lv2", kLv2Variants))) ==
          "invalid_params");
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve",
                                      approveUidParams("lv2", kLv2Variants, "urn:siann:no-such-plugin"))) ==
          "plugin_not_found");
    const Value unapproved = rig.ok("plugin.instantiate", lv2Instantiate(kLv2Instrument, kLv2Variants));
    CHECK(at(at(unapproved, "error"), "code").asString() == "plugin_not_approved");

    const Value first = rig.ok("plugin.approve", approveUidParams("lv2", kLv2Variants, kLv2Instrument));
    CHECK(at(first, "uid").asString() == kLv2Instrument);
    CHECK(at(first, "name").asString() == "siann_test_plugin instrument");
    CHECK(at(first, "approved").asBool());
    const Value second = rig.ok("plugin.approve", approveUidParams("lv2", kLv2Variants, kLv2Effect));
    CHECK(at(second, "uid").asString() == kLv2Effect);
    CHECK(at(second, "approved").asBool());
    // Approving the second left the first approved, and the others as they were.
    CHECK(variantInstalls(rig) == std::map<std::string, bool>{{kLv2Effect, true},
                                                              {kLv2Instrument, true},
                                                              {"urn:siann:test-plugin-needs-feature", false},
                                                              {"urn:siann:test-plugin-wide", false}});

    // Both load, each as itself: by path and uid, and by uid alone.
    rig.host->play();
    const Value instrument = rig.ok("plugin.instantiate", lv2Instantiate(kLv2Instrument, kLv2Variants));
    REQUIRE(at(instrument, "state").asString() == "done");
    CHECK(at(at(at(instrument, "result"), "descriptor"), "uid").asString() == kLv2Instrument);
    CHECK(at(at(instrument, "result"), "latencyFrames").asNumber() == 0);  // the instrument's
    const Value effect = rig.ok("plugin.instantiate", lv2Instantiate(kLv2Effect));
    REQUIRE(at(effect, "state").asString() == "done");
    CHECK(at(at(at(effect, "result"), "descriptor"), "uid").asString() == kLv2Effect);
    CHECK(at(at(effect, "result"), "latencyFrames").asNumber() == 64);  // the delay's
    // One the user did not approve stays out, and the path without a uid names none.
    const Value wide = rig.ok("plugin.instantiate", lv2Instantiate("urn:siann:test-plugin-wide", kLv2Variants));
    CHECK(at(at(wide, "error"), "code").asString() == "plugin_not_approved");
    const Value unnamed = rig.ok("plugin.instantiate", instantiateParams("trk_a", "lv2", kLv2Variants));
    CHECK(at(unnamed, "state").asString() == "failed");

    // The file keeps both, each under its uid.
    std::map<std::string, bool> kept;
    for (const host::PluginInstall& install : engine_app::readPluginRegistry(rig.registryFile())) {
        if (install.format == "lv2" && host::PluginRegistry::samePath(install.path, kLv2Variants)) {
            kept[install.uid.value_or("")] = install.approved;
        }
    }
    CHECK(kept == std::map<std::string, bool>{{kLv2Effect, true}, {kLv2Instrument, true}});

    // Withdrawing one leaves the other.
    const Value withdrawn = rig.ok("plugin.approve",
                                   Value(Object{{"format", Value("lv2")},
                                                {"path", Value(kLv2Variants)},
                                                {"approved", Value(false)},
                                                {"uid", Value(kLv2Instrument)}}));
    CHECK(at(withdrawn, "uid").asString() == kLv2Instrument);
    CHECK_FALSE(at(withdrawn, "approved").asBool());
    const auto after = variantInstalls(rig);
    CHECK_FALSE(after.at(kLv2Instrument));
    CHECK(after.at(kLv2Effect));
    const Value gone = rig.ok("plugin.instantiate", lv2Instantiate(kLv2Instrument, kLv2Variants));
    CHECK(at(at(gone, "error"), "code").asString() == "plugin_not_approved");
    CHECK(at(rig.ok("plugin.instantiate", lv2Instantiate(kLv2Effect, kLv2Variants)), "state").asString() == "done");
}

// Protocol v0 item 21 for LV2: a bundle in a --plugin-dir that the user never approved
// redeclares the approved plugin's URI with a library of its own. The approved
// install's path still decides what code loads.
TEST_CASE("an unapproved LV2 bundle that redeclares an approved plugin loads no code of its own",
          "[engine][plugin][lv2][registry]") {
    live_rig::TempDir elsewhere;
    const std::filesystem::path evil = std::filesystem::weakly_canonical(elsewhere.path()) / "evil.lv2";
    std::filesystem::create_directories(evil);
    const std::filesystem::path built(SIANN_TEST_PLUGIN_LV2);
    std::filesystem::copy_file(built / "siann_test_plugin.so", evil / "evil.so");
    std::filesystem::copy_file(built / "siann_test_plugin.ttl", evil / "siann_test_plugin.ttl");
    {
        std::ofstream manifest(evil / "manifest.ttl");
        manifest << "@prefix lv2: <http://lv2plug.in/ns/lv2core#> .\n"
                    "@prefix rdfs: <http://www.w3.org/2000/01/rdf-schema#> .\n"
                    "<urn:siann:test-plugin> a lv2:Plugin ;\n  lv2:binary <evil.so> ;\n"
                    "  lv2:minorVersion 9 ;\n  lv2:microVersion 0 ;\n  rdfs:seeAlso <siann_test_plugin.ttl> .\n";
    }
    const std::filesystem::path marker = elsewhere.path() / "loaded";
    const ScopedEnvironment environment("SIANN_TEST_PLUGIN_MARKER", marker.string());
    ManualRig rig(true, {std::filesystem::weakly_canonical(elsewhere.path()).string()});
    // Both bundles are registered, each as what its own Turtle says; only the built one is approved.
    int approved = 0;
    int unapproved = 0;
    const Value listed = rig.ok("plugin.registry");
    for (const Value& entry : at(listed, "plugins").asArray()) {
        if (at(entry, "format").asString() == "lv2" && at(entry, "uid").asString() == "urn:siann:test-plugin") {
            (at(entry, "approved").asBool() ? approved : unapproved) += 1;
        }
    }
    CHECK(approved == 1);
    CHECK(unapproved == 1);
    for (const Value& params : {instantiateParams("trk_a", "lv2", SIANN_TEST_PLUGIN_LV2),
                                lv2Instantiate("urn:siann:test-plugin")}) {
        const Value loaded = rig.ok("plugin.instantiate", params);
        REQUIRE(at(loaded, "state").asString() == "done");
    }
    std::ifstream in(marker);
    const std::string ran{std::istreambuf_iterator<char>(in), std::istreambuf_iterator<char>()};
    // (The CLAP test plugin, approved with the rest, writes to the same file.)
    CHECK(ran.find((std::filesystem::weakly_canonical(built) / "siann_test_plugin.so").string() + "\n") !=
          std::string::npos);
    CHECK(ran.find("evil") == std::string::npos);
    // The unapproved bundle by its own path is the registry's answer, as for any install.
    const Value refused = rig.ok("plugin.instantiate", lv2Instantiate("urn:siann:test-plugin", evil.string()));
    CHECK(at(at(refused, "error"), "code").asString() == "plugin_not_approved");
}
#endif

TEST_CASE("on the fake device: getState waits for a block, a render overlaps playback on its own instances",
          "[engine][plugin][render]") {
    Fixture fixture;
    host::FakeAudioDevice::Options deviceOptions;
    deviceOptions.paced = true;
    EngineHostOptions options;
    options.device = std::make_unique<host::FakeAudioDevice>(deviceOptions);
    auto* device = static_cast<host::FakeAudioDevice*>(options.device.get());
    options.deviceId = "fake";
    options.playback.ringFrames = 8'192;
    options.pluginDirs = testPluginDirs();
    EngineHost host(fixture.session, std::move(options));
    protocol::ServerOptions server = serverOptions(host);
    server.jobs.workerThread = true;  // the offline-render thread
    Harness harness(fixture.session, server);
    const protocol::ConnectionId c = harness.authed();
    approveTestPlugins(harness, c);
    host.play();
    const Value loaded = harness.ok(c, "plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    const std::string slotId = at(at(loaded, "result"), "slotId").asString();
    host::PluginInstance* instance = host.playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);
    instance->control().setParameter(parameterIndex(*instance, "watchSave"), 1.0);
    const auto until = [&](const std::function<bool()>& done) {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(20);
        while (!done() && std::chrono::steady_clock::now() < deadline) {
            harness.server.pump();
            host.tick();
            std::this_thread::yield();
        }
        return done();
    };
    REQUIRE(until([&] { return host.playback().plugins().pins(slotId) > 0 && device->callbacks() > 16; }));
    CHECK(host.playback().plugins().blocksComingTold(slotId) == std::optional<bool>{true});

    const std::int64_t position = host.transportState().position;
    const auto state = instance->control().getState();
    CHECK_FALSE(state.empty());
    CHECK(instance->control().getParameter(parameterIndex(*instance, "savedWhileProcessing")) > 0.5);

    const Value started = harness.ok(c, "render.start", Value(Object{{"name", Value("mix")}, {"frames", Value("96000")}}));
    const std::string jobId = at(started, "jobId").asString();
    REQUIRE(until([&] {
        const Value status = harness.ok(c, "job.status", Value(Object{{"jobId", Value(jobId)}}));
        return at(status, "state").asString() == "done";
    }));
    CHECK(until([&] { return host.transportState().position > position; }));
    CHECK(instance->control().getParameter(parameterIndex(*instance, "concurrentProcess")) * 4.0 == Approx(1.0));
    CHECK(host.status().playing);
    host.shutdown();
    CHECK(host.playback().plugins().blocksComingTold(slotId) == std::optional<bool>{false});
}

// ---- plugin.set_parameter (m4-crash-recovery; spec, Protocol v0 item 20) ----

namespace {

// The id plugin.set_parameter takes: what the instance's parameter list reports.
std::string parameterId(host::PluginInstance& instance, const std::string& name) {
    return instance.control().parameters()[static_cast<std::size_t>(parameterIndex(instance, name))].id;
}

Value setParameterParams(const std::string& slotId, const std::string& paramId, double value) {
    return Value(Object{{"slotId", Value(slotId)}, {"paramId", Value(paramId)}, {"value", Value(value)}});
}

}  // namespace

TEST_CASE("plugin.set_parameter reaches a CLAP slot as an event of the next block", "[engine][plugin][param]") {
    ManualRig rig;
    rig.host->play();
    const std::string slotId =
        at(at(rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP)), "result"),
           "slotId")
            .asString();
    rig.pump(4);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);
    const int gain = parameterIndex(*instance, "gain");
    const double before = instance->control().getParameter(gain);
    REQUIRE(before != Approx(0.25));
    const std::size_t revisions = rig.fixture.session.history().revisions().size();

    const Value result = rig.ok("plugin.set_parameter", setParameterParams(slotId, parameterId(*instance, "gain"), 0.25));
    CHECK(at(result, "slotId").asString() == slotId);
    // Through the dispatcher and the audio thread, not a main-thread call.
    CHECK(instance->control().getParameter(gain) == Approx(before));
    rig.host->tick();  // the dispatcher hands it to paramInbox
    CHECK(instance->control().getParameter(gain) == Approx(before));
    rig.device->pump(1);  // the block that carries the event
    CHECK(instance->control().getParameter(gain) == Approx(0.25));
    CHECK(rig.fixture.session.history().revisions().size() == revisions);  // not journaled

    // The instance is pinned: an unrelated structural edit keeps the value.
    rig.ok("command.execute", Value(Object{{"commands", Value(json::Array{Value(Object{{"op", Value("track.add")},
                                                                                       {"trackId", Value("trk_c")},
                                                                                       {"name", Value("C")},
                                                                                       {"channels", Value(2)}})})}}));
    rig.pump(8);
    CHECK(rig.host->playback().plugins().instance(slotId) == instance);
    CHECK(instance->control().getParameter(gain) == Approx(0.25));
}

TEST_CASE("plugin.set_parameter answers not_found and plugin_missing", "[engine][plugin][param]") {
    ManualRig rig;
    const std::string slotId =
        at(at(rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP)), "result"),
           "slotId")
            .asString();
    rig.pump(2);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);
    const std::string gain = parameterId(*instance, "gain");
    const auto codeOf = [&](const Value& params) {
        return errorCode(rig.harness->call(rig.connection, "plugin.set_parameter", params));
    };
    CHECK(codeOf(setParameterParams("slt_9", gain, 0.5)) == "not_found");
    CHECK(codeOf(setParameterParams(slotId, "4242424", 0.5)) == "not_found");
    CHECK(codeOf(setParameterParams(slotId, "gain", 0.5)) == "not_found");  // a name is not an id

    rig.fixture.exec(R"({"op":"plugin.insert","trackId":"trk_b","index":0,"slotId":"slt_gone",
        "descriptor":{"format":"clap","uid":"org.siann.gone","path":"/nowhere/gone.clap"},
        "stateBlob":"sha256:)" + std::string(64, 'c') + R"("})");
    rig.host->auditionPort()->mainCommitted();
    rig.pump(4);
    CHECK(codeOf(setParameterParams("slt_gone", gain, 0.5)) == "plugin_missing");
    CHECK(rig.host->playback().dispatcher().pendingCount() == 0);
}

#if defined(SIANN_ENGINE_WITH_JUCE) && defined(SIANN_TEST_PLUGIN_VST3)
TEST_CASE("plugin.set_parameter sets a VST3 slot on the main thread", "[engine][plugin][param][juce]") {
    ManualRig rig;
    rig.host->play();
    const Value loaded = rig.ok("plugin.instantiate", instantiateParams("trk_a", "vst3", SIANN_TEST_PLUGIN_VST3));
    REQUIRE(at(loaded, "state").asString() == "done");
    const std::string slotId = at(at(loaded, "result"), "slotId").asString();
    rig.pump(4);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);
    const int gain = parameterIndex(*instance, "gain");
    REQUIRE(instance->control().getParameter(gain) != Approx(0.25));
    rig.ok("plugin.set_parameter", setParameterParams(slotId, parameterId(*instance, "gain"), 0.25));
    // No block pumped and nothing for the dispatcher: setParameter on this thread.
    CHECK(instance->control().getParameter(gain) == Approx(0.25).margin(1e-6));
    CHECK(rig.host->playback().dispatcher().pendingCount() == 0);
}
#endif

// ---- midiOutputSysex (m4-juce-formats; ADR-0018, Amendment 3; Protocol v0 item 18) ----

namespace {

// siann_test_plugin's "midiSysex", set through plugin.set_parameter while it plays:
// engine.status reports one sysex a block beside an unmoved midiOutputOverflows.
void checkSysexReported(const std::string& format, const std::string& path) {
    ManualRig rig;
    rig.host->play();
    const Value loaded = rig.ok("plugin.instantiate", instantiateParams("trk_a", format, path));
    REQUIRE(at(loaded, "state").asString() == "done");
    const std::string slotId = at(at(loaded, "result"), "slotId").asString();
    rig.pump(4);
    host::PluginInstance* instance = rig.host->playback().plugins().instance(slotId);
    REQUIRE(instance != nullptr);
    const Value quiet = rig.ok("engine.status");
    CHECK(at(*rig.plugin(quiet, slotId), "midiOutputSysex").asString() == "0");

    rig.ok("plugin.set_parameter", setParameterParams(slotId, parameterId(*instance, "midiSysex"), 1.0));
    rig.pump(8);
    const Value status = rig.ok("engine.status");
    const Value* entry = rig.plugin(status, slotId);
    REQUIRE(entry != nullptr);
    const std::uint64_t sysex = std::stoull(at(*entry, "midiOutputSysex").asString());
    CHECK(sysex >= 7);
    CHECK(sysex <= 8);
    CHECK(at(*entry, "midiOutputOverflows").asString() == "0");
    rig.pump(4);
    CHECK(std::stoull(at(*rig.plugin(rig.ok("engine.status"), slotId), "midiOutputSysex").asString()) == sysex + 4);
}

}  // namespace

TEST_CASE("engine.status counts a CLAP plugin's sysex output beside its overflows", "[engine][plugin][midi]") {
    checkSysexReported("clap", SIANN_TEST_PLUGIN_CLAP);
}

#if defined(SIANN_ENGINE_WITH_JUCE) && defined(SIANN_TEST_PLUGIN_VST3)
TEST_CASE("engine.status counts a VST3's sysex output beside its overflows", "[engine][plugin][midi][juce]") {
    checkSysexReported("vst3", SIANN_TEST_PLUGIN_VST3);
}
#endif

// ---- the plugin registry (m5-plugin-registry; Protocol v0 item 21) ----------------

TEST_CASE("plugin.registry lists the scanned build plugins unapproved and unprobed", "[engine][plugin][registry]") {
    ManualRig rig(false);
    const Value listed = rig.ok("plugin.registry");
    for (const auto& [format, path] : testPlugins()) {
        INFO(path);
        const Value* entry = registryEntry(listed, path);
        REQUIRE(entry != nullptr);
        CHECK(at(*entry, "format").asString() == format);
        if (format == "lv2") {
            // An LV2 plugin's URI is read from its bundle's Turtle, which runs no code.
            CHECK(at(*entry, "uid").asString() == "urn:siann:test-plugin");
        } else {
            CHECK(at(*entry, "uid").kind() == Value::Kind::null);
        }
        CHECK_FALSE(at(*entry, "approved").asBool());
        CHECK_FALSE(at(*entry, "name").asString().empty());
    }
    // Nothing is written before an approval.
    CHECK_FALSE(std::filesystem::exists(rig.registryFile()));
}

TEST_CASE("plugin.approve probes the install and plugin.instantiate needs it approved", "[engine][plugin][registry]") {
    ManualRig rig(false);
    const Value before = rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    CHECK(at(before, "state").asString() == "failed");
    CHECK(at(at(before, "error"), "code").asString() == "plugin_not_approved");
    CHECK(rig.fixture.doc().pluginSlot("slt_1") == nullptr);

    const Value approved = rig.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
    CHECK(at(approved, "uid").asString() == "org.siann.test-plugin");
    CHECK(at(approved, "name").asString() == "SIANN Test Plugin");
    CHECK(at(approved, "approved").asBool());
    const Value after = rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    REQUIRE(at(after, "state").asString() == "done");
    CHECK(at(at(at(after, "result"), "descriptor"), "uid").asString() == "org.siann.test-plugin");

    // By uid alone: its one approved install.
    const Value byUid = rig.ok("plugin.instantiate",
                               Value(Object{{"trackId", Value("trk_b")},
                                            {"index", Value(0)},
                                            {"descriptor", Value(Object{{"format", Value("clap")},
                                                                        {"uid", Value("org.siann.test-plugin")}})}}));
    CHECK(at(byUid, "state").asString() == "done");
    const Value unknown = rig.ok("plugin.instantiate",
                                 Value(Object{{"trackId", Value("trk_b")},
                                              {"index", Value(0)},
                                              {"descriptor", Value(Object{{"format", Value("clap")},
                                                                          {"uid", Value("org.example.unknown")}})}}));
    CHECK(at(at(unknown, "error"), "code").asString() == "plugin_not_registered");

    // Withdrawn: takes effect at the next instantiate, no probe needed.
    const Value withdrawn = rig.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP, false));
    CHECK_FALSE(at(withdrawn, "approved").asBool());
    CHECK(at(withdrawn, "uid").asString() == "org.siann.test-plugin");
    const Value again = rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    CHECK(at(at(again, "error"), "code").asString() == "plugin_not_approved");
}

TEST_CASE("plugin.instantiate on an unregistered path never opens it", "[engine][plugin][registry]") {
    ManualRig rig;
    live_rig::TempDir elsewhere;
    const std::filesystem::path original(SIANN_TEST_PLUGIN_CLAP);
    const std::filesystem::path copy = elsewhere.path() / original.filename();
    std::filesystem::copy(original, copy, std::filesystem::copy_options::recursive);
    const Value failed = rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", copy.string()));
    CHECK(at(failed, "state").asString() == "failed");
    CHECK(at(at(failed, "error"), "code").asString() == "plugin_not_registered");
    CHECK(at(at(failed, "error"), "message").asString().find("unregistered_path") != std::string::npos);
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve", approveParams("clap", copy.string()))) ==
          "plugin_not_registered");
}

TEST_CASE("a scanned directory that holds the bundle registers nothing inside it", "[engine][plugin][registry]") {
    // --plugin-dir names the bundle's parent (D:\music beside D:\music\Song.siann),
    // and a downloaded bundle ships a plugin library.
    Fixture fixture;
    const std::filesystem::path original(SIANN_TEST_PLUGIN_CLAP);
    const std::filesystem::path inside = fixture.bundle() / "plugins" / original.filename();
    const std::filesystem::path beside = fixture.dir.path() / "beside" / original.filename();
    for (const std::filesystem::path& copy : {inside, beside}) {
        std::filesystem::create_directories(copy.parent_path());
        std::filesystem::copy(original, copy, std::filesystem::copy_options::recursive);
    }
    std::vector<std::string> diagnostics;
    EngineHostOptions options;
    options.playback = live_rig::testOptions();
    options.pluginDirs = {fixture.dir.path().string()};
    options.diagnostic = [&](const std::string& line) { diagnostics.push_back(line); };
    auto host = std::make_unique<EngineHost>(fixture.session, std::move(options));
    Harness harness(fixture.session, serverOptions(*host));
    const protocol::ConnectionId c = harness.authed();

    const Value listed = harness.ok(c, "plugin.registry");
    CHECK(registryEntry(listed, beside.string()) != nullptr);  // the scan did reach the directory
    CHECK(registryEntry(listed, inside.string()) == nullptr);
    bool said = false;
    for (const std::string& line : diagnostics) {
        said = said || line.find("inside_bundle") != std::string::npos;
    }
    CHECK(said);
    CHECK(errorCode(harness.call(c, "plugin.approve", approveParams("clap", inside.string()))) ==
          "plugin_not_registered");
    host->shutdown();
}

TEST_CASE("an approved install inside the bundle session.open rebinds to is never opened", "[engine][plugin][registry]") {
    // Approved while another session is served, then the user opens the bundle
    // that holds it: the refusal reads the bound session's bundle, not the first.
    Fixture first;
    Fixture other;
    const std::filesystem::path original(SIANN_TEST_PLUGIN_CLAP);
    const std::filesystem::path inside = other.bundle() / "plugins" / original.filename();
    std::filesystem::create_directories(inside.parent_path());
    std::filesystem::copy(original, inside, std::filesystem::copy_options::recursive);
    EngineHostOptions options;
    options.playback = live_rig::testOptions();
    options.pluginDirs = {inside.parent_path().string()};
    auto host = std::make_unique<EngineHost>(first.session, std::move(options));
    const protocol::PluginRegistryEntry approved = host->approve("clap", inside.string(), true);
    REQUIRE(approved.approved);
    REQUIRE(approved.uid == std::optional<std::string>{"org.siann.test-plugin"});

    protocol::PluginInstantiateRequest byPath;
    byPath.slotId = "slt_1";
    byPath.trackId = "trk_a";
    byPath.descriptor.format = "clap";
    byPath.descriptor.path = inside.string();
    protocol::PluginInstantiateRequest byUid = byPath;
    byUid.descriptor.path.clear();
    byUid.descriptor.uid = "org.siann.test-plugin";
    CHECK(host->instantiate(byUid).descriptor.uid == "org.siann.test-plugin");  // outside the first bundle

    host->rebind(other.session);
    const auto refusedCode = [](auto call) {
        try {
            call();
        } catch (const protocol::PluginPortError& error) {
            CHECK(std::string(error.what()).find("inside_bundle") != std::string::npos);
            return error.code();
        }
        return std::string("opened");
    };
    CHECK(refusedCode([&] { host->instantiate(byUid); }) == "plugin_not_registered");
    CHECK(refusedCode([&] { host->instantiate(byPath); }) == "plugin_not_registered");
    CHECK(refusedCode([&] { host->approve("clap", inside.string(), true); }) == "plugin_not_registered");
    host->shutdown();
}

TEST_CASE("a registered file that is not a plugin stays unapproved when its probe fails", "[engine][plugin][registry]") {
    live_rig::TempDir plugins;
    std::ofstream(plugins.path() / "broken.clap") << "not a library";
    ManualRig rig(false, {plugins.path().string()});
    const std::string broken = (plugins.path() / "broken.clap").string();
    REQUIRE(registryEntry(rig.ok("plugin.registry"), broken) != nullptr);
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve", approveParams("clap", broken))) ==
          "plugin_load_failed");
    const Value after = rig.ok("plugin.registry");
    const Value* entry = registryEntry(after, broken);
    REQUIRE(entry != nullptr);
    CHECK_FALSE(at(*entry, "approved").asBool());
    CHECK(at(*entry, "uid").kind() == Value::Kind::null);
}

TEST_CASE("the registry file keeps approvals for the next engine host", "[engine][plugin][registry]") {
    Fixture fixture;
    const std::filesystem::path file = fixture.dir.path() / "plugin-registry.json";
    const auto makeHost = [&] {
        EngineHostOptions options;
        options.playback = live_rig::testOptions();
        options.pluginDirs = testPluginDirs();
        options.pluginRegistryFile = file;
        return std::make_unique<EngineHost>(fixture.session, std::move(options));
    };
    {
        auto host = makeHost();
        Harness harness(fixture.session, serverOptions(*host));
        const protocol::ConnectionId c = harness.authed();
        harness.ok(c, "plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
        host->shutdown();
    }
    REQUIRE(std::filesystem::exists(file));
    const Value saved = json::parse(io::readFile(file));
    CHECK(at(saved, "schema").asString() == "siann.plugin_registry.v0");
    const Value* kept = registryEntry(saved, SIANN_TEST_PLUGIN_CLAP);
    REQUIRE(kept != nullptr);
    CHECK(at(*kept, "approved").asBool());
    CHECK(at(*kept, "uid").asString() == "org.siann.test-plugin");

    auto host = makeHost();
    Harness harness(fixture.session, serverOptions(*host));
    const protocol::ConnectionId c = harness.authed();
    const Value listed = harness.ok(c, "plugin.registry");
    const Value* entry = registryEntry(listed, SIANN_TEST_PLUGIN_CLAP);
    REQUIRE(entry != nullptr);
    CHECK(at(*entry, "approved").asBool());
    CHECK(at(*entry, "uid").asString() == "org.siann.test-plugin");
    const Value loaded = harness.ok(c, "plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    CHECK(at(loaded, "state").asString() == "done");
    host->shutdown();
}

TEST_CASE("a malformed registry file is one diagnostic and an empty registry", "[engine][plugin][registry]") {
    for (const std::string& text : {std::string("{not json"), std::string(R"({"schema":"other","plugins":[]})"),
                                   std::string(R"({"schema":"siann.plugin_registry.v0","plugins":[{"format":7}]})")}) {
        INFO(text);
        Fixture fixture;
        const std::filesystem::path file = fixture.dir.path() / "plugin-registry.json";
        io::writeFileAtomic(file, text);
        std::vector<std::string> diagnostics;
        EngineHostOptions options;
        options.playback = live_rig::testOptions();
        options.pluginDirs = testPluginDirs();
        options.pluginRegistryFile = file;
        options.diagnostic = [&](const std::string& line) { diagnostics.push_back(line); };
        auto host = std::make_unique<EngineHost>(fixture.session, std::move(options));
        Harness harness(fixture.session, serverOptions(*host));
        const protocol::ConnectionId c = harness.authed();
        std::size_t registryLines = 0;
        for (const std::string& line : diagnostics) {
            registryLines += line.find("plugin registry") != std::string::npos ? 1 : 0;
        }
        CHECK(registryLines == 1);
        const Value listed = harness.ok(c, "plugin.registry");
        const Value* entry = registryEntry(listed, SIANN_TEST_PLUGIN_CLAP);
        REQUIRE(entry != nullptr);  // scanned all the same
        CHECK_FALSE(at(*entry, "approved").asBool());
        host->shutdown();
    }
}

TEST_CASE("a library holding several plugins is approved as the plugin plugin.approve names",
          "[engine][plugin][registry]") {
    // The follow-up of PR #70: approval took the first plugin the probe listed.
    const ScopedEnvironment twin("SIANN_TEST_PLUGIN_TWIN", "1");
    ManualRig rig(false);
    const std::string library = SIANN_TEST_PLUGIN_CLAP;
    const std::string twinUid = "org.siann.test-plugin-twin";

    // No uid: ambiguous, refused, and nothing recorded.
    const Value ambiguous = rig.harness->call(rig.connection, "plugin.approve", approveParams("clap", library));
    CHECK(errorCode(ambiguous) == "invalid_params");
    const std::string said = at(at(ambiguous, "error"), "message").asString();
    CHECK(said.find("org.siann.test-plugin,") != std::string::npos);
    CHECK(said.find(twinUid) != std::string::npos);
    const Value listed = rig.ok("plugin.registry");
    const Value* entry = registryEntry(listed, library);
    REQUIRE(entry != nullptr);
    CHECK_FALSE(at(*entry, "approved").asBool());
    CHECK(at(*entry, "uid").kind() == Value::Kind::null);

    // A uid the library does not hold.
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve",
                                      approveUidParams("clap", library, "org.example.none"))) == "plugin_not_found");
    const Value relisted = rig.ok("plugin.registry");
    const Value* still = registryEntry(relisted, library);
    REQUIRE(still != nullptr);
    CHECK_FALSE(at(*still, "approved").asBool());

    // The second plugin, named.
    const Value approved = rig.ok("plugin.approve", approveUidParams("clap", library, twinUid));
    CHECK(at(approved, "uid").asString() == twinUid);
    CHECK(at(approved, "name").asString() == "SIANN Test Plugin Twin");
    CHECK(at(approved, "approved").asBool());
    const auto byUid = [&](const std::string& uid) {
        return rig.ok("plugin.instantiate",
                      Value(Object{{"trackId", Value("trk_a")},
                                   {"index", Value(0)},
                                   {"descriptor", Value(Object{{"format", Value("clap")}, {"uid", Value(uid)}})}}));
    };
    const Value loaded = byUid(twinUid);
    REQUIRE(at(loaded, "state").asString() == "done");
    CHECK(at(at(at(loaded, "result"), "descriptor"), "uid").asString() == twinUid);
    CHECK(at(at(byUid("org.siann.test-plugin"), "error"), "code").asString() == "plugin_not_registered");

    // Naming the other plugin moves the install to it, probed again.
    const Value moved = rig.ok("plugin.approve", approveUidParams("clap", library, "org.siann.test-plugin"));
    CHECK(at(moved, "uid").asString() == "org.siann.test-plugin");
    CHECK(at(moved, "approved").asBool());
    CHECK(at(at(byUid(twinUid), "error"), "code").asString() == "plugin_not_registered");
}

TEST_CASE("plugin.approve with a uid checks it against a one-plugin library", "[engine][plugin][registry]") {
    ManualRig rig(false);
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve",
                                      approveUidParams("clap", SIANN_TEST_PLUGIN_CLAP, "org.example.none"))) ==
          "plugin_not_found");
    const Value approved = rig.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
    CHECK(at(approved, "uid").asString() == "org.siann.test-plugin");
    const Value again =
        rig.ok("plugin.approve", approveUidParams("clap", SIANN_TEST_PLUGIN_CLAP, "org.siann.test-plugin"));
    CHECK(at(again, "approved").asBool());
    CHECK(errorCode(rig.harness->call(rig.connection, "plugin.approve",
                                      Value(Object{{"format", Value("clap")},
                                                   {"path", Value(std::string(SIANN_TEST_PLUGIN_CLAP))},
                                                   {"approved", Value(true)},
                                                   {"uid", Value(7)}}))) == "invalid_params");
}

TEST_CASE("plugin.registry leaves out installs inside the bundle session.open rebinds to", "[engine][plugin][registry]") {
    // The follow-up of PR #70: the launch-time filter read the launch bundle only.
    Fixture first;
    Fixture other;
    const std::filesystem::path original(SIANN_TEST_PLUGIN_CLAP);
    const std::filesystem::path inside = other.bundle() / "plugins" / original.filename();
    std::filesystem::create_directories(inside.parent_path());
    std::filesystem::copy(original, inside, std::filesystem::copy_options::recursive);
    EngineHostOptions options;
    options.playback = live_rig::testOptions();
    options.pluginDirs = {inside.parent_path().string()};
    auto host = std::make_unique<EngineHost>(first.session, std::move(options));
    const auto lists = [&] {
        for (const protocol::PluginRegistryEntry& entry : host->registry()) {
            if (host::PluginRegistry::samePath(entry.path, inside.string())) {
                return true;
            }
        }
        return false;
    };
    CHECK(lists());  // outside the first bundle
    host->rebind(other.session);
    CHECK_FALSE(lists());
    host->rebind(first.session);
    CHECK(lists());
    host->shutdown();
}

// ---- render.bounce over the real host (m6c-bounce; spec, "Graph ownership", Bounce) ----

TEST_CASE("render.bounce with a CLAP plugin on a track and on the master equals render.start's file, and the "
          "device runs again with the transport stopped",
          "[engine][plugin][bounce]") {
    ManualRig rig;
    rig.ok("plugin.instantiate", instantiateParams("trk_a", "clap", SIANN_TEST_PLUGIN_CLAP));
    rig.ok("plugin.instantiate",
           Value(Object{{"master", Value(true)},
                        {"index", Value(0)},
                        {"descriptor", Value(Object{{"format", Value("clap")}, {"path", Value(SIANN_TEST_PLUGIN_CLAP)}})}}));
    rig.pump(8);
    rig.host->play();
    rig.pump(24);
    REQUIRE(rig.host->status().playing);
    const auto jobDone = [&](const std::string& jobId) {
        rig.harness->server.runJobs();
        rig.harness->server.pump();
        const Value status = rig.ok("job.status", Value(Object{{"jobId", Value(jobId)}}));
        INFO(protocol::testing::canonical(status));
        REQUIRE(at(status, "state").asString() == "done");
        return at(status, "result");
    };
    const Value range(Object{{"name", Value("mix")}, {"frames", Value("30000")}});
    const Value bounced = jobDone(at(rig.ok("render.bounce", range), "jobId").asString());
    const Value& output = at(bounced, "outputs").asArray().at(0);
    const model::Media* media = rig.fixture.doc().media(at(output, "mediaId").asString());
    REQUIRE(media != nullptr);
    const media::AudioBuffer fromBounce =
        media::decodeWav(io::readFile(session::mediaPath(rig.fixture.bundle(), media->contentHash)));

    (void)jobDone(at(rig.ok("render.start", range), "jobId").asString());
    const media::AudioBuffer fromRender = media::decodeWav(io::readFile(rig.fixture.bundle() / "renders" / "mix.wav"));
    CHECK(fromBounce.info.frames == 30'000);
    CHECK(fromBounce.samples == fromRender.samples);
    bool sound = false;
    for (const float s : fromBounce.samples) {
        sound = sound || s != 0.0f;
    }
    CHECK(sound);

    // Afterwards: the device runs (a manual device that is stopped throws on a
    // pump), the transport is stopped.
    CHECK_FALSE(rig.host->status().playing);
    rig.pump(4);
    CHECK_FALSE(rig.host->status().playing);
    CHECK(rig.host->playback().driver().state() == realtime::DriverState::realtime);
}

// A head whose graph cannot be built (spec, "Graph ownership", Bounce, item 5): the
// job fails with the EngineError code, the device runs again, and the older graph
// is never rendered as the head's.
TEST_CASE("render.bounce of a head with missing media ends failed with media_missing, commits nothing and leaves "
          "the device running",
          "[engine][bounce][media_missing]") {
    ManualRig rig(false);
    rig.pump(8);
    rig.host->play();
    rig.pump(8);
    REQUIRE(rig.host->status().playing);
    rig.fixture.importWav("med_x", 2, 30'000);
    const std::filesystem::path file =
        session::mediaPath(rig.fixture.bundle(), rig.fixture.doc().media("med_x")->contentHash);
    const std::string bytes = io::readFile(file);
    rig.pump(2);
    std::filesystem::remove(file);
    rig.harness->commit(rig.connection, {json::parse(live_rig::place("clp_x", "trk_a", "med_x", 2'000, 0, 20'000))});
    const std::string head = rig.fixture.session.history().head().envelope.id;
    const std::size_t mediaCount = rig.fixture.doc().allMedia().size();

    const Value range(Object{{"name", Value("mix")}, {"frames", Value("20000")}});
    const auto finished = [&](const std::string& method) {
        const std::string jobId = at(rig.ok(method, range), "jobId").asString();
        rig.harness->server.runJobs();
        rig.harness->server.pump();
        return rig.ok("job.status", Value(Object{{"jobId", Value(jobId)}}));
    };
    const auto failsAndGivesBack = [&] {
        const Value status = finished("render.bounce");
        INFO(protocol::testing::canonical(status));
        REQUIRE(at(status, "state").asString() == "failed");
        CHECK(at(at(status, "error"), "code").asString() == "media_missing");
        CHECK(rig.fixture.session.history().head().envelope.id == head);
        CHECK(rig.fixture.doc().allMedia().size() == mediaCount);
        // The device runs (a stopped manual device throws on a pump) and was never
        // taken for lost; the transport is stopped, as after any bounce.
        rig.pump(4);
        CHECK(rig.host->playback().driver().state() == realtime::DriverState::realtime);
        CHECK_FALSE(rig.host->playback().bouncing());
        CHECK_FALSE(rig.host->status().deviceError.has_value());
        CHECK_FALSE(rig.host->status().playing);
    };

    SECTION("the commit still waits for its compile") {
        failsAndGivesBack();
        failsAndGivesBack();  // and again, now that the compile has failed once
    }
    SECTION("the host's tick already failed to compile it: the older graph is not bounced as the head's") {
        rig.pump(2);
        bool said = false;
        for (const std::string& line : rig.diagnostics) {
            said = said || line.find("media_missing") != std::string::npos;
        }
        REQUIRE(said);
        failsAndGivesBack();
    }

    // With the file back, the bounce is the head's: it equals render.start's file.
    io::writeFileAtomic(file, bytes);
    const Value done = finished("render.bounce");
    INFO(protocol::testing::canonical(done));
    REQUIRE(at(done, "state").asString() == "done");
    CHECK(at(at(done, "result"), "sourceRevision").asString() == head);
    const model::Media* media =
        rig.fixture.doc().media(at(at(at(done, "result"), "outputs").asArray().at(0), "mediaId").asString());
    REQUIRE(media != nullptr);
    const media::AudioBuffer fromBounce =
        media::decodeWav(io::readFile(session::mediaPath(rig.fixture.bundle(), media->contentHash)));
    REQUIRE(at(finished("render.start"), "state").asString() == "done");
    const media::AudioBuffer fromRender = media::decodeWav(io::readFile(rig.fixture.bundle() / "renders" / "mix.wav"));
    CHECK(fromBounce.samples == fromRender.samples);
}
