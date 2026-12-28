#include "siann/host/lv2_plugin_host.hpp"

#include <lilv/lilv.h>
#include <lv2/atom/atom.h>
#include <lv2/atom/util.h>
#include <lv2/buf-size/buf-size.h>
#include <lv2/core/lv2.h>
#include <lv2/midi/midi.h>
#include <lv2/options/options.h>
#include <lv2/parameters/parameters.h>
#include <lv2/state/state.h>
#include <lv2/urid/urid.h>

#include <algorithm>
#include <atomic>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <filesystem>
#include <map>
#include <mutex>
#include <set>
#include <span>
#include <stdexcept>
#include <thread>
#include <utility>

#include "siann/host/held_notes.hpp"
#include "siann/host/state_envelope.hpp"

namespace fs = std::filesystem;

namespace siann::host {

namespace {

constexpr int kMaxChannels = 31;  // per direction, as every SIANN host limits a port
constexpr std::uint32_t kPayloadVersion = 1;
constexpr const char* kFormat = "lv2";
// A block of MIDI events is 24 bytes each in an atom sequence (event header 16,
// three bytes padded to 8); input carries the block's events and owed note-offs.
constexpr std::size_t kEventBytes = sizeof(LV2_Atom_Event) + 8;
constexpr std::size_t kAtomInputBytes = sizeof(LV2_Atom_Sequence) + 2 * kMaxBlockOutputEvents * kEventBytes;
// Output room for one event past the limit (and a sysex), so an overflow shows.
constexpr std::size_t kAtomOutputBytes = sizeof(LV2_Atom_Sequence) + (kMaxBlockOutputEvents + 8) * kEventBytes + 256;
constexpr auto kBlocksComingWindow = std::chrono::milliseconds(50);
constexpr int kSilentBlockFrames = 64;

std::string utf8(const fs::path& path) {
    const std::u8string text = path.u8string();
    return std::string(reinterpret_cast<const char*>(text.data()), text.size());
}

std::string text(const LilvNode* node) {
    return node != nullptr && lilv_node_as_string(node) != nullptr ? lilv_node_as_string(node) : "";
}

// A node lilv hands over, freed at the end of the scope.
struct OwnedNode {
    explicit OwnedNode(LilvNode* n = nullptr) : node(n) {}
    ~OwnedNode() { lilv_node_free(node); }
    OwnedNode(const OwnedNode&) = delete;
    OwnedNode& operator=(const OwnedNode&) = delete;
    LilvNode* node;
};

template <typename T>
void appendLittleEndian(std::vector<std::uint8_t>& out, T value) {
    for (std::size_t i = 0; i < sizeof(T); ++i) {
        out.push_back(static_cast<std::uint8_t>((value >> (8 * i)) & 0xff));
    }
}

void appendString(std::vector<std::uint8_t>& out, const std::string& value) {
    appendLittleEndian<std::uint32_t>(out, static_cast<std::uint32_t>(value.size()));
    out.insert(out.end(), value.begin(), value.end());
}

void appendFloat(std::vector<std::uint8_t>& out, float value) {
    std::uint32_t bits = 0;
    std::memcpy(&bits, &value, sizeof(bits));
    appendLittleEndian(out, bits);
}

// Reads the payload's fields; any shortfall is bad_state.
class Reader {
public:
    explicit Reader(std::span<const std::uint8_t> in) : in_(in) {}

    std::uint32_t u32() {
        need(4);
        std::uint32_t value = 0;
        for (std::size_t i = 0; i < 4; ++i) {
            value |= static_cast<std::uint32_t>(in_[at_ + i]) << (8 * i);
        }
        at_ += 4;
        return value;
    }
    float f32() {
        const std::uint32_t bits = u32();
        float value = 0.0f;
        std::memcpy(&value, &bits, sizeof(value));
        return value;
    }
    std::string string() {
        const std::uint32_t size = u32();
        need(size);
        std::string value(reinterpret_cast<const char*>(in_.data() + at_), size);
        at_ += size;
        return value;
    }
    std::vector<std::uint8_t> bytes() {
        const std::uint32_t size = u32();
        need(size);
        std::vector<std::uint8_t> value(in_.begin() + static_cast<std::ptrdiff_t>(at_),
                                        in_.begin() + static_cast<std::ptrdiff_t>(at_ + size));
        at_ += size;
        return value;
    }
    bool done() const { return at_ == in_.size(); }

private:
    void need(std::size_t size) const {
        if (in_.size() - at_ < size) {
            throw PluginError("bad_state", "truncated LV2 plugin state");
        }
    }
    std::span<const std::uint8_t> in_;
    std::size_t at_ = 0;
};

// urid:map and urid:unmap, one table per host.
class UridTable {
public:
    LV2_URID map(const char* uri) {
        std::lock_guard lock(mutex_);
        const auto found = ids_.find(uri);
        if (found != ids_.end()) {
            return found->second;
        }
        uris_.emplace_back(uri);
        const auto id = static_cast<LV2_URID>(uris_.size());
        ids_.emplace(uris_.back(), id);
        return id;
    }
    const char* unmap(LV2_URID id) {
        std::lock_guard lock(mutex_);
        return id >= 1 && id <= uris_.size() ? uris_[id - 1].c_str() : nullptr;
    }

    static LV2_URID mapCallback(LV2_URID_Map_Handle handle, const char* uri) {
        return static_cast<UridTable*>(handle)->map(uri);
    }
    static const char* unmapCallback(LV2_URID_Unmap_Handle handle, LV2_URID id) {
        return static_cast<UridTable*>(handle)->unmap(id);
    }

private:
    std::mutex mutex_;
    std::map<std::string, LV2_URID> ids_;
    std::deque<std::string> uris_;
};

}  // namespace

// urid:map and urid:unmap are one table for the host: every world and instance shares it.
struct Lv2PluginHost::Urids : UridTable {};

// One lilv world, holding one bundle's Turtle and nothing else. lilv answers a
// plugin's lv2:binary from every statement its world holds, whichever bundle made
// it, and lets a bundle replace a plugin an earlier one declared; so no world here
// ever holds two bundles (Protocol v0 item 21: the approved install's path decides
// what code loads). scan and scanPath make one per bundle and drop it; an instance
// keeps the one it was made from.
struct Lv2PluginHost::World {
    World(std::shared_ptr<Urids> table, const fs::path& bundleDirectory)
        : world(lilv_world_new()), urids(std::move(table)), bundle(bundleDirectory) {
        if (world == nullptr) {
            throw PluginError("plugin_load_failed", "lilv cannot create a world");
        }
        audioPort = lilv_new_uri(world, LV2_CORE__AudioPort);
        controlPort = lilv_new_uri(world, LV2_CORE__ControlPort);
        cvPort = lilv_new_uri(world, LV2_CORE__CVPort);
        inputPort = lilv_new_uri(world, LV2_CORE__InputPort);
        outputPort = lilv_new_uri(world, LV2_CORE__OutputPort);
        atomPort = lilv_new_uri(world, LV2_ATOM__AtomPort);
        midiEvent = lilv_new_uri(world, LV2_MIDI__MidiEvent);
        reportsLatency = lilv_new_uri(world, LV2_CORE__reportsLatency);
        latencyDesignation = lilv_new_uri(world, LV2_CORE__latency);
        designation = lilv_new_uri(world, LV2_CORE__designation);
        connectionOptional = lilv_new_uri(world, LV2_CORE__connectionOptional);
        minorVersion = lilv_new_uri(world, LV2_CORE__minorVersion);
        microVersion = lilv_new_uri(world, LV2_CORE__microVersion);
        requiredOption = lilv_new_uri(world, LV2_OPTIONS__requiredOption);
        doapName = lilv_new_uri(world, "http://usefulinc.com/ns/doap#name");
        OwnedNode node(lilv_new_uri(world, bundleUri(bundle).c_str()));
        lilv_world_load_bundle(world, node.node);
    }
    ~World() {
        for (LilvNode* node : {audioPort, controlPort, cvPort, inputPort, outputPort, atomPort, midiEvent, reportsLatency,
                               latencyDesignation, designation, connectionOptional, minorVersion, microVersion,
                               requiredOption, doapName}) {
            lilv_node_free(node);
        }
        lilv_world_free(world);
    }
    World(const World&) = delete;
    World& operator=(const World&) = delete;

    static std::string bundleUri(const fs::path& directory) {
        std::string uri = "file://";
        for (const unsigned char c : utf8(directory)) {
            if (std::isalnum(c) != 0 || c == '/' || c == '-' || c == '_' || c == '.' || c == '~') {
                uri.push_back(static_cast<char>(c));
            } else {
                static constexpr char hex[] = "0123456789ABCDEF";
                uri.push_back('%');
                uri.push_back(hex[c >> 4]);
                uri.push_back(hex[c & 0x0F]);
            }
        }
        if (uri.back() != '/') {
            uri.push_back('/');
        }
        return uri;
    }

    // Links resolved, so a refusal and the bundle's bounds read where the files are.
    static fs::path canonicalDirectory(const std::string& path) {
        std::error_code ec;
        fs::path canonical = fs::weakly_canonical(fs::path(path), ec);
        return ec ? fs::path(path).lexically_normal() : canonical;
    }

    // The bundle's plugins, by URI: an order that does not depend on lilv's.
    std::vector<const LilvPlugin*> plugins() const {
        std::vector<const LilvPlugin*> out;
        const LilvPlugins* all = lilv_world_get_all_plugins(world);
        LILV_FOREACH(plugins, i, all) {
            out.push_back(lilv_plugins_get(all, i));
        }
        std::sort(out.begin(), out.end(), [](const LilvPlugin* a, const LilvPlugin* b) {
            return text(lilv_plugin_get_uri(a)) < text(lilv_plugin_get_uri(b));
        });
        return out;
    }

    PluginDescriptor describe(const LilvPlugin* plugin, bool probed) {
        PluginDescriptor descriptor;
        descriptor.format = kFormat;
        descriptor.uid = text(lilv_plugin_get_uri(plugin));
        OwnedNode name(lilv_plugin_get_name(plugin));
        descriptor.name = text(name.node);
        descriptor.path = utf8(bundle);
        if (probed) {
            OwnedNode author(lilv_plugin_get_author_name(plugin));
            descriptor.vendor = text(author.node);
            OwnedNode minor(lilv_world_get(world, lilv_plugin_get_uri(plugin), minorVersion, nullptr));
            OwnedNode micro(lilv_world_get(world, lilv_plugin_get_uri(plugin), microVersion, nullptr));
            if (minor.node != nullptr && lilv_node_is_int(minor.node)) {
                descriptor.version = std::to_string(lilv_node_as_int(minor.node)) + "." +
                                     std::to_string(micro.node != nullptr && lilv_node_is_int(micro.node)
                                                        ? lilv_node_as_int(micro.node)
                                                        : 0);
            }
            descriptor.hasEditor = false;
        }
        return descriptor;
    }

    LilvWorld* world;
    LilvNode* audioPort;
    LilvNode* controlPort;
    LilvNode* cvPort;
    LilvNode* inputPort;
    LilvNode* outputPort;
    LilvNode* atomPort;
    LilvNode* midiEvent;
    LilvNode* reportsLatency;
    LilvNode* latencyDesignation;
    LilvNode* designation;
    LilvNode* connectionOptional;
    LilvNode* minorVersion;
    LilvNode* microVersion;
    LilvNode* requiredOption;
    LilvNode* doapName;
    std::shared_ptr<Urids> urids;
    fs::path bundle;  // canonical
};

namespace {

using World = Lv2PluginHost::World;

enum class PortKind { audioIn, audioOut, controlIn, controlOut, atomIn, atomOut, cvIn, cvOut, optional };

struct Port {
    std::uint32_t index = 0;
    PortKind kind = PortKind::optional;
    std::string symbol;
    std::string name;
    float minimum = 0.0f;
    float maximum = 1.0f;
    float defaultValue = 0.0f;
    bool midi = false;
};

// One parameter: a control port, input or output, and its value for the control side.
struct Parameter {
    std::size_t port = 0;  // into ports
    float minimum = 0.0f;
    float maximum = 1.0f;
    float defaultValue = 0.0f;
    bool output = false;
    std::atomic<float> plain{0.0f};

    double normalized(float value) const {
        return maximum > minimum ? std::clamp((static_cast<double>(value) - minimum) / (maximum - minimum), 0.0, 1.0)
                                 : 0.0;
    }
    float plainOf(double normalizedValue) const {
        return static_cast<float>(minimum + std::clamp(normalizedValue, 0.0, 1.0) * (maximum - minimum));
    }
    // A plain value from outside (a state blob), held to the port's range as plainOf holds one.
    float inRange(float value) const {
        return std::clamp(value, std::min(minimum, maximum), std::max(minimum, maximum));
    }
};

class Lv2Instance final : public PluginInstance, public PluginControl {
public:
    Lv2Instance(std::shared_ptr<World> world, const LilvPlugin* plugin, std::vector<Port> ports, std::int64_t sampleRate,
                int maxBlockFrames)
        : world_(std::move(world)),
          plugin_(plugin),
          uid_(text(lilv_plugin_get_uri(plugin))),
          ports_(std::move(ports)),
          sampleRate_(sampleRate),
          maxBlock_(std::max(maxBlockFrames, kSilentBlockFrames)),
          parameters_(countParameters()) {
        UridTable& urids = *world_->urids;
        uridSequence_ = urids.map(LV2_ATOM__Sequence);
        uridChunk_ = urids.map(LV2_ATOM__Chunk);
        uridMidiEvent_ = urids.map(LV2_MIDI__MidiEvent);
        uridInt_ = urids.map(LV2_ATOM__Int);
        uridFloat_ = urids.map(LV2_ATOM__Float);
        const LV2_URID sampleRateKey = urids.map(LV2_PARAMETERS__sampleRate);
        const LV2_URID minBlockKey = urids.map(LV2_BUF_SIZE__minBlockLength);
        const LV2_URID maxBlockKey = urids.map(LV2_BUF_SIZE__maxBlockLength);
        const LV2_URID nominalBlockKey = urids.map(LV2_BUF_SIZE__nominalBlockLength);
        const LV2_URID sequenceSizeKey = urids.map(LV2_BUF_SIZE__sequenceSize);

        rateOption_ = static_cast<float>(sampleRate_);
        minBlockOption_ = 0;
        maxBlockOption_ = maxBlock_;
        nominalBlockOption_ = maxBlockFrames;
        sequenceSizeOption_ = static_cast<std::int32_t>(kAtomOutputBytes);
        const auto option = [](LV2_URID key, LV2_URID type, std::uint32_t size, const void* value) {
            return LV2_Options_Option{LV2_OPTIONS_INSTANCE, 0, key, size, type, value};
        };
        options_ = {option(sampleRateKey, uridFloat_, sizeof(float), &rateOption_),
                    option(minBlockKey, uridInt_, sizeof(std::int32_t), &minBlockOption_),
                    option(maxBlockKey, uridInt_, sizeof(std::int32_t), &maxBlockOption_),
                    option(nominalBlockKey, uridInt_, sizeof(std::int32_t), &nominalBlockOption_),
                    option(sequenceSizeKey, uridInt_, sizeof(std::int32_t), &sequenceSizeOption_),
                    LV2_Options_Option{LV2_OPTIONS_INSTANCE, 0, 0, 0, 0, nullptr}};
        map_ = LV2_URID_Map{&urids, &UridTable::mapCallback};
        unmap_ = LV2_URID_Unmap{&urids, &UridTable::unmapCallback};
        mapFeature_ = LV2_Feature{LV2_URID__map, &map_};
        unmapFeature_ = LV2_Feature{LV2_URID__unmap, &unmap_};
        optionsFeature_ = LV2_Feature{LV2_OPTIONS__options, options_.data()};
        boundedFeature_ = LV2_Feature{LV2_BUF_SIZE__boundedBlockLength, nullptr};
        features_ = {&mapFeature_, &unmapFeature_, &optionsFeature_, &boundedFeature_, nullptr};

        // Buffers: every port's, before the plugin exists.
        values_.assign(ports_.size(), 0.0f);
        const auto frames = static_cast<std::size_t>(maxBlock_);
        zeros_.assign(frames, 0.0f);
        discard_.assign(frames, 0.0f);
        atomIn_.assign(kAtomInputBytes / sizeof(std::uint64_t) + 1, 0);
        atomOut_.assign(kAtomOutputBytes / sizeof(std::uint64_t) + 1, 0);
        std::size_t parameter = 0;
        for (std::size_t p = 0; p < ports_.size(); ++p) {
            Port& port = ports_[p];
            values_[p] = port.defaultValue;
            switch (port.kind) {
                case PortKind::audioIn:
                    audioIn_.push_back(p);
                    inputCopies_.emplace_back(frames, 0.0f);
                    break;
                case PortKind::audioOut:
                    audioOut_.push_back(p);
                    break;
                case PortKind::atomIn:
                    atomInPort_ = static_cast<int>(p);
                    midiInput_ = midiInput_ || port.midi;
                    break;
                case PortKind::atomOut:
                    atomOutPort_ = static_cast<int>(p);
                    midiOutput_ = midiOutput_ || port.midi;
                    break;
                default:
                    break;
            }
        }
        // Inputs first, then outputs, each in port order.
        for (const bool output : {false, true}) {
            for (std::size_t p = 0; p < ports_.size(); ++p) {
                const PortKind kind = ports_[p].kind;
                if ((kind == PortKind::controlIn && !output) || (kind == PortKind::controlOut && output)) {
                    Parameter& slot = parameters_[parameter++];
                    slot.port = p;
                    slot.minimum = ports_[p].minimum;
                    slot.maximum = ports_[p].maximum;
                    slot.defaultValue = ports_[p].defaultValue;
                    slot.output = output;
                    slot.plain.store(ports_[p].defaultValue);
                }
            }
        }
        for (std::size_t p = 0; p < ports_.size(); ++p) {
            if (ports_[p].kind == PortKind::controlOut) {
                const LilvPort* port = lilv_plugin_get_port_by_index(plugin_, ports_[p].index);
                if (lilv_port_has_property(plugin_, port, world_->reportsLatency) ||
                    portDesignated(port, world_->latencyDesignation)) {
                    latencyPort_ = static_cast<int>(p);
                }
            }
        }

        instance_ = lilv_plugin_instantiate(plugin_, static_cast<double>(sampleRate_), features_.data());
        if (instance_ == nullptr) {
            throw PluginError("plugin_load_failed", "the LV2 plugin " + uid_ + " did not instantiate");
        }
        state_ = static_cast<const LV2_State_Interface*>(lilv_instance_get_extension_data(instance_, LV2_STATE__interface));
        // Ports that keep their buffer for the instance's life.
        for (std::size_t p = 0; p < ports_.size(); ++p) {
            switch (ports_[p].kind) {
                case PortKind::controlIn:
                case PortKind::controlOut:
                    lilv_instance_connect_port(instance_, ports_[p].index, &values_[p]);
                    break;
                case PortKind::atomIn:
                    lilv_instance_connect_port(instance_, ports_[p].index, atomIn_.data());
                    break;
                case PortKind::atomOut:
                    lilv_instance_connect_port(instance_, ports_[p].index, atomOut_.data());
                    break;
                case PortKind::cvIn:
                    lilv_instance_connect_port(instance_, ports_[p].index, zeros_.data());
                    break;
                case PortKind::cvOut:
                    lilv_instance_connect_port(instance_, ports_[p].index, discard_.data());
                    break;
                case PortKind::optional:
                    lilv_instance_connect_port(instance_, ports_[p].index, nullptr);
                    break;
                default:
                    break;
            }
        }
        lilv_instance_activate(instance_);
        // Where the plugin's latency starts: one silent block says.
        silentBlock(false);
    }

    ~Lv2Instance() override {
        if (instance_ != nullptr) {
            lilv_instance_deactivate(instance_);
            lilv_instance_free(instance_);
        }
    }

    Lv2Instance(const Lv2Instance&) = delete;
    Lv2Instance& operator=(const Lv2Instance&) = delete;

    // ---- PluginInstance ----

    PluginCapabilities capabilities() const override {
        PluginCapabilities capabilities;
        capabilities.sampleAccurateParameters = false;
        capabilities.midiInput = midiInput_;
        capabilities.midiOutput = midiOutput_;
        capabilities.sidechain = false;
        capabilities.variableLatency = latencyPort_ >= 0;
        capabilities.editor = false;
        return capabilities;
    }
    int latencyFrames() const override { return latency_.load(std::memory_order_acquire); }
    int tailFrames() const override { return 0; }

    void process(const AudioBufferView& input, const AudioBufferView& output, EventList events) noexcept override {
        inProcess_.fetch_add(1, std::memory_order_seq_cst);
        if (holds_.load(std::memory_order_seq_cst) > 0 || output.frames > maxBlock_) {
            passThrough(input, output);
            oweNoteOffs(owed_, events);
            inProcess_.fetch_sub(1, std::memory_order_seq_cst);
            return;
        }
        lastBlockNanos_.store(nowNanos(), std::memory_order_relaxed);
        processCalls_.fetch_add(1, std::memory_order_acq_rel);
        const int frames = output.frames;
        for (const Parameter& slot : parameters_) {
            if (!slot.output) {
                values_[slot.port] = slot.plain.load(std::memory_order_relaxed);
            }
        }
        for (const BlockEvent& event : events) {
            if (event.kind == BlockEventKind::parameterValue && event.data0 < parameters_.size() &&
                !parameters_[event.data0].output) {
                Parameter& slot = parameters_[event.data0];
                const float plain = slot.plainOf(event.value);
                values_[slot.port] = plain;
                slot.plain.store(plain, std::memory_order_relaxed);
            }
        }
        for (std::size_t c = 0; c < audioIn_.size(); ++c) {
            float* copy = inputCopies_[c].data();
            if (static_cast<int>(c) < input.channelCount) {
                std::copy(input.channel(static_cast<int>(c)), input.channel(static_cast<int>(c)) + frames, copy);
            } else {
                std::fill(copy, copy + frames, 0.0f);
            }
            lilv_instance_connect_port(instance_, ports_[audioIn_[c]].index, copy);
        }
        for (std::size_t c = 0; c < audioOut_.size(); ++c) {
            float* target = static_cast<int>(c) < output.channelCount ? output.channel(static_cast<int>(c)) : discard_.data();
            lilv_instance_connect_port(instance_, ports_[audioOut_[c]].index, target);
        }
        fillInputSequence(events, frames);
        prepareOutputSequence();
        lilv_instance_run(instance_, static_cast<std::uint32_t>(frames));
        for (int c = static_cast<int>(audioOut_.size()); c < output.channelCount; ++c) {
            std::fill(output.channel(c), output.channel(c) + frames, 0.0f);
        }
        readOutputs(true);
        countOutputSequence();
        inProcess_.fetch_sub(1, std::memory_order_seq_cst);
    }

    void setBlocksComing(bool coming) override { blocksComing_.store(coming ? 1 : 0, std::memory_order_release); }

    std::uint64_t midiOutputOverflows() const noexcept override { return overflows_.load(std::memory_order_relaxed); }
    std::uint64_t midiOutputSysex() const noexcept override { return sysex_.load(std::memory_order_relaxed); }
    PluginControl& control() override { return *this; }

    // ---- PluginControl ----

    std::vector<std::uint8_t> getState() override {
        const Pause pause(*this);
        std::vector<std::uint8_t> payload;
        appendLittleEndian<std::uint32_t>(payload, kPayloadVersion);
        std::uint32_t controls = 0;
        for (const Parameter& slot : parameters_) {
            controls += slot.output ? 0 : 1;
        }
        appendLittleEndian<std::uint32_t>(payload, controls);
        for (const Parameter& slot : parameters_) {
            if (!slot.output) {
                appendString(payload, ports_[slot.port].symbol);
                appendFloat(payload, slot.plain.load());
            }
        }
        std::vector<SavedProperty> saved;
        if (state_ != nullptr && state_->save != nullptr) {
            SaveContext context{this, &saved};
            const LV2_State_Status status = state_->save(lilv_instance_get_handle(instance_), &Lv2Instance::store,
                                                         &context, LV2_STATE_IS_POD | LV2_STATE_IS_PORTABLE,
                                                         features_.data());
            if (status != LV2_STATE_SUCCESS) {
                throw PluginError("bad_state", "the LV2 plugin " + uid_ + " did not save its state");
            }
        }
        appendLittleEndian<std::uint32_t>(payload, static_cast<std::uint32_t>(saved.size()));
        for (const SavedProperty& property : saved) {
            appendString(payload, property.key);
            appendString(payload, property.type);
            appendLittleEndian<std::uint32_t>(payload, property.flags);
            appendLittleEndian<std::uint32_t>(payload, static_cast<std::uint32_t>(property.value.size()));
            payload.insert(payload.end(), property.value.begin(), property.value.end());
        }
        return wrapPluginState(uid_, payload);
    }

    void setState(const std::vector<std::uint8_t>& blob) override {
        // Read all of it before anything changes: a bad blob leaves the instance as it was.
        Reader reader(unwrapPluginState(blob, uid_));
        if (reader.u32() != kPayloadVersion) {
            throw PluginError("bad_state", "unknown LV2 plugin state version");
        }
        std::vector<std::pair<std::size_t, float>> controls;
        for (std::uint32_t n = reader.u32(), i = 0; i < n; ++i) {
            const std::string symbol = reader.string();
            const float value = reader.f32();
            // A blob is a file of the session: its values are checked as a caller's are.
            // One that is no number is refused whole; one outside the port's range is
            // held to it, as setParameter holds a value.
            if (!std::isfinite(value)) {
                throw PluginError("bad_state", "the LV2 plugin state holds a value that is not a number for " + symbol);
            }
            for (std::size_t s = 0; s < parameters_.size(); ++s) {
                if (!parameters_[s].output && ports_[parameters_[s].port].symbol == symbol) {
                    controls.emplace_back(s, parameters_[s].inRange(value));
                }
            }
        }
        std::vector<SavedProperty> properties;
        for (std::uint32_t n = reader.u32(), i = 0; i < n; ++i) {
            SavedProperty property;
            property.key = reader.string();
            property.type = reader.string();
            property.flags = reader.u32();
            property.value = reader.bytes();
            properties.push_back(std::move(property));
        }
        if (!reader.done()) {
            throw PluginError("bad_state", "trailing bytes in the LV2 plugin state");
        }
        const Pause pause(*this);
        for (const auto& [slot, value] : controls) {
            parameters_[slot].plain.store(value);
            values_[parameters_[slot].port] = value;
        }
        if (state_ != nullptr && state_->restore != nullptr) {
            RestoreContext context{this, &properties, {}};
            const LV2_State_Status status = state_->restore(lilv_instance_get_handle(instance_), &Lv2Instance::retrieve,
                                                            &context, 0, features_.data());
            if (status != LV2_STATE_SUCCESS) {
                throw PluginError("bad_state", "the LV2 plugin " + uid_ + " refused its state");
            }
        }
        if (!blocksComing()) {
            silentBlock(true);
        }
    }

    std::vector<PluginParameterInfo> parameters() const override {
        std::vector<PluginParameterInfo> out;
        for (const Parameter& slot : parameters_) {
            const Port& port = ports_[slot.port];
            out.push_back({port.symbol, port.name.empty() ? port.symbol : port.name, slot.normalized(slot.defaultValue),
                           !slot.output});
        }
        return out;
    }

    double getParameter(int index) const override {
        const Parameter& slot = parameterAt(index);
        return slot.normalized(slot.plain.load(std::memory_order_relaxed));
    }

    void setParameter(int index, double value) override {
        Parameter& slot = parameterAt(index);
        if (slot.output) {
            throw PluginError("bad_parameter", "the LV2 port " + ports_[slot.port].symbol + " is an output");
        }
        slot.plain.store(slot.plainOf(value), std::memory_order_relaxed);
        if (latencyPort_ < 0) {
            return;
        }
        // The plugin's latency follows the value by the time this returns. While
        // blocks are coming, the second one to start from here runs with it (the one
        // in flight may have read the value before) and reports a change; when none
        // comes, a silent block under a pause runs the plugin here.
        const std::uint64_t calls = processCalls_.load(std::memory_order_acquire);
        while (blocksComing() && processCalls_.load(std::memory_order_acquire) < calls + 2) {
            std::this_thread::yield();
        }
        if (processCalls_.load(std::memory_order_acquire) < calls + 2) {
            const Pause pause(*this);
            silentBlock(true);
        }
    }

    void openEditor(EditorOwner) override {
        throw PluginError("editor_failed", "the headless host shows no LV2 editors");
    }
    void closeEditor() override {}
    bool editorOpen() const override { return false; }
    std::uintptr_t editorNativeHandle() const override { return 0; }

    void setEventSink(std::function<void(const PluginEvent&)> sink) override {
        const Pause pause(*this);
        sink_ = std::move(sink);
    }

    void pollStale() override {}

private:
    struct SavedProperty {
        std::string key;
        std::string type;
        std::uint32_t flags = 0;
        std::vector<std::uint8_t> value;
    };
    struct SaveContext {
        Lv2Instance* self;
        std::vector<SavedProperty>* saved;
    };
    struct RestoreContext {
        Lv2Instance* self;
        const std::vector<SavedProperty>* properties;
        std::vector<std::uint8_t> scratch;
    };

    // Holds process() out (it passes input through dry) until destroyed, after the
    // block in flight has returned. Nests.
    class Pause {
    public:
        explicit Pause(Lv2Instance& owner) : owner_(owner) {
            owner_.holds_.fetch_add(1, std::memory_order_seq_cst);
            while (owner_.inProcess_.load(std::memory_order_seq_cst) != 0) {
                std::this_thread::yield();
            }
        }
        ~Pause() { owner_.holds_.fetch_sub(1, std::memory_order_seq_cst); }
        Pause(const Pause&) = delete;
        Pause& operator=(const Pause&) = delete;

    private:
        Lv2Instance& owner_;
    };

    static LV2_State_Status store(LV2_State_Handle handle, std::uint32_t key, const void* value, std::size_t size,
                                  std::uint32_t type, std::uint32_t flags) {
        auto* context = static_cast<SaveContext*>(handle);
        if ((flags & LV2_STATE_IS_POD) == 0) {
            return LV2_STATE_ERR_BAD_FLAGS;
        }
        UridTable& urids = *context->self->world_->urids;
        const char* keyUri = urids.unmap(key);
        const char* typeUri = urids.unmap(type);
        if (keyUri == nullptr || typeUri == nullptr) {
            return LV2_STATE_ERR_UNKNOWN;
        }
        SavedProperty property;
        property.key = keyUri;
        property.type = typeUri;
        property.flags = flags;
        const auto* bytes = static_cast<const std::uint8_t*>(value);
        property.value.assign(bytes, bytes + size);
        context->saved->push_back(std::move(property));
        return LV2_STATE_SUCCESS;
    }

    static const void* retrieve(LV2_State_Handle handle, std::uint32_t key, std::size_t* size, std::uint32_t* type,
                                std::uint32_t* flags) {
        auto* context = static_cast<RestoreContext*>(handle);
        UridTable& urids = *context->self->world_->urids;
        const char* keyUri = urids.unmap(key);
        if (keyUri == nullptr) {
            return nullptr;
        }
        for (const SavedProperty& property : *context->properties) {
            if (property.key == keyUri) {
                if (size != nullptr) {
                    *size = property.value.size();
                }
                if (type != nullptr) {
                    *type = urids.map(property.type.c_str());
                }
                if (flags != nullptr) {
                    *flags = property.flags;
                }
                return property.value.data();
            }
        }
        return nullptr;
    }

    std::size_t countParameters() const {
        std::size_t count = 0;
        for (const Port& port : ports_) {
            count += port.kind == PortKind::controlIn || port.kind == PortKind::controlOut ? 1 : 0;
        }
        return count;
    }

    Parameter& parameterAt(int index) {
        if (index < 0 || static_cast<std::size_t>(index) >= parameters_.size()) {
            throw PluginError("bad_parameter", "no parameter " + std::to_string(index) + " in " + uid_);
        }
        return parameters_[static_cast<std::size_t>(index)];
    }
    const Parameter& parameterAt(int index) const { return const_cast<Lv2Instance*>(this)->parameterAt(index); }

    bool portDesignated(const LilvPort* port, const LilvNode* what) const {
        LilvNodes* designations = lilv_port_get_value(plugin_, port, world_->designation);
        bool found = false;
        LILV_FOREACH(nodes, i, designations) {
            found = found || lilv_node_equals(lilv_nodes_get(designations, i), what);
        }
        lilv_nodes_free(designations);
        return found;
    }

    static std::int64_t nowNanos() noexcept {
        return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
            .count();
    }

    // What the driver said, else whether a block ran lately.
    bool blocksComing() const {
        const int told = blocksComing_.load(std::memory_order_acquire);
        if (told >= 0) {
            return told == 1;
        }
        const std::int64_t last = lastBlockNanos_.load(std::memory_order_relaxed);
        return last != 0 && nowNanos() - last < std::chrono::nanoseconds(kBlocksComingWindow).count();
    }

    void passThrough(const AudioBufferView& input, const AudioBufferView& output) noexcept {
        for (int c = 0; c < output.channelCount; ++c) {
            float* out = output.channel(c);
            if (c < input.channelCount) {
                const float* in = input.channel(c);
                if (in != out) {
                    std::copy(in, in + output.frames, out);
                }
            } else {
                std::fill(out, out + output.frames, 0.0f);
            }
        }
    }

    LV2_Atom_Sequence* inputSequence() noexcept { return reinterpret_cast<LV2_Atom_Sequence*>(atomIn_.data()); }
    LV2_Atom_Sequence* outputSequence() noexcept { return reinterpret_cast<LV2_Atom_Sequence*>(atomOut_.data()); }

    bool appendMidi(int offset, const std::uint8_t* bytes, std::uint32_t length) noexcept {
        LV2_Atom_Sequence* sequence = inputSequence();
        const std::uint32_t need = static_cast<std::uint32_t>(sizeof(LV2_Atom_Event)) + lv2_atom_pad_size(length);
        if (sizeof(LV2_Atom) + sequence->atom.size + need > kAtomInputBytes) {
            return false;
        }
        auto* event = reinterpret_cast<LV2_Atom_Event*>(reinterpret_cast<std::uint8_t*>(&sequence->body) +
                                                        lv2_atom_pad_size(sequence->atom.size));
        event->time.frames = offset;
        event->body.type = uridMidiEvent_;
        event->body.size = length;
        std::memcpy(event + 1, bytes, length);
        sequence->atom.size += need;
        return true;
    }

    static std::uint32_t midiLength(std::uint8_t status) noexcept {
        const std::uint8_t kind = status & 0xF0;
        return kind == 0xC0 || kind == 0xD0 ? 2 : 3;
    }

    void fillInputSequence(EventList events, int frames) noexcept {
        LV2_Atom_Sequence* sequence = inputSequence();
        sequence->atom.type = uridSequence_;
        sequence->atom.size = sizeof(LV2_Atom_Sequence_Body);
        sequence->body.unit = 0;
        sequence->body.pad = 0;
        if (atomInPort_ < 0 || !midiInput_) {
            owed_ = HeldNotes{};
            return;
        }
        // Note-offs a held-out block owed go first (interfaces.hpp, process()).
        owed_.releaseAll(0, HeldNotes::kKeys, [&](const BlockEvent& off) {
            const std::uint8_t bytes[3] = {midiStatus(off), midiData1(off), midiData2(off)};
            appendMidi(0, bytes, 3);
        });
        for (const BlockEvent& event : events) {
            if (event.kind != BlockEventKind::midi) {
                continue;
            }
            const std::uint8_t bytes[3] = {midiStatus(event), midiData1(event), midiData2(event)};
            if (!appendMidi(std::clamp(event.sampleOffset, 0, std::max(frames - 1, 0)), bytes, midiLength(bytes[0]))) {
                break;
            }
        }
    }

    void prepareOutputSequence() noexcept {
        LV2_Atom_Sequence* sequence = outputSequence();
        sequence->atom.type = uridChunk_;
        sequence->atom.size = static_cast<std::uint32_t>(kAtomOutputBytes - sizeof(LV2_Atom));
    }

    void countOutputSequence() noexcept {
        if (atomOutPort_ < 0) {
            return;
        }
        const LV2_Atom_Sequence* sequence = outputSequence();
        if (sequence->atom.type != uridSequence_ || sequence->atom.size > kAtomOutputBytes - sizeof(LV2_Atom)) {
            return;
        }
        std::uint64_t events = 0;
        std::uint64_t sysex = 0;
        LV2_ATOM_SEQUENCE_FOREACH(sequence, event) {
            ++events;
            if (event->body.type == uridMidiEvent_ && event->body.size > 0 &&
                *reinterpret_cast<const std::uint8_t*>(event + 1) == 0xF0) {
                ++sysex;
            }
        }
        if (sysex > 0) {
            sysex_.fetch_add(sysex, std::memory_order_relaxed);
        }
        if (events > static_cast<std::uint64_t>(kMaxBlockOutputEvents)) {
            overflows_.fetch_add(1, std::memory_order_relaxed);
        }
    }

    // Control outputs to the control side, and a latency change to the sink.
    void readOutputs(bool report) noexcept {
        for (Parameter& slot : parameters_) {
            if (slot.output) {
                slot.plain.store(values_[slot.port], std::memory_order_relaxed);
            }
        }
        if (latencyPort_ < 0) {
            return;
        }
        const float reported = values_[static_cast<std::size_t>(latencyPort_)];
        const int frames = std::isfinite(reported) && reported > 0.0f ? static_cast<int>(std::lrint(reported)) : 0;
        if (frames != latency_.exchange(frames, std::memory_order_acq_rel) && report && sink_) {
            PluginEvent event;
            event.kind = PluginEvent::Kind::latencyChanged;
            event.latencyFrames = frames;
            sink_(event);
        }
    }

    // One block of silence on this thread, under a pause or before any process():
    // the plugin's outputs, latency included, then say where the control side left it.
    void silentBlock(bool report) {
        for (const Parameter& slot : parameters_) {
            if (!slot.output) {
                values_[slot.port] = slot.plain.load();
            }
        }
        for (const std::size_t p : audioIn_) {
            lilv_instance_connect_port(instance_, ports_[p].index, zeros_.data());
        }
        for (const std::size_t p : audioOut_) {
            lilv_instance_connect_port(instance_, ports_[p].index, discard_.data());
        }
        fillInputSequence({}, kSilentBlockFrames);
        prepareOutputSequence();
        lilv_instance_run(instance_, kSilentBlockFrames);
        readOutputs(report);
    }

    std::shared_ptr<World> world_;
    const LilvPlugin* plugin_;
    std::string uid_;
    std::vector<Port> ports_;
    std::int64_t sampleRate_;
    int maxBlock_;
    std::vector<Parameter> parameters_;
    LilvInstance* instance_ = nullptr;
    const LV2_State_Interface* state_ = nullptr;

    LV2_URID uridSequence_ = 0;
    LV2_URID uridChunk_ = 0;
    LV2_URID uridMidiEvent_ = 0;
    LV2_URID uridInt_ = 0;
    LV2_URID uridFloat_ = 0;
    float rateOption_ = 0.0f;
    std::int32_t minBlockOption_ = 0;
    std::int32_t maxBlockOption_ = 0;
    std::int32_t nominalBlockOption_ = 0;
    std::int32_t sequenceSizeOption_ = 0;
    std::vector<LV2_Options_Option> options_;
    LV2_URID_Map map_{};
    LV2_URID_Unmap unmap_{};
    LV2_Feature mapFeature_{};
    LV2_Feature unmapFeature_{};
    LV2_Feature optionsFeature_{};
    LV2_Feature boundedFeature_{};
    std::vector<const LV2_Feature*> features_;

    std::vector<float> values_;  // every port's control value, by port
    std::vector<float> zeros_;
    std::vector<float> discard_;
    std::vector<std::vector<float>> inputCopies_;
    std::vector<std::uint64_t> atomIn_;
    std::vector<std::uint64_t> atomOut_;
    std::vector<std::size_t> audioIn_;
    std::vector<std::size_t> audioOut_;
    int atomInPort_ = -1;
    int atomOutPort_ = -1;
    int latencyPort_ = -1;
    bool midiInput_ = false;
    bool midiOutput_ = false;

    std::atomic<int> latency_{0};
    std::atomic<int> holds_{0};
    std::atomic<int> inProcess_{0};
    std::atomic<int> blocksComing_{-1};
    std::atomic<std::int64_t> lastBlockNanos_{0};
    std::atomic<std::uint64_t> processCalls_{0};  // blocks the plugin ran in
    std::atomic<std::uint64_t> overflows_{0};
    std::atomic<std::uint64_t> sysex_{0};
    HeldNotes owed_;
    std::function<void(const PluginEvent&)> sink_;
};

// The ports, checked against what this host connects.
std::vector<Port> describePorts(World& world, const LilvPlugin* plugin, const std::string& uid) {
    const std::uint32_t count = lilv_plugin_get_num_ports(plugin);
    std::vector<float> minimums(count), maximums(count), defaults(count);
    lilv_plugin_get_port_ranges_float(plugin, minimums.data(), maximums.data(), defaults.data());
    std::vector<Port> ports;
    int audioIn = 0;
    int audioOut = 0;
    for (std::uint32_t i = 0; i < count; ++i) {
        const LilvPort* lilvPort = lilv_plugin_get_port_by_index(plugin, i);
        Port port;
        port.index = i;
        port.symbol = text(lilv_port_get_symbol(plugin, lilvPort));
        OwnedNode name(lilv_port_get_name(plugin, lilvPort));
        port.name = text(name.node);
        const bool input = lilv_port_is_a(plugin, lilvPort, world.inputPort);
        const bool output = lilv_port_is_a(plugin, lilvPort, world.outputPort);
        if (lilv_port_is_a(plugin, lilvPort, world.audioPort) && (input || output)) {
            port.kind = input ? PortKind::audioIn : PortKind::audioOut;
            (input ? audioIn : audioOut) += 1;
        } else if (lilv_port_is_a(plugin, lilvPort, world.controlPort) && (input || output)) {
            port.kind = input ? PortKind::controlIn : PortKind::controlOut;
            port.minimum = std::isnan(minimums[i]) ? 0.0f : minimums[i];
            port.maximum = std::isnan(maximums[i]) ? std::max(1.0f, port.minimum) : maximums[i];
            port.defaultValue = std::isnan(defaults[i]) ? port.minimum : defaults[i];
        } else if (lilv_port_is_a(plugin, lilvPort, world.atomPort) && (input || output)) {
            port.kind = input ? PortKind::atomIn : PortKind::atomOut;
            port.midi = lilv_port_supports_event(plugin, lilvPort, world.midiEvent);
        } else if (lilv_port_is_a(plugin, lilvPort, world.cvPort) && (input || output)) {
            port.kind = input ? PortKind::cvIn : PortKind::cvOut;
        } else if (lilv_port_has_property(plugin, lilvPort, world.connectionOptional)) {
            port.kind = PortKind::optional;
        } else {
            throw PluginError("plugin_load_failed", "the LV2 plugin " + uid + " has a port this host cannot connect: " +
                                                        port.symbol);
        }
        ports.push_back(std::move(port));
    }
    if (audioIn > kMaxChannels || audioOut > kMaxChannels) {
        throw PluginError("plugin_load_failed", "the LV2 plugin " + uid + " has more than " +
                                                    std::to_string(kMaxChannels) + " audio channels one way");
    }
    return ports;
}

void requireSupported(World& world, const LilvPlugin* plugin, const std::string& uid) {
    static const std::set<std::string> features{LV2_URID__map, LV2_URID__unmap, LV2_OPTIONS__options,
                                                LV2_BUF_SIZE__boundedBlockLength};
    LilvNodes* required = lilv_plugin_get_required_features(plugin);
    std::string missing;
    LILV_FOREACH(nodes, i, required) {
        const std::string feature = text(lilv_nodes_get(required, i));
        if (features.count(feature) == 0) {
            missing += (missing.empty() ? "" : ", ") + feature;
        }
    }
    lilv_nodes_free(required);
    static const std::set<std::string> options{LV2_PARAMETERS__sampleRate, LV2_BUF_SIZE__minBlockLength,
                                               LV2_BUF_SIZE__maxBlockLength, LV2_BUF_SIZE__nominalBlockLength,
                                               LV2_BUF_SIZE__sequenceSize};
    LilvNodes* requiredOptions = lilv_world_find_nodes(world.world, lilv_plugin_get_uri(plugin), world.requiredOption,
                                                       nullptr);
    LILV_FOREACH(nodes, i, requiredOptions) {
        const std::string option = text(lilv_nodes_get(requiredOptions, i));
        if (options.count(option) == 0) {
            missing += (missing.empty() ? "" : ", ") + option;
        }
    }
    lilv_nodes_free(requiredOptions);
    if (!missing.empty()) {
        throw PluginError("plugin_load_failed", "the LV2 plugin " + uid + " needs what this host does not supply: " +
                                                    missing);
    }
}

// Where bundles are looked for without being named: LV2_PATH, else the path lilv is
// built with (SiannLv2.cmake). A leading ~ is the home directory.
std::vector<std::string> systemDirectories() {
    const char* set = std::getenv("LV2_PATH");
    const std::string path = set != nullptr && *set != '\0' ? set : "~/.lv2:/usr/local/lib/lv2:/usr/lib/lv2";
    std::vector<std::string> out;
    std::size_t at = 0;
    while (at <= path.size()) {
        const std::size_t end = std::min(path.find(':', at), path.size());
        std::string one = path.substr(at, end - at);
        at = end + 1;
        if (one.empty()) {
            continue;
        }
        if (one[0] == '~' && (one.size() == 1 || one[1] == '/')) {
            const char* home = std::getenv("HOME");
            if (home == nullptr || *home == '\0') {
                continue;
            }
            one = home + one.substr(1);
        }
        out.push_back(std::move(one));
    }
    return out;
}

// The bundles a directory names: itself when it holds a manifest, else each of its
// directories that does. Canonical, so a linked bundle is judged where it is.
std::vector<fs::path> bundlesUnder(const std::string& directory) {
    std::vector<fs::path> out;
    std::error_code ec;
    const fs::path root = World::canonicalDirectory(directory);
    if (!fs::is_directory(root, ec)) {
        return out;
    }
    if (fs::exists(root / "manifest.ttl", ec)) {
        out.push_back(root);
        return out;
    }
    for (fs::directory_iterator entry(root, ec), end; !ec && entry != end; entry.increment(ec)) {
        std::error_code entryError;
        if (entry->is_directory(entryError) && fs::exists(entry->path() / "manifest.ttl", entryError)) {
            out.push_back(World::canonicalDirectory(utf8(entry->path())));
        }
    }
    return out;
}

// The library lilv opens for `plugin`, which must be a file of the bundle: canonical,
// inside the bundle's directory, and not refused. A manifest names its binary with
// any URI it likes, and a link inside the bundle can lead anywhere; the registry
// approved the bundle's path, so nothing outside it runs (Protocol v0 item 21). The
// file is checked here and opened by lilv a moment later: someone who can write
// into the approved bundle between the two already holds the code that runs.
void requireLibraryInBundle(const LilvPlugin* plugin, const fs::path& bundle, const std::string& uid,
                            const Lv2PluginHost::PathRefusal& refusal) {
    const auto refuse = [&](const std::string& why) {
        throw PluginError("plugin_load_failed", "the LV2 plugin " + uid + " in " + utf8(bundle) + " does not load: " + why);
    };
    const LilvNode* library = lilv_plugin_get_library_uri(plugin);
    if (library == nullptr || !lilv_node_is_uri(library)) {
        refuse("it names no lv2:binary");
    }
    char* hostname = nullptr;
    char* parsed = lilv_file_uri_parse(lilv_node_as_uri(library), &hostname);
    const std::string file = parsed != nullptr ? parsed : "";
    const std::string host = hostname != nullptr ? hostname : "";
    lilv_free(parsed);
    lilv_free(hostname);
    if (file.empty() || !host.empty()) {
        refuse("its lv2:binary " + text(library) + " is no file of this machine");
    }
    std::error_code ec;
    const fs::path canonical = fs::canonical(fs::path(file), ec);
    if (ec || !fs::is_regular_file(canonical, ec)) {
        refuse("its lv2:binary " + file + " is no file");
    }
    const fs::path relative = canonical.lexically_relative(bundle);
    if (relative.empty() || relative.is_absolute() || *relative.begin() == ".." || *relative.begin() == ".") {
        refuse("its lv2:binary " + utf8(canonical) + " is outside the bundle");
    }
    if (refusal) {
        if (const auto reason = refusal(utf8(canonical))) {
            refuse("its lv2:binary " + utf8(canonical) + " is refused (" + *reason + ")");
        }
    }
}

}  // namespace

Lv2PluginHost::Lv2PluginHost() : urids_(std::make_shared<Urids>()) {}

Lv2PluginHost::~Lv2PluginHost() = default;

void Lv2PluginHost::setPathRefusal(PathRefusal refusal) {
    refusal_ = std::move(refusal);
}

std::vector<PluginDescriptor> Lv2PluginHost::scan(const std::vector<std::string>& extraDirectories) {
    std::set<fs::path> bundles;  // each once, in an order that does not depend on the directories'
    std::vector<std::string> directories = systemDirectories();
    directories.insert(directories.end(), extraDirectories.begin(), extraDirectories.end());
    for (const std::string& directory : directories) {
        for (fs::path& bundle : bundlesUnder(directory)) {
            bundles.insert(std::move(bundle));
        }
    }
    // One descriptor per plugin: its URI is known from the Turtle, without running
    // code, and each plugin of a bundle is an install of its own.
    std::vector<PluginDescriptor> out;
    for (const fs::path& bundle : bundles) {
        // A refused bundle (inside the session's bundle, on a share) is not read at all.
        if (refusal_ && refusal_(utf8(bundle))) {
            continue;
        }
        World world(urids_, bundle);
        for (const LilvPlugin* plugin : world.plugins()) {
            out.push_back(world.describe(plugin, false));
        }
    }
    return out;
}

std::vector<PluginDescriptor> Lv2PluginHost::scanPath(const std::string& path) {
    std::error_code ec;
    const fs::path bundle = World::canonicalDirectory(path);
    if (!fs::exists(bundle, ec)) {
        throw PluginError("plugin_not_found", "no LV2 bundle at " + path);
    }
    if (!fs::is_directory(bundle, ec) || !fs::exists(bundle / "manifest.ttl", ec)) {
        throw PluginError("plugin_load_failed", path + " is no LV2 bundle (no manifest.ttl)");
    }
    if (refusal_) {
        if (const auto reason = refusal_(utf8(bundle))) {
            throw PluginError("plugin_load_failed", "the LV2 bundle " + path + " is refused (" + *reason + ")");
        }
    }
    World world(urids_, bundle);
    std::vector<PluginDescriptor> out;
    for (const LilvPlugin* plugin : world.plugins()) {
        out.push_back(world.describe(plugin, true));
    }
    if (out.empty()) {
        throw PluginError("plugin_load_failed", "the LV2 bundle " + path + " holds no plugin");
    }
    return out;
}

std::unique_ptr<PluginInstance> Lv2PluginHost::instantiate(const PluginDescriptor& descriptor, std::int64_t sampleRate,
                                                           int maxBlockFrames) {
    if (descriptor.path.empty()) {
        throw PluginError("plugin_not_found", "an LV2 plugin is loaded from its bundle, and the descriptor has no path");
    }
    std::error_code ec;
    const fs::path bundle = World::canonicalDirectory(descriptor.path);
    if (!fs::is_directory(bundle, ec) || !fs::exists(bundle / "manifest.ttl", ec)) {
        throw PluginError("plugin_not_found", "no LV2 bundle at " + descriptor.path);
    }
    if (refusal_) {
        if (const auto reason = refusal_(utf8(bundle))) {
            throw PluginError("plugin_load_failed", "the LV2 bundle " + descriptor.path + " is refused (" + *reason + ")");
        }
    }
    // A world of this instance's own, holding the named bundle and no other: what
    // another bundle says of the plugin cannot reach it.
    auto world = std::make_shared<World>(urids_, bundle);
    const std::vector<const LilvPlugin*> inBundle = world->plugins();
    const LilvPlugin* chosen = nullptr;
    if (descriptor.uid.empty()) {
        if (inBundle.size() > 1) {
            throw PluginError("plugin_not_found", descriptor.path + " holds " + std::to_string(inBundle.size()) +
                                                      " LV2 plugins, and the descriptor names none of them");
        }
        chosen = inBundle.empty() ? nullptr : inBundle.front();
    }
    for (const LilvPlugin* plugin : inBundle) {
        if (chosen == nullptr && text(lilv_plugin_get_uri(plugin)) == descriptor.uid) {
            chosen = plugin;
        }
    }
    if (chosen == nullptr) {
        throw PluginError("plugin_not_found", "no LV2 plugin " + (descriptor.uid.empty() ? std::string("at all")
                                                                                          : descriptor.uid) +
                                                  " in " + descriptor.path);
    }
    const std::string uid = text(lilv_plugin_get_uri(chosen));
    requireSupported(*world, chosen, uid);
    std::vector<Port> ports = describePorts(*world, chosen, uid);
    requireLibraryInBundle(chosen, bundle, uid, refusal_);
    return std::make_unique<Lv2Instance>(std::move(world), chosen, std::move(ports), sampleRate, maxBlockFrames);
}

}  // namespace siann::host
