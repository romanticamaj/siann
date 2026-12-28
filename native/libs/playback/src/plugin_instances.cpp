#include "siann/playback/plugin_instances.hpp"

#include <algorithm>
#include <utility>

#include "siann/host/plugin_error.hpp"
#include "siann/io/durable_file.hpp"

namespace siann::playback {

namespace {

// The registered install's path, never the slot's: the slot only names the uid.
host::PluginDescriptor descriptorOf(const model::PluginSlot& slot, const host::PluginInstall& install) {
    host::PluginDescriptor descriptor;
    descriptor.format = slot.format;
    descriptor.uid = slot.uid;
    descriptor.name = slot.name;
    descriptor.path = install.path;
    return descriptor;
}

}  // namespace

std::filesystem::path blobPath(const std::filesystem::path& bundle, const std::string& stateBlob) {
    if (!model::isStateBlobHash(stateBlob)) {
        throw host::PluginError("bad_state", "a state blob must be sha256:<64 lowercase hex>, not " + stateBlob);
    }
    constexpr std::string_view prefix = "sha256:";
    return bundle / "blobs" / stateBlob.substr(prefix.size());
}

LoadedPlugin loadPlugin(const model::PluginSlot& slot, const PluginHosts& hosts, const host::PluginRegistry* registry,
                        const std::filesystem::path& bundle, std::int64_t sampleRate, int maxBlockFrames) {
    LoadedPlugin loaded;
    const auto host = hosts.find(slot.format);
    if (host == hosts.end() || host->second == nullptr) {
        loaded.error = PluginProblem{"no_plugin_host", "this engine hosts no " + slot.format + " plugins"};
        return loaded;
    }
    const std::optional<std::string> refusal = model::pluginPathRefusal(slot.path, bundle);
    static const host::PluginRegistry nothingRegistered;
    const host::PluginRegistry& installs = registry != nullptr ? *registry : nothingRegistered;
    const host::PluginResolution resolved = installs.resolve(slot.format, slot.uid, slot.path, refusal.value_or(""));
    if (!resolved.install) {
        loaded.error = PluginProblem{resolved.code, resolved.message};
        return loaded;
    }
    // The install's own path too: a library inside the bundle or on a share is
    // never opened, however it came to be registered (Protocol v0 item 21).
    if (const auto installRefusal = model::pluginPathRefusal(resolved.install->path, bundle)) {
        loaded.error = PluginProblem{"plugin_not_registered", "the registered install of " + slot.format +
                                                                  " plugin " + slot.uid + " at " +
                                                                  resolved.install->path + " is refused (" +
                                                                  *installRefusal + ")"};
        return loaded;
    }
    try {
        loaded.instance = host->second->instantiate(descriptorOf(slot, *resolved.install), sampleRate, maxBlockFrames);
    } catch (const host::PluginError& error) {
        loaded.error = PluginProblem{error.code(), error.what()};
        return loaded;
    } catch (const std::exception& error) {
        loaded.error = PluginProblem{"plugin_load_failed", error.what()};
        return loaded;
    }
    if (slot.stateBlob) {
        std::filesystem::path file;
        try {
            file = blobPath(bundle, *slot.stateBlob);
        } catch (const host::PluginError& error) {
            loaded.error = PluginProblem{error.code(), error.what()};  // the default state, nothing read
            return loaded;
        }
        std::error_code ec;
        if (!std::filesystem::exists(file, ec)) {
            loaded.error = PluginProblem{"state_missing", "the state blob " + *slot.stateBlob +
                                                              " is not in the bundle; the plugin has its default state"};
            return loaded;
        }
        try {
            const std::string bytes = io::readFile(file);
            loaded.instance->control().setState(std::vector<std::uint8_t>(bytes.begin(), bytes.end()));
        } catch (const host::PluginError& error) {
            loaded.error = PluginProblem{error.code(), error.what()};
        } catch (const std::exception& error) {
            loaded.error = PluginProblem{"bad_state", error.what()};
        }
    }
    return loaded;
}

// ---- PluginInstanceTable ---------------------------------------------------

PluginInstanceTable::PluginInstanceTable(PluginHosts hosts, const host::PluginRegistry* registry,
                                         std::filesystem::path bundle, std::int64_t sampleRate, int maxBlockFrames,
                                         std::size_t eventCapacity)
    : hosts_(std::move(hosts)),
      registry_(registry),
      bundle_(std::move(bundle)),
      sampleRate_(sampleRate),
      maxBlockFrames_(maxBlockFrames),
      events_(std::max<std::size_t>(eventCapacity, 1)) {}

PluginInstanceTable::~PluginInstanceTable() {
    for (auto& [id, entry] : entries_) {
        if (entry->instance) {
            entry->instance->control().setEventSink(nullptr);
        }
    }
    for (auto& entry : superseded_) {
        if (entry->instance) {
            entry->instance->control().setEventSink(nullptr);
        }
    }
}

// Detaches the entry's sink and forgets its index; the caller destroys it. On
// the control thread, at zero pins.
void PluginInstanceTable::release(Entry& entry) {
    if (entry.instance) {
        entry.instance->control().setEventSink(nullptr);
    }
    byIndex_.erase(entry.index);
}

PluginInstanceTable::Entry& PluginInstanceTable::install(const model::PluginSlot& slot, LoadedPlugin loaded) {
    auto entry = std::make_unique<Entry>();
    entry->slot = slot;
    entry->index = nextIndex_++;
    entry->error = std::move(loaded.error);
    entry->instance = std::move(loaded.instance);
    Entry* raw = entry.get();
    if (raw->instance) {
        // Before any node holds the set: room for a value of every parameter.
        raw->parameters.resize(raw->instance->control().parameters().size());
        // pluginEventAny: the sink pushes and does nothing else (any thread).
        rt::MpscQueue<detail::IndexedPluginEvent>* queue = &events_;
        std::atomic<bool>* resyncFlag = &raw->resync;
        const std::uint64_t index = raw->index;
        raw->instance->control().setEventSink([queue, resyncFlag, index](const host::PluginEvent& event) {
            if (!queue->push(detail::IndexedPluginEvent{index, event})) {
                resyncFlag->store(true, std::memory_order_release);
            }
        });
    }
    byIndex_[raw->index] = raw;
    const auto previous = entries_.find(slot.id);
    if (previous != entries_.end()) {
        if (pinned(previous->second->index)) {
            // A graph still processes it: it goes once that graph retired.
            superseded_.push_back(std::move(previous->second));
        } else {
            release(*previous->second);
        }
    }
    entries_.insert_or_assign(slot.id, std::move(entry));
    return *raw;
}

void PluginInstanceTable::sync(const model::Document& document) {
    std::set<std::string> present;
    for (const model::PluginSlot* slot : document.allPluginSlots()) {
        present.insert(slot->id);
        const auto found = entries_.find(slot->id);
        if (found != entries_.end()) {
            Entry& entry = *found->second;
            const bool samePlugin = entry.slot.format == slot->format && entry.slot.uid == slot->uid &&
                                    entry.slot.path == slot->path && entry.slot.stateBlob == slot->stateBlob;
            if (samePlugin) {
                entry.slot = *slot;  // bypass and name follow the document
                entry.inDocument = true;
                entry.adopted = false;
                keySlot(entry);
                continue;
            }
        }
        keySlot(install(*slot, loadPlugin(*slot, hosts_, registry_, bundle_, sampleRate_, maxBlockFrames_)));
    }
    for (auto& [id, entry] : entries_) {
        entry->inDocument = present.count(id) != 0;
    }
    collect();
}

// m6c-sidechain: the instance's sidechain bus follows the slot's key, before the
// compile asks for the slot's node (engine::keyChannels reads the channels). An
// instance a graph still processes is held out of it meanwhile, as for setState.
void PluginInstanceTable::keySlot(Entry& entry) {
    if (entry.instance) {
        entry.instance->control().setSidechainEnabled(entry.slot.sidechain.has_value());
    }
}

void PluginInstanceTable::adopt(const model::PluginSlot& slot, std::unique_ptr<host::PluginInstance> instance,
                                std::optional<PluginProblem> error) {
    LoadedPlugin loaded;
    loaded.instance = std::move(instance);
    loaded.error = std::move(error);
    // A pinned entry under the same id is superseded, not kept: the slot is
    // this plugin from now on.
    Entry& entry = install(slot, std::move(loaded));
    entry.inDocument = false;
    entry.adopted = true;  // kept until a synced document holds it
}

namespace {

// The ids of an instance's parameters, in index order. Main thread.
std::vector<std::string> parameterIds(host::PluginInstance& instance) {
    std::vector<std::string> ids;
    for (const host::PluginParameterInfo& info : instance.control().parameters()) {
        ids.push_back(info.id);
    }
    return ids;
}

// The slot's lanes on the parameters `ids` lists (m6a-precision); a lane on an
// id the instance does not list evaluates nothing.
std::vector<graph::ParameterLane> parameterLanes(const std::vector<engine::SlotLane>& lanes,
                                                 const std::vector<std::string>& ids) {
    std::vector<graph::ParameterLane> out;
    for (const engine::SlotLane& lane : lanes) {
        const auto found = std::find(ids.begin(), ids.end(), lane.param);
        if (found != ids.end()) {
            out.push_back(graph::ParameterLane{static_cast<std::uint32_t>(found - ids.begin()), lane.curve});
        }
    }
    return out;
}

}  // namespace

std::unique_ptr<graph::Node> PluginInstanceTable::lanedPluginNode(const model::PluginSlot& slot, int channels,
                                                                  const std::vector<engine::SlotLane>& lanes) const {
    auto node = pluginNode(slot, channels);
    if (node != nullptr && !lanes.empty()) {
        auto& plugin = static_cast<graph::PluginNode&>(*node);
        plugin.setLanes(parameterLanes(lanes, parameterIds(plugin.instance())));
    }
    return node;
}

std::unique_ptr<graph::Node> PluginInstanceTable::pluginNode(const model::PluginSlot& slot, int channels) const {
    const auto found = entries_.find(slot.id);
    if (found == entries_.end() || !found->second->instance) {
        return nullptr;
    }
    Entry& entry = *found->second;
    auto node = std::make_unique<graph::PluginNode>(*entry.instance, channels, sampleRate_, true, &graph::steadyNowNanos,
                                                    &entry.timer, &entry.parameters, &entry.heldNotes,
                                                    &entry.inputKeys);
    node->setBypass(slot.bypass);
    node->setKeyChannels(engine::keyChannels(slot, *entry.instance));  // m6c-sidechain
    compiling_.insert(entry.index);
    return node;
}

void PluginInstanceTable::pinCompiled() {
    pending_.push_back(std::move(compiling_));
    compiling_.clear();
    if (blocksComing_) {
        for (const std::uint64_t index : pending_.back()) {
            tell(*byIndex_.at(index), true);
        }
    }
}

void PluginInstanceTable::published(std::uint64_t epoch) {
    if (pending_.empty()) {
        return;
    }
    epochPins_[epoch] = std::move(pending_.front());
    pending_.erase(pending_.begin());
}

void PluginInstanceTable::retired(std::uint64_t epoch) {
    epochPins_.erase(epoch);
    collect();
}

bool PluginInstanceTable::pinned(std::uint64_t index) const {
    for (const auto& [epoch, indices] : epochPins_) {
        if (indices.count(index) != 0) {
            return true;
        }
    }
    for (const auto& indices : pending_) {
        if (indices.count(index) != 0) {
            return true;
        }
    }
    return compiling_.count(index) != 0;
}

std::size_t PluginInstanceTable::pins(std::string_view slotId) const {
    const auto found = entries_.find(slotId);
    if (found == entries_.end()) {
        return 0;
    }
    const std::uint64_t index = found->second->index;
    std::size_t count = 0;
    for (const auto& [epoch, indices] : epochPins_) {
        count += indices.count(index);
    }
    for (const auto& indices : pending_) {
        count += indices.count(index);
    }
    return count;
}

// On the control thread only, at zero pins.
void PluginInstanceTable::collect() {
    for (auto it = entries_.begin(); it != entries_.end();) {
        Entry& entry = *it->second;
        if (!entry.inDocument && !entry.adopted && !pinned(entry.index)) {
            release(entry);
            it = entries_.erase(it);
        } else {
            ++it;
        }
    }
    for (auto it = superseded_.begin(); it != superseded_.end();) {
        if (!pinned((*it)->index)) {
            release(**it);
            it = superseded_.erase(it);
        } else {
            ++it;
        }
    }
}

void PluginInstanceTable::tell(Entry& entry, bool coming) {
    if (entry.instance && entry.blocksComing != coming) {
        entry.instance->setBlocksComing(coming);
        entry.blocksComing = coming;
    }
}

void PluginInstanceTable::setBlocksComing(bool coming) {
    blocksComing_ = coming;
    const auto update = [this, coming](Entry& entry) {
        if (coming ? pinned(entry.index) : entry.blocksComing == std::optional<bool>{true}) {
            tell(entry, coming);
        }
    };
    for (auto& [id, entry] : entries_) {
        update(*entry);
    }
    for (auto& entry : superseded_) {
        update(*entry);
    }
}

void PluginInstanceTable::resync(Entry& entry) {
    if (entry.instance) {
        entry.instance->control().pollStale();
        (void)entry.instance->control().parameters();
    }
}

void PluginInstanceTable::tick() {
    detail::IndexedPluginEvent item;
    while (events_.pop(item)) {
        const auto found = byIndex_.find(item.entry);
        if (found == byIndex_.end()) {
            continue;  // the entry went after its plugin reported
        }
        Entry& entry = *found->second;
        switch (item.event.kind) {
            case host::PluginEvent::Kind::latencyChanged:
                // The node reads latencyFrames() at its next block; the graph
                // reports the change and the driver recompiles.
                break;
            case host::PluginEvent::Kind::restartRequested:
                ++restarts_;
                resync(entry);
                break;
            case host::PluginEvent::Kind::parameterEdited:
                ++parameterEdits_;  // counted and dropped until automation reads them
                break;
            case host::PluginEvent::Kind::failed:
                // The instance passes its input through; the command layer replaces it.
                entry.error = PluginProblem{"plugin_failed", "the plugin failed and passes its input through"};
                break;
        }
    }
    const auto service = [this](Entry& entry) {
        if (entry.resync.exchange(false, std::memory_order_acq_rel)) {
            ++resyncs_;
            resync(entry);
        } else if (entry.instance) {
            entry.instance->control().pollStale();
        }
    };
    for (auto& [id, entry] : entries_) {
        service(*entry);
    }
    for (auto& entry : superseded_) {
        service(*entry);
    }
}

host::PluginInstance* PluginInstanceTable::instance(std::string_view slotId) const noexcept {
    const auto found = entries_.find(slotId);
    return found == entries_.end() ? nullptr : found->second->instance.get();
}

std::size_t PluginInstanceTable::pendingParameterCapacity(std::string_view slotId) const noexcept {
    const auto found = entries_.find(slotId);
    return found == entries_.end() ? 0 : found->second->parameters.capacity();
}

std::optional<bool> PluginInstanceTable::blocksComingTold(std::string_view slotId) const {
    const auto found = entries_.find(slotId);
    return found == entries_.end() ? std::nullopt : found->second->blocksComing;
}

std::optional<PluginInstanceStatus> PluginInstanceTable::status(std::string_view slotId) const {
    const auto found = entries_.find(slotId);
    if (found == entries_.end()) {
        return std::nullopt;
    }
    const Entry& entry = *found->second;
    PluginInstanceStatus out;
    out.slotId = entry.slot.id;
    out.trackId = entry.slot.trackId;
    out.busId = entry.slot.busId;
    out.master = entry.slot.master;
    out.format = entry.slot.format;
    out.uid = entry.slot.uid;
    out.error = entry.error;
    if (entry.instance) {
        out.running = true;
        out.capabilities = entry.instance->capabilities();
        out.latencyFrames = entry.instance->latencyFrames();
        out.tailFrames = entry.instance->tailFrames();
        out.callbacks = entry.timer.callbacks();
        out.xruns = entry.timer.misses();
        out.unmeasuredCallbacks = entry.timer.unmeasured();
        out.maxCallbackNanos = entry.timer.maxCallbackNanos();
        out.midiOutputOverflows = entry.instance->midiOutputOverflows();
        out.midiOutputSysex = entry.instance->midiOutputSysex();
    }
    return out;
}

std::vector<PluginInstanceStatus> PluginInstanceTable::status(const model::Document& document) const {
    std::vector<PluginInstanceStatus> out;
    auto add = [&](const model::PluginSlot& slot) {
        if (auto one = status(slot.id)) {
            one->sidechain = slot.sidechain;  // the document's, not the table's copy
            out.push_back(std::move(*one));
        } else {
            PluginInstanceStatus missing;
            missing.slotId = slot.id;
            missing.trackId = slot.trackId;
            missing.busId = slot.busId;
            missing.master = slot.master;
            missing.sidechain = slot.sidechain;
            missing.format = slot.format;
            missing.uid = slot.uid;
            missing.error = PluginProblem{"plugin_missing", "the slot has not been loaded yet"};
            out.push_back(std::move(missing));
        }
    };
    // Tracks in order, then buses in order (m5b-engine-buses-sends), then the
    // master's (m6c-engine-master-channel).
    for (const model::Track* track : document.tracksInOrder()) {
        for (const model::PluginSlot* slot : document.slotsOnTrack(track->id)) {
            add(*slot);
        }
    }
    for (const model::Bus* bus : document.busesInOrder()) {
        for (const model::PluginSlot* slot : document.slotsOnBus(bus->id)) {
            add(*slot);
        }
    }
    for (const model::PluginSlot* slot : document.slotsOnMaster()) {
        add(*slot);
    }
    return out;
}

// ---- RenderInstanceSet -------------------------------------------------------

RenderInstanceSet::RenderInstanceSet(const model::Document& document, const PluginHosts& hosts,
                                     const host::PluginRegistry* registry, const std::filesystem::path& bundle,
                                     int maxBlockFrames)
    : sampleRate_(document.root().sampleRate) {
    for (const model::PluginSlot* slot : document.allPluginSlots()) {
        LoadedPlugin loaded = loadPlugin(*slot, hosts, registry, bundle, sampleRate_, maxBlockFrames);
        if (loaded.instance) {
            // Read here, on the control thread: the render compiles on its own thread.
            parameterIds_.emplace(slot->id, parameterIds(*loaded.instance));
            // m6c-sidechain: the sidechain bus of a keyed slot, before the compile.
            loaded.instance->control().setSidechainEnabled(slot->sidechain.has_value());
            instances_.emplace(slot->id, std::move(loaded.instance));
        }
        if (loaded.error) {
            failures_.emplace(slot->id, std::move(*loaded.error));
        }
    }
}

RenderInstanceSet::~RenderInstanceSet() = default;

std::unique_ptr<graph::Node> RenderInstanceSet::lanedPluginNode(const model::PluginSlot& slot, int channels,
                                                                const std::vector<engine::SlotLane>& lanes) const {
    auto node = pluginNode(slot, channels);
    if (node != nullptr && !lanes.empty()) {
        static_cast<graph::PluginNode&>(*node).setLanes(parameterLanes(lanes, parameterIds_.at(slot.id)));
    }
    return node;
}

std::unique_ptr<graph::Node> RenderInstanceSet::pluginNode(const model::PluginSlot& slot, int channels) const {
    const auto found = instances_.find(slot.id);
    if (found == instances_.end()) {
        return nullptr;
    }
    auto node = std::make_unique<graph::PluginNode>(*found->second, channels, sampleRate_, false);
    node->setBypass(slot.bypass);
    node->setKeyChannels(engine::keyChannels(slot, *found->second));  // m6c-sidechain
    return node;
}

host::PluginInstance* RenderInstanceSet::instance(std::string_view slotId) const noexcept {
    const auto found = instances_.find(slotId);
    return found == instances_.end() ? nullptr : found->second.get();
}

}  // namespace siann::playback
