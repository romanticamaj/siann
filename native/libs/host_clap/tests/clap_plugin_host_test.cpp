// CLAP hosting tests. siann_test_plugin, built here, is a known delay, so latency
// reporting is checked against audio, not only against a number. These run in every
// preset: this is the host of the headless target too. Test names start with
// "clap host:" so `ctest -R "clap host"` selects them.

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <system_error>
#include <thread>
#include <vector>

#if defined(_WIN32)
#include <windows.h>
#endif

#include <clap/clap.h>

#include <catch2/generators/catch_generators.hpp>

#include "clap_library.hpp"
#include "hosting_checks.hpp"
#include "siann/host/clap_plugin_host.hpp"

using namespace siann;
using namespace siann::hosting_test;
using Catch::Approx;

namespace {

constexpr const char* testPluginUid = "org.siann.test-plugin";

Pump pumpOf(host::ClapPluginHost& host) {
    return [&host](const std::function<bool()>& predicate) {
        const auto deadline = std::chrono::steady_clock::now() + eventTimeout;
        for (;;) {
            host.runMainThreadCallbacks();
            if (predicate()) {
                return true;
            }
            if (std::chrono::steady_clock::now() >= deadline) {
                return false;
            }
            std::this_thread::yield();
        }
    };
}

host::PluginDescriptor testPlugin(host::ClapPluginHost& host) {
    const auto descriptors = host.scanPath(SIANN_TEST_PLUGIN_CLAP);
    REQUIRE(descriptors.size() == 1);
    return descriptors.front();
}

std::unique_ptr<host::PluginInstance> loadTestPlugin(host::ClapPluginHost& host) {
    return host.instantiate(testPlugin(host), sampleRate, blockFrames);
}

// A copy of the test plugin in a directory of its own, a second install.
std::filesystem::path installCopy(const std::string& directoryName) {
    const auto directory = std::filesystem::temp_directory_path() / directoryName;
    std::error_code ignored;
    std::filesystem::remove_all(directory, ignored);  // an earlier run's copy
    std::filesystem::create_directories(directory);
    const std::filesystem::path original(SIANN_TEST_PLUGIN_CLAP);
    const auto copy = directory / original.filename();
    std::filesystem::copy(original, copy, std::filesystem::copy_options::recursive);
    return copy;
}

// The directory the loaded code really came from, which the plugin puts in a
// parameter's name.
std::string loadedFrom(host::PluginInstance& instance) {
    for (const auto& parameter : instance.control().parameters()) {
        if (parameter.name.rfind("home:", 0) == 0) {
            return parameter.name.substr(5);
        }
    }
    FAIL("the plugin has no home parameter");
    return {};
}

template <typename Call>
void requireError(const std::string& code, Call call) {
    try {
        call();
        FAIL("this must throw " << code);
    } catch (const host::PluginError& error) {
        CHECK(error.code() == code);
    }
}

// The next event of a kind from the sink, while the host is pumped. With a
// parameter, only an edit of that one: the plugin also reports "concurrentProcess"
// as an edit of its own.
std::optional<host::PluginEvent> nextEvent(const Pump& pump, rt::MpscQueue<host::PluginEvent>& events,
                                           host::PluginEvent::Kind kind, int parameter = -1) {
    std::optional<host::PluginEvent> found;
    pump([&] {
        host::PluginEvent event;
        while (!found && events.pop(event)) {
            if (event.kind == kind && (parameter < 0 || event.parameterIndex == parameter)) {
                found = event;
            }
        }
        return found.has_value();
    });
    return found;
}

}  // namespace

TEST_CASE("clap host: the test plugin is found by path", "[clap][plugin]") {
#if defined(_WIN32)
    // Windows answers a bad image with a modal error box nobody can click in a
    // headless engine. Git Bash and MSYS hand their children a mode that hides the
    // box, so a shell run proves nothing: start from the default, as the shell's
    // spawn of the engine does.
    SetErrorMode(0);
#endif
    host::ClapPluginHost host;
    const auto descriptors = host.scanPath(SIANN_TEST_PLUGIN_CLAP);
    REQUIRE(descriptors.size() == 1);
    const auto& plugin = descriptors.front();
    CHECK(plugin.format == "clap");
    CHECK(plugin.name == "SIANN Test Plugin");
    CHECK(plugin.vendor == "SIANN");
    CHECK(plugin.version == "1.0.0");
    CHECK(plugin.uid == testPluginUid);
    CHECK(plugin.path == SIANN_TEST_PLUGIN_CLAP);
    CHECK_FALSE(plugin.hasEditor);

    requireError("plugin_not_found", [&] { host.scanPath(std::string(SIANN_TEST_PLUGIN_CLAP) + ".missing"); });

    const auto path = std::filesystem::temp_directory_path() / "siann-not-a-plugin.clap";
    std::ofstream(path, std::ios::binary).close();
    REQUIRE(std::filesystem::exists(path));
    requireError("plugin_load_failed", [&] { host.scanPath(path.string()); });
    std::filesystem::remove(path);

    const auto wrongKind = std::filesystem::temp_directory_path() / "siann-not-a-clap.txt";
    std::ofstream(wrongKind, std::ios::binary).close();
    requireError("plugin_load_failed", [&] { host.scanPath(wrongKind.string()); });
    std::filesystem::remove(wrongKind);
}

TEST_CASE("clap host: scan lists CLAP_PATH without loading anything", "[clap][plugin]") {
    const auto copy = installCopy("siann-clap-host-scan");
    const auto nested = copy.parent_path() / "vendor";
    std::filesystem::create_directories(nested);
    std::filesystem::copy(copy, nested / "nested.clap", std::filesystem::copy_options::recursive);
    std::ofstream(copy.parent_path() / "readme.txt").close();

    const ScopedEnvironment path("CLAP_PATH", copy.parent_path().string());
    host::ClapPluginHost host;
    const auto listed = host.scan();
    const auto entry = [&](const std::filesystem::path& file) {
        return std::find_if(listed.begin(), listed.end(), [&](const host::PluginDescriptor& descriptor) {
            return std::filesystem::path(descriptor.path) == file;
        });
    };
    const auto found = entry(copy);
    REQUIRE(found != listed.end());
    CHECK(found->format == "clap");
    CHECK(found->name == copy.stem().string());
    CHECK(found->uid.empty());  // what a probe says, and nothing was probed
    CHECK(found->vendor.empty());
    CHECK(entry(nested / "nested.clap") != listed.end());
    CHECK(entry(copy.parent_path() / "readme.txt") == listed.end());

    // And a listed entry instantiates, probed then.
    auto instance = host.instantiate(*found, sampleRate, blockFrames);
    CHECK(loadedFrom(*instance) == "siann-clap-host-scan");
}

// m5-plugin-registry: the engine's --plugin-dir directories, listed beside the
// standard ones without running the plugin's entry point.
TEST_CASE("clap host: scan lists extra directories without loading anything", "[clap][plugin][registry]") {
    const auto copy = installCopy("siann-clap-host-plugin-dir");
    const auto marker = copy.parent_path().parent_path() / "siann-clap-host-plugin-dir.marker";
    std::error_code ignored;
    std::filesystem::remove(marker, ignored);
    const ScopedEnvironment watch("SIANN_TEST_PLUGIN_MARKER", marker.string());
    host::ClapPluginHost host;
    const auto listed = host.scan({copy.parent_path().string()});
    const auto found = std::find_if(listed.begin(), listed.end(), [&](const host::PluginDescriptor& descriptor) {
        return std::filesystem::path(descriptor.path) == copy;
    });
    REQUIRE(found != listed.end());
    CHECK(found->format == "clap");
    CHECK(found->uid.empty());
    CHECK_FALSE(std::filesystem::exists(marker));
    // Listed once, though named twice.
    const auto twice = host.scan({copy.parent_path().string(), copy.parent_path().string()});
    CHECK(std::count_if(twice.begin(), twice.end(), [&](const host::PluginDescriptor& descriptor) {
              return std::filesystem::path(descriptor.path) == copy;
          }) == 1);
    // The marker works: a probe runs the entry point.
    (void)host.scanPath(copy.string());
    CHECK(std::filesystem::exists(marker));
}

TEST_CASE("clap host: two installs of one plugin each load their own file", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto copy = installCopy("siann-clap-host-second");
    const auto original = testPlugin(host);
    const auto second = host.scanPath(copy.string()).front();
    REQUIRE(original.uid == second.uid);
    REQUIRE(original.path != second.path);
    const auto first = host.instantiate(original, sampleRate, blockFrames);
    const auto other = host.instantiate(second, sampleRate, blockFrames);
    CHECK(loadedFrom(*first) != "siann-clap-host-second");
    CHECK(loadedFrom(*other) == "siann-clap-host-second");

    // Without a path, two known installs must not be picked from.
    auto unplaced = original;
    unplaced.path.clear();
    requireError("plugin_not_found", [&] { host.instantiate(unplaced, sampleRate, blockFrames); });
}

TEST_CASE("clap host: a descriptor names its plugin or fails", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto unplaced = testPlugin(host);
    unplaced.path.clear();
    CHECK(host.instantiate(unplaced, sampleRate, blockFrames) != nullptr);

    auto gone = testPlugin(host);
    gone.path += ".gone";
    requireError("plugin_not_found", [&] { host.instantiate(gone, sampleRate, blockFrames); });

    auto other = testPlugin(host);
    other.uid = "org.siann.another-plugin";
    requireError("plugin_not_found", [&] { host.instantiate(other, sampleRate, blockFrames); });

    requireError("plugin_not_found", [&] { host.instantiate({}, sampleRate, blockFrames); });
}

// macOS keeps the code inside a bundle; the layout is checked everywhere.
TEST_CASE("clap host: a bundle resolves to its executable", "[clap][plugin]") {
    const auto directory = std::filesystem::temp_directory_path() / "siann-clap-bundle";
    std::error_code ignored;
    std::filesystem::remove_all(directory, ignored);
    const auto bundle = directory / "Some Plugin.clap";
    const auto code = bundle / "Contents" / "MacOS";
    std::filesystem::create_directories(code);
    CHECK(host::clapExecutablePath(directory / "plain.clap") == directory / "plain.clap");
    requireError("plugin_load_failed", [&] { host::clapExecutablePath(bundle); });

    std::ofstream(code / "other-name").close();
    CHECK(host::clapExecutablePath(bundle) == code / "other-name");  // the only file there
    std::ofstream(code / "Some Plugin").close();
    CHECK(host::clapExecutablePath(bundle) == code / "Some Plugin");  // named after the bundle
}

TEST_CASE("clap host: instantiate on the main thread, process on the audio thread", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);

    const auto capabilities = instance->capabilities();
    CHECK(capabilities.sampleAccurateParameters);
    CHECK_FALSE(capabilities.editor);
    CHECK(capabilities.variableLatency);
    CHECK_FALSE(capabilities.midiInput);
    CHECK_FALSE(capabilities.midiOutput);
    CHECK_FALSE(capabilities.sidechain);
    CHECK(instance->latencyFrames() == 64);
    CHECK(instance->tailFrames() == 0);

    const auto measured = measureDelay(*instance);
    CHECK(measured.frames == 64);
    CHECK(measured.peak == Approx(1.0f));
    CHECK(measured.allocations == 0);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "wrongThread")) < 0.5);
}

TEST_CASE("clap host: capabilities come from the plugin's ports", "[clap][plugin]") {
    host::ClapPluginHost host;
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechain");
    auto instance = loadTestPlugin(host);
    const auto capabilities = instance->capabilities();
    CHECK(capabilities.midiInput);
    CHECK(capabilities.midiOutput);
    CHECK(capabilities.sidechain);
    CHECK(measureDelay(*instance).frames == 64);  // the sidechain port gets silence
}

// m6c-sidechain (spec, "siann-host"): the key reaches the plugin's second input
// port, by port. The sidechain layouts output main minus key, delayed by 64.
namespace {

constexpr int keyLatency = 64;

// The output sample `frame` of a plugin that delays (main - key) by keyLatency.
float delayed(const std::vector<float>& signal, std::size_t frame) {
    return frame < static_cast<std::size_t>(keyLatency) ? 0.0f : signal[frame - keyLatency];
}

bool silent(const KeyedRun& run) {
    for (const auto& channel : run.output) {
        for (const float sample : channel) {
            if (sample != 0.0f) {
                return false;
            }
        }
    }
    return true;
}

}  // namespace

TEST_CASE("clap host: a key equal to the main input nulls the sidechain layout after its latency",
          "[clap][plugin][sidechain]") {
    host::ClapPluginHost host;
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechain");
    auto instance = loadTestPlugin(host);
    CHECK(instance->sidechainChannels() == 2);
    const std::vector<std::vector<float>> main{keyedNoise(1), keyedNoise(2)};
    const KeyedRun same = runKeyed(*instance, main, main);
    CHECK(silent(same));
    CHECK(same.allocations == 0);

    // Half the main input as the key leaves half, delayed: the key is subtracted.
    std::vector<std::vector<float>> half = main;
    for (auto& channel : half) {
        for (float& sample : channel) {
            sample *= 0.5f;
        }
    }
    auto again = loadTestPlugin(host);
    const KeyedRun rest = runKeyed(*again, main, half);
    bool halved = true;
    for (std::size_t c = 0; c < 2; ++c) {
        for (std::size_t i = 0; i < rest.output[c].size(); ++i) {
            halved = halved && rest.output[c][i] == delayed(main[c], i) - delayed(half[c], i);
        }
    }
    CHECK(halved);
    CHECK(rest.allocations == 0);
}

TEST_CASE("clap host: without a key the sidechain port gets silence and the main input passes",
          "[clap][plugin][sidechain]") {
    host::ClapPluginHost host;
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechain");
    auto instance = loadTestPlugin(host);
    const std::vector<std::vector<float>> main{keyedNoise(3), keyedNoise(4)};
    const KeyedRun run = runKeyed(*instance, main, {});
    bool passed = true;
    for (std::size_t c = 0; c < 2; ++c) {
        for (std::size_t i = 0; i < run.output[c].size(); ++i) {
            passed = passed && run.output[c][i] == delayed(main[c], i);
        }
    }
    CHECK(passed);
    CHECK(run.allocations == 0);
    // A plugin without a sidechain port reports none and ignores a key.
    const ScopedEnvironment stereo("SIANN_TEST_PLUGIN_LAYOUT", "stereo");
    auto plain = loadTestPlugin(host);
    CHECK(plain->sidechainChannels() == 0);
    const KeyedRun ignored = runKeyed(*plain, main, main);
    CHECK(ignored.output[0][static_cast<std::size_t>(keyLatency)] == main[0][0]);
}

TEST_CASE("clap host: a mono main view in front of a stereo main port does not shift the key",
          "[clap][plugin][sidechain]") {
    host::ClapPluginHost host;
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechain");
    auto instance = loadTestPlugin(host);
    const std::vector<float> noise = keyedNoise(5);
    // The main port gets {noise, silence}, the key port {noise, noise}: the left
    // nulls and the right is minus the noise. By flat index the key's left would
    // land on the main port's right.
    const KeyedRun run = runKeyed(*instance, {noise}, {noise, noise});
    bool mapped = true;
    for (std::size_t i = 0; i < noise.size(); ++i) {
        mapped = mapped && run.output[0][i] == 0.0f && run.output[1][i] == -delayed(noise, i);
    }
    CHECK(mapped);
    CHECK(run.allocations == 0);
}

TEST_CASE("clap host: a mono sidechain port takes the mean of the key's left and right", "[clap][plugin][sidechain]") {
    host::ClapPluginHost host;
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechainMono");
    auto instance = loadTestPlugin(host);
    CHECK(instance->capabilities().sidechain);
    CHECK(instance->sidechainChannels() == 1);
    const std::vector<std::vector<float>> main{keyedNoise(6), keyedNoise(7)};
    const std::vector<float> left = keyedNoise(8);
    const std::vector<float> right = keyedNoise(9);
    std::vector<float> mean(left.size());
    for (std::size_t i = 0; i < left.size(); ++i) {
        mean[i] = (left[i] + right[i]) * 0.5f;
    }
    const KeyedRun run = runKeyed(*instance, main, {left, right});
    bool meaned = true;
    for (std::size_t c = 0; c < 2; ++c) {
        for (std::size_t i = 0; i < mean.size(); ++i) {
            meaned = meaned && run.output[c][i] == delayed(main[c], i) - delayed(mean, i);
        }
    }
    CHECK(meaned);
    CHECK(run.allocations == 0);
}

TEST_CASE("clap host: a port beyond the channel limit fails the load", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto descriptor = testPlugin(host);
    const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "wide");
    requireError("plugin_load_failed", [&] { host.instantiate(descriptor, sampleRate, blockFrames); });
}

// maxPluginChannels (31; spec, PluginHost contract) bounds a direction's channels
// in all, as JucePluginHost bounds them: 16 stereo output ports are 32 channels,
// though each port is within the limit. The host is unharmed afterwards.
TEST_CASE("clap host: a plugin with more than 31 channels fails to load", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto descriptor = testPlugin(host);
    {
        const ScopedEnvironment layout("SIANN_TEST_PLUGIN_LAYOUT", "buses");
        try {
            host.instantiate(descriptor, sampleRate, blockFrames);
            FAIL("a 32-channel plugin must not load");
        } catch (const host::PluginError& error) {
            CHECK(error.code() == "plugin_load_failed");
            CHECK(std::string(error.what()).find("more channels") != std::string::npos);
        }
    }
    auto instance = host.instantiate(descriptor, sampleRate, blockFrames);
    CHECK(measureDelay(*instance).frames == 64);
}

TEST_CASE("clap host: parameters are listed and normalized", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    const auto parameters = instance->control().parameters();
    CHECK(parameters[static_cast<std::size_t>(gain)].defaultValue == Approx(1.0));
    CHECK(parameters[static_cast<std::size_t>(gain)].automatable);
    CHECK_FALSE(parameters[static_cast<std::size_t>(gain)].id.empty());
    CHECK(instance->control().getParameter(gain) == Approx(1.0));
    instance->control().setParameter(gain, 0.25);
    CHECK(instance->control().getParameter(gain) == Approx(0.25));
    instance->control().setParameter(gain, 2.0);
    CHECK(instance->control().getParameter(gain) == Approx(1.0));

    // The 21 probes and settings of M4, and "editorSize", "editorSizeHints" and
    // "editorSizeWorker" (m5-clap-editor-window); "heldNotes" (m6b-midi-graph).
    CHECK(parameters.size() == 25);
    for (const char* name : {"editorSize", "editorSizeHints", "editorSizeWorker"}) {
        CHECK(parameters[static_cast<std::size_t>(parameterIndex(*instance, name))].defaultValue == Approx(0.0));
    }

    const int beyond = static_cast<int>(parameters.size());
    requireError("bad_parameter", [&] { instance->control().getParameter(beyond); });
    requireError("bad_parameter", [&] { instance->control().setParameter(-1, 0.0); });
}

TEST_CASE("clap host: the test plugin passes the whole hosting check", "[clap][plugin]") {
    host::ClapPluginHost host;
    checkBuiltTestPlugin(pumpOf(host), host, testPlugin(host));
}

TEST_CASE("clap host: parameter events land at their sample offset", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const auto gain = static_cast<std::uint32_t>(parameterIndex(*instance, "gain"));
    const auto kind = host::BlockEventKind::parameterValue;

    // In order, and out of order: CLAP wants them sorted, the host's job.
    const std::array<host::BlockEvent, 2> sorted{{{100, kind, gain, 0, 0.0}, {200, kind, gain, 0, 1.0}}};
    const std::array<host::BlockEvent, 2> unsorted{{{200, kind, gain, 0, 1.0}, {100, kind, gain, 0, 0.0}}};
    for (const auto* events : {&sorted, &unsorted}) {
        Audio input(2, blockFrames);
        Audio output(2, blockFrames);
        for (int c = 0; c < 2; ++c) {
            input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
        }
        std::uint64_t allocations = 1;
        std::thread audio([&] {
            const rt::ScopedRealtimeThread realtime;
            const auto before = rt::allocationViolations();
            for (int block = 0; block < 2; ++block) {  // past the delay line's silence
                instance->process(input.view(), output.view(), {});
            }
            instance->process(input.view(), output.view(), *events);
            allocations = rt::allocationViolations() - before;
        });
        audio.join();
        CHECK(allocations == 0);
        for (int c = 0; c < 2; ++c) {
            const auto& samples = output.channel(c);
            for (std::size_t i = 0; i < samples.size(); ++i) {
                const float expected = i >= 100 && i < 200 ? 0.0f : 1.0f;
                if (samples[i] != expected) {
                    FAIL("channel " << c << " sample " << i << ": " << samples[i] << " is not " << expected);
                }
            }
        }
        CHECK(instance->control().getParameter(static_cast<int>(gain)) == Approx(1.0));
    }
}

// m6a-precision: the CLAP half of the "Precision contract" is the host delivering
// each event at its own offset; a lane's points arrive this way.
TEST_CASE("clap host: a parameter event's value is heard from its own sample", "[clap][plugin][precision]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const auto gain = static_cast<std::uint32_t>(parameterIndex(*instance, "gain"));
    const auto kind = host::BlockEventKind::parameterValue;
    for (const int k : {1, 63, blockFrames - 1}) {
        INFO("offset " << k);
        const std::array<host::BlockEvent, 2> events{{{0, kind, gain, 0, 1.0}, {k, kind, gain, 0, 0.25}}};
        Audio input(2, blockFrames);
        Audio output(2, blockFrames);
        for (int c = 0; c < 2; ++c) {
            input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
        }
        std::thread audio([&] {
            const rt::ScopedRealtimeThread realtime;
            for (int block = 0; block < 2; ++block) {  // past the delay line's silence
                instance->process(input.view(), output.view(), {});
            }
            instance->process(input.view(), output.view(), events);
        });
        audio.join();
        const auto& samples = output.channel(0);
        for (std::size_t i = 0; i < samples.size(); ++i) {
            const float expected = static_cast<int>(i) < k ? 1.0f : 0.25f;
            if (samples[i] != expected) {
                FAIL("sample " << i << ": " << samples[i] << " is not " << expected);
            }
        }
    }
}

TEST_CASE("clap host: an event's value is what the control side reads afterwards", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const auto gain = static_cast<std::uint32_t>(parameterIndex(*instance, "gain"));
    const std::array<host::BlockEvent, 3> events{{{0, host::BlockEventKind::none, gain, 0, 0.5},
                                                  {blockFrames + 10, host::BlockEventKind::parameterValue, gain, 0, 0.25},
                                                  {1, host::BlockEventKind::parameterValue, 9999, 0, 0.5}}};
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        instance->process(input.view(), output.view(), events);
    });
    audio.join();
    // No kind, no effect; beyond the block, the block's last sample; no such
    // parameter, nothing.
    CHECK(instance->control().getParameter(static_cast<int>(gain)) == Approx(0.25));
    CHECK(measureDelay(*instance).peak == Approx(0.25f));
}

TEST_CASE("clap host: bad blobs are refused with parameters unchanged", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.25);
    const auto state = instance->control().getState();
    REQUIRE(state.size() > 8);
    CHECK(std::string(state.begin(), state.begin() + 8) == "SIANNPS1");

    auto wrongMagic = state;
    wrongMagic[0] = 'X';
    auto wrongVersion = state;
    wrongVersion[8] = static_cast<std::uint8_t>(wrongVersion[8] + 1);  // the u32 after the magic
    auto wrongPlugin = state;
    wrongPlugin[16] = static_cast<std::uint8_t>(wrongPlugin[16] ^ 0x20);  // the first byte of the uid
    auto truncated = state;
    truncated.pop_back();
    instance->control().setParameter(parameterIndex(*instance, "futureState"), 1.0);
    auto refusedByThePlugin = instance->control().getState();

    auto target = loadTestPlugin(host);
    target->control().setParameter(gain, 0.75);
    for (const auto* blob : {&wrongMagic, &wrongVersion, &wrongPlugin, &truncated, &refusedByThePlugin}) {
        requireError("bad_state", [&] { target->control().setState(*blob); });
        CHECK(target->control().getParameter(gain) == Approx(0.75));
    }
    CHECK(measureDelay(*target).peak == Approx(0.75f));  // what the processor holds
}

TEST_CASE("clap host: a plugin keeps its state when it moves", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.25);
    const auto state = instance->control().getState();

    auto moved = host.instantiate(host.scanPath(installCopy("siann-clap-host-moved").string()).front(), sampleRate,
                                  blockFrames);
    CHECK(loadedFrom(*moved) == "siann-clap-host-moved");
    moved->control().setState(state);
    CHECK(moved->control().getParameter(gain) == Approx(0.25));
}

TEST_CASE("clap host: a plugin's own edit reaches the sink", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    rt::MpscQueue<host::PluginEvent> events(64);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });
    const int gain = parameterIndex(*instance, "gain");

    instance->control().setParameter(parameterIndex(*instance, "nudgeGain"), 1.0);
    const auto edit = nextEvent(pump, events, host::PluginEvent::Kind::parameterEdited, gain);
    REQUIRE(edit.has_value());
    CHECK(edit->parameterIndex == gain);
    CHECK(edit->value == Approx(0.5));
    CHECK(instance->control().getParameter(gain) == Approx(0.5));
    CHECK(instance->control().getParameter(parameterIndex(*instance, "wrongThread")) < 0.5);
    instance->control().setEventSink(nullptr);
}

TEST_CASE("clap host: a plugin's edit during playback reaches the sink from the audio thread", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    rt::MpscQueue<host::PluginEvent> events(64);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });
    const int gain = parameterIndex(*instance, "gain");

    PlayingThread playing(*instance);
    REQUIRE(pump([&] { return playing.blocks() >= 16; }));
    instance->control().setParameter(parameterIndex(*instance, "nudgeGain"), 1.0);
    const auto edit = nextEvent(pump, events, host::PluginEvent::Kind::parameterEdited, gain);
    REQUIRE(edit.has_value());
    CHECK(edit->parameterIndex == gain);
    CHECK(edit->value == Approx(0.5));
    CHECK(playing.finish() == 0);
    CHECK(instance->control().getParameter(gain) == Approx(0.5));
    instance->control().setEventSink(nullptr);
}

TEST_CASE("clap host: a rescan reads the values again and reaches the sink", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    rt::MpscQueue<host::PluginEvent> events(64);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });

    instance->control().setParameter(parameterIndex(*instance, "rescan"), 1.0);
    REQUIRE(nextEvent(pump, events, host::PluginEvent::Kind::restartRequested).has_value());
    CHECK(instance->control().getParameter(parameterIndex(*instance, "gain")) == Approx(0.125));
    instance->control().setEventSink(nullptr);
}

TEST_CASE("clap host: the wake handler says when the main thread is wanted", "[clap][plugin]") {
    host::ClapPluginHost host;
    std::atomic<int> wakes{0};
    host.setWakeHandler([&] { wakes.fetch_add(1); });
    auto instance = loadTestPlugin(host);
    instance->control().setParameter(parameterIndex(*instance, "nudgeGain"), 1.0);
    const int afterSet = wakes.load();
    CHECK(afterSet > 0);  // the parameter wants a flush, as no block is coming
    REQUIRE(pumpOf(host)([&] { return wakes.load() > afterSet; }));  // request_callback
    host.setWakeHandler(nullptr);
}

// CLAP's [audio-thread] calls and process() never overlap, and neither do
// deactivate and process. The plugin spends time in deactivate and activate and
// watches for process() meanwhile.
TEST_CASE("clap host: a restart during playback keeps deactivate and process apart", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    rt::MpscQueue<host::PluginEvent> events(64);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });
    const int restarted = parameterIndex(*instance, "restarted");

    PlayingThread playing(*instance);
    const auto ranAtLeast = [&](std::uint64_t count) { return pump([&] { return playing.blocks() >= count; }); };
    REQUIRE(ranAtLeast(16));

    instance->control().setParameter(parameterIndex(*instance, "latency"), 1.0);
    REQUIRE(pump([&] { return instance->control().getParameter(restarted) > 0.5; }));
    CHECK(instance->latencyFrames() == 512);
    REQUIRE(ranAtLeast(playing.blocks() + 16));

    CHECK(playing.finish() == 0);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "overlapped")) < 0.5);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "wrongThread")) < 0.5);
    CHECK(measureDelay(*instance).frames == 512);
    int reportedLatency = -1;
    bool restartReported = false;
    host::PluginEvent event;
    while (events.pop(event)) {
        if (event.kind == host::PluginEvent::Kind::latencyChanged) {
            reportedLatency = event.latencyFrames;
        }
        restartReported = restartReported || event.kind == host::PluginEvent::Kind::restartRequested;
    }
    CHECK(reportedLatency == 512);
    CHECK(restartReported);
    instance->control().setEventSink(nullptr);
}

TEST_CASE("clap host: a restart with no latency change reports none", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    rt::MpscQueue<host::PluginEvent> events(64);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });

    instance->control().setParameter(parameterIndex(*instance, "requestRestart"), 1.0);
    REQUIRE(pump([&] { return instance->control().getParameter(parameterIndex(*instance, "restarted")) > 0.5; }));
    host::PluginEvent event;
    while (events.pop(event)) {
        CHECK(event.kind != host::PluginEvent::Kind::latencyChanged);
    }
    instance->control().setEventSink(nullptr);
}

TEST_CASE("clap host: setState during playback waits for the block in flight", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.25);
    const auto state = instance->control().getState();
    instance->control().setParameter(parameterIndex(*instance, "watchRestore"), 1.0);
    instance->control().setParameter(parameterIndex(*instance, "holdProcessBlock"), 1.0);

    PlayingThread playing(*instance);
    REQUIRE(pump([&] { return playing.blocks() >= 2; }));
    instance->control().setParameter(gain, 0.75);
    instance->control().setState(state);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "restored")) > 0.5);
    REQUIRE(pump([&] { return playing.blocks() >= 6; }));

    CHECK(playing.finish() == 0);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "overlapped")) < 0.5);
    CHECK(instance->control().getParameter(gain) == Approx(0.25));
    instance->control().setParameter(parameterIndex(*instance, "holdProcessBlock"), 0.0);
    CHECK(measureDelay(*instance).peak == Approx(0.25f));  // what the processor holds
}

TEST_CASE("clap host: a setParameter during playback never holds the plugin out", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    std::atomic<bool> stop{false};
    std::atomic<std::uint64_t> blocks{0};
    std::atomic<std::uint64_t> dryBlocks{0};
    instance->control().setParameter(gain, 0.5);  // anything but unity tells dry from processed
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    for (int c = 0; c < 2; ++c) {
        input.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
    }
    instance->setBlocksComing(true);
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        while (!stop.load()) {
            instance->process(input.view(), output.view(), {});
            if (blocks.fetch_add(1) >= 8 && output.channel(0).back() == 1.0f) {
                dryBlocks.fetch_add(1);
            }
        }
    });
    REQUIRE(pump([&] { return blocks.load() >= 16; }));
    for (int round = 0; round < 200; ++round) {
        instance->control().setParameter(gain, round % 2 == 0 ? 0.25 : 0.5);
        host.runMainThreadCallbacks();
    }
    const auto ran = blocks.load();
    REQUIRE(pump([&] { return blocks.load() >= ran + 16; }));
    stop.store(true);
    audio.join();
    instance->setBlocksComing(false);
    CHECK(dryBlocks.load() == 0);
}

// CLAP's state.save may run while the plugin processes, so a save during playback
// (session save, checkpoint, autosave) passes no block dry. The plugin's save waits
// for a process() call to begin, which a host that pauses never lets happen. A value
// set just before still lands in the blob: a block delivers it.
TEST_CASE("clap host: getState during playback never holds the plugin out", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    const int savedWhileProcessing = parameterIndex(*instance, "savedWhileProcessing");
    instance->control().setParameter(gain, 0.5);
    instance->control().setParameter(parameterIndex(*instance, "watchSave"), 1.0);
    host.runMainThreadCallbacks();

    PlayingThread playing(*instance);
    REQUIRE(pump([&] { return playing.blocks() >= 4; }));
    instance->control().setParameter(gain, 0.25);
    const auto state = instance->control().getState();
    CHECK(instance->control().getParameter(savedWhileProcessing) > 0.5);
    CHECK(playing.finish() == 0);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "wrongThread")) < 0.5);

    // The blob is the plugin's: a default instance that loads it has the gain.
    auto restored = loadTestPlugin(host);
    restored->control().setState(state);
    CHECK(restored->control().getParameter(gain) == Approx(0.25));
}

// A block takes a value from the host before the plugin applies it, so a getState in
// between must wait for that block, or the blob has the value before. Each block of
// the plugin here stays in flight, its events not yet applied, for restartWatch.
TEST_CASE("clap host: getState waits for the block that took the value", "[clap][plugin]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.5);
    instance->control().setParameter(parameterIndex(*instance, "holdProcessBlock"), 1.0);
    host.runMainThreadCallbacks();

    PlayingThread playing(*instance);
    REQUIRE(pump([&] { return playing.blocks() >= 2; }));
    instance->control().setParameter(gain, 0.25);
    // The block in flight took its events already; the next one takes the value.
    const auto set = playing.blocks();
    REQUIRE(pump([&] { return playing.blocks() > set; }));
    const auto state = instance->control().getState();
    CHECK(playing.finish() == 0);

    auto restored = loadTestPlugin(host);
    restored->control().setState(state);
    CHECK(restored->control().getParameter(gain) == Approx(0.25));
}

// The driver says blocks are coming, so a stall longer than any guess from the last
// block (an xrun, a debugger) pauses nothing: the next block delivers the value,
// and getState waits for it. Told they have stopped, the host flushes at once, even
// right after a block. The sleeps are the stall, not synchronization: what is
// checked holds however long they take.
TEST_CASE("clap host: while the driver says blocks are coming, a stall pauses nothing", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    const int flushed = parameterIndex(*instance, "flushed");
    instance->control().setParameter(parameterIndex(*instance, "watchFlush"), 1.0);
    host.runMainThreadCallbacks();  // told nothing, nothing played: a flush
    REQUIRE(instance->control().getParameter(flushed) < 0.5);

    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    const auto play = [&](std::chrono::milliseconds stall, const std::atomic<bool>& stop) {
        std::this_thread::sleep_for(stall);
        const rt::ScopedRealtimeThread realtime;
        do {
            instance->process(input.view(), output.view(), {});
        } while (!stop.load());
    };
    const std::atomic<bool> oneBlock{true};
    instance->setBlocksComing(true);
    std::thread(play, std::chrono::milliseconds(0), std::cref(oneBlock)).join();
    std::this_thread::sleep_for(std::chrono::milliseconds(200));

    instance->control().setParameter(gain, 0.25);
    host.runMainThreadCallbacks();
    CHECK(instance->control().getParameter(flushed) < 0.5);

    std::atomic<bool> stop{false};
    std::thread audio(play, std::chrono::milliseconds(200), std::cref(stop));
    const auto state = instance->control().getState();  // in the stall
    stop.store(true);
    audio.join();
    CHECK(instance->control().getParameter(flushed) < 0.5);
    auto restored = loadTestPlugin(host);
    restored->control().setState(state);
    CHECK(restored->control().getParameter(gain) == Approx(0.25));

    std::thread(play, std::chrono::milliseconds(0), std::cref(oneBlock)).join();
    instance->setBlocksComing(false);
    instance->control().setParameter(gain, 0.5);
    host.runMainThreadCallbacks();
    CHECK(instance->control().getParameter(flushed) > 0.5);
}

// Past the events a block carries, a parameter's last value is the one delivered
// next, and the one the control side reads meanwhile.
TEST_CASE("clap host: past the events a block carries, the newest value goes next", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const auto gain = static_cast<std::uint32_t>(parameterIndex(*instance, "gain"));
    constexpr int count = 4096;  // well past what one block carries
    std::vector<host::BlockEvent> events;
    for (int i = 0; i < count; ++i) {
        events.push_back({i * blockFrames / count, host::BlockEventKind::parameterValue, gain, 0,
                          i + 1 == count ? 0.75 : 0.25});
    }
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    std::uint64_t allocations = 1;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        const auto before = rt::allocationViolations();
        instance->process(input.view(), output.view(), events);
        allocations = rt::allocationViolations() - before;
    });
    audio.join();
    CHECK(allocations == 0);
    CHECK(instance->control().getParameter(static_cast<int>(gain)) == Approx(0.75));
    CHECK(measureDelay(*instance).peak == Approx(0.75f));
}

// Stopped, nothing else delivers a value set just before the save: getState flushes.
TEST_CASE("clap host: getState with no playback has the value just set", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const int gain = parameterIndex(*instance, "gain");
    instance->control().setParameter(gain, 0.375);
    const auto state = instance->control().getState();
    auto restored = loadTestPlugin(host);
    restored->control().setState(state);
    CHECK(restored->control().getParameter(gain) == Approx(0.375));
}

// A parameter the plugin counts but cannot describe has no id. Neither a block event
// nor setParameter for it may reach the plugin, and neither may crash the audio thread.
TEST_CASE("clap host: a parameter without an info takes no events", "[clap][plugin]") {
    host::ClapPluginHost host;
    const ScopedEnvironment badInfo("SIANN_TEST_PLUGIN_BADINFO", "1");
    auto instance = loadTestPlugin(host);
    const auto parameters = instance->control().parameters();
    std::uint32_t undescribed = 0;
    while (undescribed < parameters.size() && !parameters[undescribed].id.empty()) {
        ++undescribed;
    }
    REQUIRE(undescribed < parameters.size());
    instance->control().setParameter(static_cast<int>(undescribed), 1.0);
    const std::array<host::BlockEvent, 1> events{
        {{10, host::BlockEventKind::parameterValue, undescribed, 0, 1.0}}};
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    std::uint64_t allocations = 1;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        const auto before = rt::allocationViolations();
        instance->process(input.view(), output.view(), events);
        instance->process(input.view(), output.view(), events);
        allocations = rt::allocationViolations() - before;
    });
    audio.join();
    CHECK(allocations == 0);
    host.runMainThreadCallbacks();
    CHECK(instance->tailFrames() == 0);  // "tail" never reached the plugin
    const auto measured = measureDelay(*instance);
    CHECK(measured.frames == 64);
    CHECK(measured.peak == Approx(1.0f));
}

TEST_CASE("clap host: a block with fewer channels than the plugin still processes", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const auto measured = measureDelay(*instance, 1);
    CHECK(measured.frames == 64);
    CHECK(measured.allocations == 0);
}

// Channels of the output view the plugin does not fill are cleared, not left as
// they were: the view may hold whatever the previous node wrote.
TEST_CASE("clap host: output channels beyond the plugin's are cleared", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    Audio input(2, blockFrames);
    Audio output(4, blockFrames);
    for (int c = 0; c < 4; ++c) {
        output.channel(c).assign(static_cast<std::size_t>(blockFrames), 1.0f);
    }
    input.channel(0)[0] = 1.0f;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        instance->process(input.view(), output.view(), {});
    });
    audio.join();
    CHECK(output.channel(0)[64] == Approx(1.0f));  // the delayed impulse: the plugin ran
    CHECK(output.channel(0)[0] == 0.0f);
    for (int c = 2; c < 4; ++c) {
        CHECK(*std::max_element(output.channel(c).begin(), output.channel(c).end()) == 0.0f);
    }
}

// A view may name one buffer for input and output. CLAP gives a plugin separate
// buffers unless it declares a pair, so the host copies.
TEST_CASE("clap host: input and output may be the same buffer", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    Audio buffer(2, blockFrames);
    buffer.channel(0)[0] = 1.0f;
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        instance->process(buffer.view(), buffer.view(), {});
    });
    audio.join();
    CHECK(buffer.channel(0)[0] == 0.0f);
    CHECK(buffer.channel(0)[64] == Approx(1.0f));
}

// A block longer than the instance was prepared for cannot be handed to the plugin:
// the output is cleared instead. So is an empty block.
TEST_CASE("clap host: a block longer than the maximum is cleared, not processed", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    Audio input(2, 2 * blockFrames);
    Audio output(2, 2 * blockFrames);
    for (int c = 0; c < 2; ++c) {
        input.channel(c).assign(static_cast<std::size_t>(2 * blockFrames), 1.0f);
        output.channel(c).assign(static_cast<std::size_t>(2 * blockFrames), 1.0f);
    }
    std::thread audio([&] {
        const rt::ScopedRealtimeThread realtime;
        instance->process(input.view(), output.view(), {});
        host::AudioBufferView empty = output.view();
        empty.frames = 0;
        instance->process(input.view(), empty, {});
    });
    audio.join();
    for (int c = 0; c < 2; ++c) {
        CHECK(*std::max_element(output.channel(c).begin(), output.channel(c).end()) == 0.0f);
    }
    CHECK(measureDelay(*instance).frames == 64);  // and the instance still works at its block size
}

// m5-clap-editor-window: a CLAP editor embeds into a window an EditorWindowFactory
// supplies. A host built without one (the headless target's) has no editor, though
// the plugin's gui extension supports the platform API.
TEST_CASE("clap host: without a window factory there is no editor", "[clap][plugin][editor]") {
    host::ClapPluginHost host;
    CHECK_FALSE(testPlugin(host).hasEditor);
    auto instance = loadTestPlugin(host);
    CHECK_FALSE(instance->capabilities().editor);
    requireError("editor_failed", [&] { instance->control().openEditor({}); });
    CHECK_FALSE(instance->control().editorOpen());
    CHECK(instance->control().editorNativeHandle() == 0);
    instance->control().closeEditor();
    instance->control().closeEditor();  // idempotent
    CHECK_FALSE(instance->control().editorOpen());
}

// Where the test plugin has a platform view, and in the headless build, which checks
// it has none: a Linux core build without X11 never calls these, and g++ -Werror
// rejects an unused function.
#if defined(_WIN32) || defined(__APPLE__) || defined(SIANN_TEST_PLUGIN_X11) || defined(SIANN_TEST_PLUGIN_HEADLESS)
namespace {

const clap_host_t* bareHost() {
    static const clap_host_t host = {
        CLAP_VERSION,
        nullptr,
        "SIANN test",
        "SIANN",
        "",
        "0",
        [](const clap_host_t*, const char*) -> const void* { return nullptr; },
        [](const clap_host_t*) {},
        [](const clap_host_t*) {},
        [](const clap_host_t*) {},
    };
    return &host;
}

#if !defined(SIANN_TEST_PLUGIN_HEADLESS)
// The test plugin's gui extension asked directly through the SDK, as a host with a
// window would ask it.
void checkGuiExtension(const char* api) {
    const auto library = host::ClapLibrary::open(std::filesystem::path(SIANN_TEST_PLUGIN_CLAP));
    const clap_plugin_factory_t* factory = library->factory();
    const clap_plugin_t* plugin = factory->create_plugin(factory, bareHost(), testPluginUid);
    REQUIRE(plugin != nullptr);
    REQUIRE(plugin->init(plugin));
    const auto* gui = static_cast<const clap_plugin_gui_t*>(plugin->get_extension(plugin, CLAP_EXT_GUI));
    if (gui == nullptr) {
        plugin->destroy(plugin);
        FAIL("the test plugin has no gui extension");
    }
    CHECK(gui->is_api_supported(plugin, api, false));
    CHECK_FALSE(gui->is_api_supported(plugin, api, true));  // embedded only, never floating
    CHECK_FALSE(gui->is_api_supported(plugin, "siann-no-such-api", false));
    const char* preferred = nullptr;
    bool floating = true;
    CHECK(gui->get_preferred_api(plugin, &preferred, &floating));
    CHECK(std::string(preferred == nullptr ? "" : preferred) == api);
    CHECK_FALSE(floating);
    plugin->destroy(plugin);
}
#endif

#if defined(SIANN_TEST_PLUGIN_HEADLESS)
// The headless build (M7) leaves X11 out on purpose: the plugin offers no gui
// extension, so a host asking for one finds none.
void checkNoGuiExtension() {
    const auto library = host::ClapLibrary::open(std::filesystem::path(SIANN_TEST_PLUGIN_CLAP));
    const clap_plugin_factory_t* factory = library->factory();
    const clap_plugin_t* plugin = factory->create_plugin(factory, bareHost(), testPluginUid);
    REQUIRE(plugin != nullptr);
    REQUIRE(plugin->init(plugin));
    CHECK(plugin->get_extension(plugin, CLAP_EXT_GUI) == nullptr);
    plugin->destroy(plugin);
}
#endif

}  // namespace
#endif

TEST_CASE("clap host: the test plugin offers the gui extension for the platform API", "[clap][plugin][editor]") {
#if defined(_WIN32)
    checkGuiExtension(CLAP_WINDOW_API_WIN32);
#elif defined(__APPLE__)
    checkGuiExtension(CLAP_WINDOW_API_COCOA);
#elif defined(SIANN_TEST_PLUGIN_HEADLESS)
    checkNoGuiExtension();
#elif defined(SIANN_TEST_PLUGIN_X11)
    checkGuiExtension(CLAP_WINDOW_API_X11);
#else
    SKIP("the test plugin was built without X11 (find_package(X11) failed): it has no platform view here");
#endif
}

TEST_CASE("clap host: an instance outlives its host", "[clap][plugin]") {
    std::unique_ptr<host::PluginInstance> instance;
    {
        host::ClapPluginHost host;
        instance = loadTestPlugin(host);
    }
    CHECK(measureDelay(*instance).frames == 64);
}

// m4-plugin-node: MIDI output is bounded. A block's note and MIDI output events past
// 2048 (Steinberg's limit, the same for every format) are refused, and each block
// that overflowed counts once; parameter events take their own path.
TEST_CASE("clap host: note output past 2048 a block is refused and counted per block", "[clap][plugin][midi]") {
    host::ClapPluginHost host;
    const auto pump = pumpOf(host);
    auto instance = loadTestPlugin(host);
    rt::MpscQueue<host::PluginEvent> events(64);
    instance->control().setEventSink([&](const host::PluginEvent& event) { events.push(event); });
    runBlocks(*instance);
    CHECK(instance->midiOutputOverflows() == 0);

    instance->control().setParameter(parameterIndex(*instance, "midiFlood"), 1.0);
    runBlocks(*instance);  // four blocks, each 3000 notes; the first takes the value
    const std::uint64_t flooded = instance->midiOutputOverflows();
    CHECK(flooded >= 3);
    CHECK(flooded <= 4);
    runBlocks(*instance);
    CHECK(instance->midiOutputOverflows() == flooded + 4);

    // A parameter edit of the plugin's own still reaches the sink while it floods.
    host::PluginEvent stale;
    while (events.pop(stale)) {
    }
    instance->control().setParameter(parameterIndex(*instance, "nudgeGain"), 1.0);
    std::optional<host::PluginEvent> edit;
    {
        PlayingThread playing(*instance);
        edit = nextEvent(pump, events, host::PluginEvent::Kind::parameterEdited, parameterIndex(*instance, "gain"));
        CHECK(playing.finish() == 0);  // counting allocates nothing
    }
    REQUIRE(edit.has_value());
    CHECK(edit->parameterIndex == parameterIndex(*instance, "gain"));

    instance->control().setParameter(parameterIndex(*instance, "midiFlood"), 0.0);
    runBlocks(*instance);
    const std::uint64_t after = instance->midiOutputOverflows();
    runBlocks(*instance);
    CHECK(instance->midiOutputOverflows() == after);
    instance->control().setEventSink(nullptr);
}

// m4-juce-formats (ADR-0018, Amendment 3): CLAP_EVENT_MIDI_SYSEX pushes are counted
// one by one, as the JUCE formats count the sysex in their output; one a block is
// far inside the bounded list.
TEST_CASE("clap host: sysex output is counted per event, never as an overflow", "[clap][plugin][midi]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    checkSysexCounting(*instance);
    CHECK(measureDelay(*instance).frames == 64);
}

TEST_CASE("clap host: concurrentProcess reads 1 when one thread processes", "[clap][plugin]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    const int concurrent = parameterIndex(*instance, "concurrentProcess");
    CHECK(instance->control().getParameter(concurrent) == Approx(0.0));
    runBlocks(*instance);
    // Normalized over 0 to 4 entries.
    CHECK(instance->control().getParameter(concurrent) * 4.0 == Approx(1.0));
}

// m6b-midi-graph: MIDI input. One check for every format (hosting_checks.hpp), here
// for a port of the MIDI dialect and one of the CLAP dialect alone.
TEST_CASE("clap host: an instrument gets each note-on at its offset", "[clap][plugin][midi]") {
    host::ClapPluginHost host;
    const char* layout = GENERATE("instrument", "instrumentNotes");
    INFO(layout);
    const ScopedEnvironment environment("SIANN_TEST_PLUGIN_LAYOUT", layout);
    auto instance = loadTestPlugin(host);
    checkInstrument(*instance);
    CHECK(instance->control().getParameter(parameterIndex(*instance, "wrongThread")) == 0.0);
}

TEST_CASE("clap host: a note-off during a restore reaches the instrument after it", "[clap][plugin][midi]") {
    host::ClapPluginHost host;
    const ScopedEnvironment environment("SIANN_TEST_PLUGIN_LAYOUT", "instrument");
    auto instance = loadTestPlugin(host);
    checkNoteOffSurvivesPause(*instance);
}

TEST_CASE("clap host: a plugin without a note input gets no MIDI", "[clap][plugin][midi]") {
    host::ClapPluginHost host;
    auto instance = loadTestPlugin(host);
    CHECK_FALSE(instance->capabilities().midiInput);
    Audio input(2, blockFrames);
    Audio output(2, blockFrames);
    const std::array<host::BlockEvent, 1> note{host::midiEvent(0, 0x90, 60, 100)};
    instance->process(input.view(), output.view(), note);
    CHECK(heldNotes(*instance) == 0.0);
}
