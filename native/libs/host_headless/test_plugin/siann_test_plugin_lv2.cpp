// siann_test_plugin as LV2 (m7-headless-host): the plugin the LV2 hosting tests load,
// hand-written against the LV2 headers. The same known delay as the CLAP, VST3 and
// AU builds: stereo audio comes out delayed by exactly the latency the plugin reports
// on its lv2:reportsLatency port, so a latency report is checked against audio.
//
// One binary, five plugins (the bundles' Turtle names them; CMakeLists.txt writes it):
// - urn:siann:test-plugin: "latency" off 64 frames, on 512; "gain" (0 to 1) applied to
//   the delayed output for the whole block, which is what a control port gives;
//   "tail" (state only); "midiSysex" (one sysex of 10 data bytes in every block's
//   MIDI output); "midiFlood" (3000 note-ons in every block's output, until the
//   buffer is full: more than a host takes in one block); "watchRestore" (the state
//   interface's save and restore then take restoreWatch each, so a test can tell a
//   block held out during either); the outputs "latencyReport" and
//   "heldNotes" (the keys down, 0 to 2048).
// - urn:siann:test-plugin-instrument: the same ports; no latency with "latency" off,
//   and each note-on adds 1 to the input at its own sample, before the delay and
//   "gain", so the output is a map of where the notes landed.
// - urn:siann:test-plugin-wide: 32 audio channels each way and nothing else, which a
//   host refuses.
// - urn:siann:test-plugin-needs-feature: the first plugin, needing a feature no host
//   has (urn:siann:no-such-feature).
// - urn:siann:test-plugin-effect: the first plugin under another URI, in the bundle
//   of the variants: a second plugin of one bundle that loads, beside the instrument.
//
// The state interface stores one POD property, urn:siann:test-plugin#version (atom:Int
// 1); the host keeps the control ports. When SIANN_TEST_PLUGIN_MARKER names a file,
// lv2_descriptor (the first code of the binary a host runs) appends the binary's
// path and a newline: the proof that a scan never opened it. run() does not
// allocate, lock or do I/O.

#include <dlfcn.h>
#include <lv2/atom/atom.h>
#include <lv2/atom/forge.h>
#include <lv2/atom/util.h>
#include <lv2/buf-size/buf-size.h>
#include <lv2/core/lv2.h>
#include <lv2/midi/midi.h>
#include <lv2/options/options.h>
#include <lv2/state/state.h>
#include <lv2/urid/urid.h>

#include <algorithm>
#include <array>
#include <bitset>
#include <chrono>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <new>
#include <thread>
#include <vector>

namespace {

enum class Variant { delay, instrument, wide, needsFeature };

constexpr int shortLatency = 64;
constexpr int longLatency = 512;
constexpr std::uint32_t ringFrames = 1024;  // a power of two above longLatency
constexpr int wideChannels = 32;
constexpr int floodNotes = 3000;
constexpr auto restoreWatch = std::chrono::milliseconds(20);
constexpr std::array<std::uint8_t, 12> sysexMessage{0xF0, 0x7D, 0x53, 0x49, 0x41, 0x4E,
                                                    0x4E, 0x01, 0x02, 0x03, 0x04, 0xF7};
constexpr const char* versionKey = "urn:siann:test-plugin#version";
constexpr int defaultMaxBlock = 8'192;

// Port indices of the delay, instrument and needs-feature plugins.
enum Port : std::uint32_t {
    inLeft,
    inRight,
    outLeft,
    outRight,
    midiIn,
    midiOut,
    latency,
    gain,
    tail,
    midiSysex,
    midiFlood,
    watchRestore,
    latencyReport,
    heldNotes,
    portCount,
};

struct Plugin {
    Variant variant = Variant::delay;
    std::array<const float*, wideChannels> in{};
    std::array<float*, wideChannels> out{};
    std::array<const float*, portCount> controls{};
    const LV2_Atom_Sequence* midiInput = nullptr;
    LV2_Atom_Sequence* midiOutput = nullptr;
    float* latencyOut = nullptr;
    float* heldOut = nullptr;
    std::array<std::array<float, ringFrames>, 2> ring{};
    std::uint32_t position = 0;
    std::bitset<16 * 128> keys;
    std::vector<float> noteAdds;
    LV2_URID_Map* map = nullptr;
    LV2_URID midiEvent = 0;
    LV2_URID atomInt = 0;
    LV2_URID version = 0;
    LV2_Atom_Forge forge{};

    float control(Port port) const { return controls[port] != nullptr ? *controls[port] : 0.0f; }
    bool on(Port port) const { return control(port) > 0.5f; }
};

void markLoaded() {
    const char* marker = std::getenv("SIANN_TEST_PLUGIN_MARKER");
    if (marker == nullptr || *marker == '\0') {
        return;
    }
    Dl_info info{};
    if (dladdr(reinterpret_cast<void*>(&markLoaded), &info) == 0 || info.dli_fname == nullptr) {
        return;
    }
    if (std::FILE* file = std::fopen(marker, "a")) {
        std::fprintf(file, "%s\n", info.dli_fname);
        std::fclose(file);
    }
}

LV2_Handle instantiate(const LV2_Descriptor* descriptor, double, const char*, const LV2_Feature* const* features,
                       Variant variant) {
    (void)descriptor;
    LV2_URID_Map* map = nullptr;
    int maxBlock = defaultMaxBlock;
    for (int i = 0; features != nullptr && features[i] != nullptr; ++i) {
        if (std::strcmp(features[i]->URI, LV2_URID__map) == 0) {
            map = static_cast<LV2_URID_Map*>(features[i]->data);
        }
    }
    if (map == nullptr) {
        return nullptr;  // urid:map is required
    }
    const LV2_URID maxBlockKey = map->map(map->handle, LV2_BUF_SIZE__maxBlockLength);
    const LV2_URID atomInt = map->map(map->handle, LV2_ATOM__Int);
    for (int i = 0; features[i] != nullptr; ++i) {
        if (std::strcmp(features[i]->URI, LV2_OPTIONS__options) == 0) {
            for (const auto* option = static_cast<const LV2_Options_Option*>(features[i]->data); option->key != 0;
                 ++option) {
                if (option->key == maxBlockKey && option->type == atomInt) {
                    maxBlock = *static_cast<const std::int32_t*>(option->value);
                }
            }
        }
    }
    auto* plugin = new (std::nothrow) Plugin;
    if (plugin == nullptr) {
        return nullptr;
    }
    plugin->variant = variant;
    plugin->map = map;
    plugin->midiEvent = map->map(map->handle, LV2_MIDI__MidiEvent);
    plugin->atomInt = atomInt;
    plugin->version = map->map(map->handle, versionKey);
    plugin->noteAdds.assign(static_cast<std::size_t>(maxBlock > 0 ? maxBlock : defaultMaxBlock), 0.0f);
    lv2_atom_forge_init(&plugin->forge, map);
    return plugin;
}

template <Variant V>
LV2_Handle instantiateAs(const LV2_Descriptor* descriptor, double rate, const char* bundle,
                         const LV2_Feature* const* features) {
    return instantiate(descriptor, rate, bundle, features, V);
}

void connectPort(LV2_Handle handle, std::uint32_t port, void* data) {
    auto* plugin = static_cast<Plugin*>(handle);
    if (plugin->variant == Variant::wide) {
        if (port < static_cast<std::uint32_t>(wideChannels)) {
            plugin->in[port] = static_cast<const float*>(data);
        } else if (port < static_cast<std::uint32_t>(2 * wideChannels)) {
            plugin->out[port - wideChannels] = static_cast<float*>(data);
        }
        return;
    }
    switch (port) {
        case inLeft:
        case inRight:
            plugin->in[port - inLeft] = static_cast<const float*>(data);
            break;
        case outLeft:
        case outRight:
            plugin->out[port - outLeft] = static_cast<float*>(data);
            break;
        case midiIn:
            plugin->midiInput = static_cast<const LV2_Atom_Sequence*>(data);
            break;
        case midiOut:
            plugin->midiOutput = static_cast<LV2_Atom_Sequence*>(data);
            break;
        case latencyReport:
            plugin->latencyOut = static_cast<float*>(data);
            break;
        case heldNotes:
            plugin->heldOut = static_cast<float*>(data);
            break;
        default:
            if (port < portCount) {
                plugin->controls[port] = static_cast<const float*>(data);
            }
            break;
    }
}

void activate(LV2_Handle handle) {
    auto* plugin = static_cast<Plugin*>(handle);
    for (auto& channel : plugin->ring) {
        channel.fill(0.0f);
    }
    plugin->position = 0;
    plugin->keys.reset();
}

void writeMidi(Plugin& plugin, const std::uint8_t* bytes, std::uint32_t size, bool& full) {
    // Room for the whole event, or none of it: a half-written event would end the
    // sequence with garbage.
    const std::size_t need = sizeof(LV2_Atom_Event) + lv2_atom_pad_size(size);
    full = full || plugin.forge.offset + need > plugin.forge.size;
    if (full) {
        return;
    }
    full = lv2_atom_forge_frame_time(&plugin.forge, 0) == 0 ||
           lv2_atom_forge_atom(&plugin.forge, size, plugin.midiEvent) == 0 ||
           lv2_atom_forge_write(&plugin.forge, bytes, size) == 0;
}

void run(LV2_Handle handle, std::uint32_t frames) {
    auto* plugin = static_cast<Plugin*>(handle);
    if (plugin->variant == Variant::wide) {
        for (int c = 0; c < wideChannels; ++c) {
            if (plugin->in[c] != nullptr && plugin->out[c] != nullptr) {
                std::memmove(plugin->out[c], plugin->in[c], frames * sizeof(float));
            }
        }
        return;
    }
    const bool instrument = plugin->variant == Variant::instrument;
    const int delay = plugin->on(latency) ? longLatency : (instrument ? 0 : shortLatency);
    if (plugin->latencyOut != nullptr) {
        *plugin->latencyOut = static_cast<float>(delay);
    }
    const std::uint32_t usable = std::min<std::uint32_t>(frames, static_cast<std::uint32_t>(plugin->noteAdds.size()));
    std::fill(plugin->noteAdds.begin(), plugin->noteAdds.begin() + usable, 0.0f);
    if (plugin->midiInput != nullptr) {
        LV2_ATOM_SEQUENCE_FOREACH(plugin->midiInput, event) {
            if (event->body.type != plugin->midiEvent || event->body.size < 3) {
                continue;
            }
            const auto* bytes = reinterpret_cast<const std::uint8_t*>(event + 1);
            const std::uint8_t kind = bytes[0] & 0xF0;
            const std::size_t key = static_cast<std::size_t>(bytes[0] & 0x0F) * 128 + (bytes[1] & 0x7F);
            if (kind == 0x90 && bytes[2] > 0) {
                plugin->keys.set(key);
                const auto at = static_cast<std::uint32_t>(event->time.frames);
                if (instrument && at < usable) {
                    plugin->noteAdds[at] += 1.0f;
                }
            } else if (kind == 0x80 || kind == 0x90) {
                plugin->keys.reset(key);
            }
        }
    }
    const float level = plugin->control(gain);
    for (std::uint32_t i = 0; i < frames; ++i) {
        const std::uint32_t read = (plugin->position - static_cast<std::uint32_t>(delay)) & (ringFrames - 1);
        for (int c = 0; c < 2; ++c) {
            const float input = plugin->in[c] != nullptr ? plugin->in[c][i] : 0.0f;
            plugin->ring[c][plugin->position] = input + (instrument && i < usable ? plugin->noteAdds[i] : 0.0f);
            if (plugin->out[c] != nullptr) {
                plugin->out[c][i] = plugin->ring[c][read] * level;
            }
        }
        plugin->position = (plugin->position + 1) & (ringFrames - 1);
    }
    if (plugin->heldOut != nullptr) {
        *plugin->heldOut = static_cast<float>(plugin->keys.count());
    }
    if (plugin->midiOutput != nullptr) {
        const std::uint32_t capacity = plugin->midiOutput->atom.size;
        lv2_atom_forge_set_buffer(&plugin->forge, reinterpret_cast<std::uint8_t*>(plugin->midiOutput), capacity);
        LV2_Atom_Forge_Frame frame;
        bool full = lv2_atom_forge_sequence_head(&plugin->forge, &frame, 0) == 0;
        if (plugin->on(midiSysex)) {
            writeMidi(*plugin, sysexMessage.data(), static_cast<std::uint32_t>(sysexMessage.size()), full);
        }
        if (plugin->on(midiFlood)) {
            for (int n = 0; n < floodNotes && !full; ++n) {
                const std::uint8_t note[3] = {0x90, static_cast<std::uint8_t>(n % 128), 100};
                writeMidi(*plugin, note, 3, full);
            }
        }
        lv2_atom_forge_pop(&plugin->forge, &frame);
    }
}

void deactivate(LV2_Handle) {}

void cleanup(LV2_Handle handle) {
    delete static_cast<Plugin*>(handle);
}

LV2_State_Status save(LV2_Handle handle, LV2_State_Store_Function store, LV2_State_Handle state, std::uint32_t,
                      const LV2_Feature* const*) {
    const auto* plugin = static_cast<const Plugin*>(handle);
    if (plugin->on(watchRestore)) {
        std::this_thread::sleep_for(restoreWatch);
    }
    const std::int32_t value = 1;
    return store(state, plugin->version, &value, sizeof(value), plugin->atomInt,
                 LV2_STATE_IS_POD | LV2_STATE_IS_PORTABLE);
}

LV2_State_Status restore(LV2_Handle handle, LV2_State_Retrieve_Function retrieve, LV2_State_Handle state,
                         std::uint32_t, const LV2_Feature* const*) {
    const auto* plugin = static_cast<const Plugin*>(handle);
    std::size_t size = 0;
    std::uint32_t type = 0;
    std::uint32_t flags = 0;
    const void* value = retrieve(state, plugin->version, &size, &type, &flags);
    if (value == nullptr || size != sizeof(std::int32_t) || type != plugin->atomInt ||
        *static_cast<const std::int32_t*>(value) != 1) {
        return LV2_STATE_ERR_BAD_TYPE;
    }
    if (plugin->on(watchRestore)) {
        std::this_thread::sleep_for(restoreWatch);
    }
    return LV2_STATE_SUCCESS;
}

const LV2_State_Interface stateInterface{save, restore};

const void* extensionData(const char* uri) {
    return std::strcmp(uri, LV2_STATE__interface) == 0 ? &stateInterface : nullptr;
}

const void* noExtensionData(const char*) {
    return nullptr;
}

const std::array<LV2_Descriptor, 5> descriptors{{
    {"urn:siann:test-plugin", instantiateAs<Variant::delay>, connectPort, activate, run, deactivate, cleanup,
     extensionData},
    {"urn:siann:test-plugin-instrument", instantiateAs<Variant::instrument>, connectPort, activate, run, deactivate,
     cleanup, extensionData},
    {"urn:siann:test-plugin-wide", instantiateAs<Variant::wide>, connectPort, activate, run, deactivate, cleanup,
     noExtensionData},
    {"urn:siann:test-plugin-needs-feature", instantiateAs<Variant::needsFeature>, connectPort, activate, run,
     deactivate, cleanup, extensionData},
    {"urn:siann:test-plugin-effect", instantiateAs<Variant::delay>, connectPort, activate, run, deactivate, cleanup,
     extensionData},
}};

}  // namespace

extern "C" LV2_SYMBOL_EXPORT const LV2_Descriptor* lv2_descriptor(std::uint32_t index) {
    static const bool marked = (markLoaded(), true);
    (void)marked;
    return index < descriptors.size() ? &descriptors[index] : nullptr;
}
