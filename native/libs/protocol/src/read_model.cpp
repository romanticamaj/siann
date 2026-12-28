#include "siann/protocol/read_model.hpp"

#include <algorithm>
#include <charconv>
#include <utility>

#include "siann/hash/sha256.hpp"

namespace siann::protocol {

namespace {

using json::Array;
using json::Object;
using json::Value;

constexpr std::string_view kSyncPrefix = "sync_";

std::optional<model::EntityType> typeFromName(std::string_view name) {
    for (const auto type : {model::EntityType::root, model::EntityType::media, model::EntityType::track,
                            model::EntityType::clip, model::EntityType::plugin_slot, model::EntityType::locators,
                            model::EntityType::master, model::EntityType::bus, model::EntityType::send,
                            model::EntityType::marker, model::EntityType::automation_lane,
                            model::EntityType::midi_clip, model::EntityType::vca, model::EntityType::group}) {
        if (model::entityTypeName(type) == name) {
            return type;
        }
    }
    return std::nullopt;
}

std::optional<std::uint64_t> parseUnsigned(std::string_view text) {
    if (text.empty() || text.size() > 19) {
        return std::nullopt;
    }
    std::uint64_t value = 0;
    const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), value);
    if (error != std::errc() || end != text.data() + text.size()) {
        return std::nullopt;
    }
    return value;
}

}  // namespace

std::optional<model::EntityRef> parseRef(std::string_view text) {
    const auto colon = text.find(':');
    if (colon == std::string_view::npos || colon + 1 >= text.size()) {
        return std::nullopt;
    }
    const auto type = typeFromName(text.substr(0, colon));
    if (!type) {
        return std::nullopt;
    }
    return model::EntityRef{*type, std::string(text.substr(colon + 1))};
}

std::vector<model::EntityRef> syncOrder(const model::Document& document) {
    std::vector<model::EntityRef> out;
    out.push_back({model::EntityType::root, "root"});
    for (const model::Media* media : document.allMedia()) {
        out.push_back({model::EntityType::media, media->id});
    }
    // Tracks and clips in id order, like Document::toJson() (tracksInOrder()
    // is the arrangement order).
    std::vector<std::string> tracks;
    std::vector<std::string> clips;
    for (const model::Track* track : document.tracksInOrder()) {
        tracks.push_back(track->id);
        for (const model::Clip* clip : document.clipsOnTrack(track->id)) {
            clips.push_back(clip->id);
        }
    }
    std::sort(tracks.begin(), tracks.end());
    std::sort(clips.begin(), clips.end());
    for (auto& id : tracks) {
        out.push_back({model::EntityType::track, std::move(id)});
    }
    for (auto& id : clips) {
        out.push_back({model::EntityType::clip, std::move(id)});
    }
    for (const model::PluginSlot* slot : document.allPluginSlots()) {
        out.push_back({model::EntityType::plugin_slot, slot->id});
    }
    if (document.locators() != nullptr) {
        out.push_back({model::EntityType::locators, std::string(model::kLocatorsId)});
    }
    if (document.master() != nullptr) {
        out.push_back({model::EntityType::master, std::string(model::kMasterId)});
    }
    // Buses and sends in id order, after the master (m5b-engine-buses-sends).
    for (const model::Bus* bus : document.allBuses()) {
        out.push_back({model::EntityType::bus, bus->id});
    }
    for (const model::Send* send : document.allSends()) {
        out.push_back({model::EntityType::send, send->id});
    }
    // Markers in id order, after the sends (m5b-engine-markers).
    for (const model::Marker* value : document.allMarkers()) {
        out.push_back({model::EntityType::marker, value->id});
    }
    // Automation lanes in id order, after the markers (m6a-lanes).
    for (const model::AutomationLane* lane : document.allAutomationLanes()) {
        out.push_back({model::EntityType::automation_lane, lane->id});
    }
    // MIDI clips in id order, after the lanes (m6b-midi-model).
    for (const model::MidiClip* clip : document.allMidiClips()) {
        out.push_back({model::EntityType::midi_clip, clip->id});
    }
    // VCAs, then groups, each in id order, after the MIDI clips (m6c-groups-vca).
    for (const model::Vca* vca : document.allVcas()) {
        out.push_back({model::EntityType::vca, vca->id});
    }
    for (const model::Group* group : document.allGroups()) {
        out.push_back({model::EntityType::group, group->id});
    }
    return out;
}

std::optional<json::Value> entityJson(const model::Document& document, const model::EntityRef& ref) {
    switch (ref.type) {
        case model::EntityType::root:
            if (ref.id != "root") {
                return std::nullopt;
            }
            return model::toJson(document.root());
        case model::EntityType::media:
            if (const auto* media = document.media(ref.id)) {
                return model::toJson(*media);
            }
            return std::nullopt;
        case model::EntityType::track:
            if (const auto* track = document.track(ref.id)) {
                return model::toJson(*track);
            }
            return std::nullopt;
        case model::EntityType::clip:
            if (const auto* clip = document.clip(ref.id)) {
                return model::toJson(*clip);
            }
            return std::nullopt;
        case model::EntityType::plugin_slot:
            if (const auto* slot = document.pluginSlot(ref.id)) {
                return model::toJson(*slot);
            }
            return std::nullopt;
        case model::EntityType::locators:
            if (const auto* value = document.locators(); value != nullptr && ref.id == model::kLocatorsId) {
                return model::toJson(*value);
            }
            return std::nullopt;
        case model::EntityType::master:
            if (const auto* value = document.master(); value != nullptr && ref.id == model::kMasterId) {
                return model::toJson(*value);
            }
            return std::nullopt;
        case model::EntityType::bus:
            if (const auto* bus = document.bus(ref.id)) {
                return model::toJson(*bus);
            }
            return std::nullopt;
        case model::EntityType::send:
            if (const auto* send = document.send(ref.id)) {
                return model::toJson(*send);
            }
            return std::nullopt;
        case model::EntityType::marker:
            if (const auto* value = document.marker(ref.id)) {
                return model::toJson(*value);
            }
            return std::nullopt;
        case model::EntityType::automation_lane:
            if (const auto* lane = document.automationLane(ref.id)) {
                return model::toJson(*lane);
            }
            return std::nullopt;
        case model::EntityType::midi_clip:
            if (const auto* clip = document.midiClip(ref.id)) {
                return model::toJson(*clip);
            }
            return std::nullopt;
        case model::EntityType::vca:
            if (const auto* vca = document.vca(ref.id)) {
                return model::toJson(*vca);
            }
            return std::nullopt;
        case model::EntityType::group:
            if (const auto* group = document.group(ref.id)) {
                return model::toJson(*group);
            }
            return std::nullopt;
    }
    return std::nullopt;
}

ReadModel::ReadModel(std::size_t chunkEntities) : chunkEntities_(std::max<std::size_t>(chunkEntities, 1)) {}

json::Value ReadModel::sync(ConnectionId connection, const json::Value& params, const command::History& history,
                            const StreamPosition& position) {
    const Value* cursor = params.find("cursor");
    if (cursor != nullptr && cursor->kind() != Value::Kind::string) {
        throw ProtocolError("invalid_params", "cursor must be a string");
    }

    std::lock_guard lock(mutex_);
    std::size_t offset = 0;
    if (cursor == nullptr) {
        // A new sync: pin the head for this connection.
        const command::Revision& head = history.head();
        Pinned pin{std::string(kSyncPrefix) + std::to_string(nextSync_++), head.envelope, head.document,
                   syncOrder(head.document), position.seq, position.meters, position.pendingTakes};
        pinned_.insert_or_assign(connection, std::move(pin));
    } else {
        const std::string& text = cursor->asString();
        auto it = pinned_.find(connection);
        const auto colon = text.find(':');
        std::optional<std::uint64_t> at;
        if (colon != std::string::npos) {
            at = parseUnsigned(std::string_view(text).substr(colon + 1));
        }
        if (it == pinned_.end() || colon == std::string::npos || text.substr(0, colon) != it->second.syncId || !at ||
            *at == 0 || *at >= it->second.order.size() || *at % chunkEntities_ != 0) {
            throw ProtocolError("sync_cursor_invalid", "the cursor does not belong to this connection's sync");
        }
        offset = static_cast<std::size_t>(*at);
    }

    const Pinned& pin = pinned_.at(connection);
    const std::size_t end = std::min(pin.order.size(), offset + chunkEntities_);
    std::optional<Value> root;
    Array media;
    Array tracks;
    Array clips;
    Array slots;
    std::optional<Value> locators;
    std::optional<Value> master;
    Array buses;
    Array sends;
    Array markers;
    Array lanes;
    Array midiClips;
    Array vcas;
    Array groups;
    for (std::size_t i = offset; i < end; ++i) {
        const auto& ref = pin.order[i];
        Value entity = *entityJson(pin.document, ref);
        switch (ref.type) {
            case model::EntityType::root: root = std::move(entity); break;
            case model::EntityType::media: media.push_back(std::move(entity)); break;
            case model::EntityType::track: tracks.push_back(std::move(entity)); break;
            case model::EntityType::clip: clips.push_back(std::move(entity)); break;
            case model::EntityType::plugin_slot: slots.push_back(std::move(entity)); break;
            case model::EntityType::locators: locators = std::move(entity); break;
            case model::EntityType::master: master = std::move(entity); break;
            case model::EntityType::bus: buses.push_back(std::move(entity)); break;
            case model::EntityType::send: sends.push_back(std::move(entity)); break;
            case model::EntityType::marker: markers.push_back(std::move(entity)); break;
            case model::EntityType::automation_lane: lanes.push_back(std::move(entity)); break;
            case model::EntityType::midi_clip: midiClips.push_back(std::move(entity)); break;
            case model::EntityType::vca: vcas.push_back(std::move(entity)); break;
            case model::EntityType::group: groups.push_back(std::move(entity)); break;
        }
    }
    Object chunk;
    if (root) {
        chunk.emplace_back("root", std::move(*root));
    }
    chunk.emplace_back("media", Value(std::move(media)));
    chunk.emplace_back("tracks", Value(std::move(tracks)));
    chunk.emplace_back("clips", Value(std::move(clips)));
    // Only when the chunk holds slots, so a document without plugins syncs as in M3.
    if (!slots.empty()) {
        chunk.emplace_back("pluginSlots", Value(std::move(slots)));
    }
    // A single object, only in the chunk that holds it (m5-ui-engine-loop-click).
    if (locators) {
        chunk.emplace_back("locators", std::move(*locators));
    }
    // The master likewise, after the locators (m5b-engine-master).
    if (master) {
        chunk.emplace_back("master", std::move(*master));
    }
    // Only when the chunk holds them, so a document without buses syncs as before.
    if (!buses.empty()) {
        chunk.emplace_back("buses", Value(std::move(buses)));
    }
    if (!sends.empty()) {
        chunk.emplace_back("sends", Value(std::move(sends)));
    }
    // The markers likewise, after the sends (m5b-engine-markers).
    if (!markers.empty()) {
        chunk.emplace_back("markers", Value(std::move(markers)));
    }
    // The automation lanes likewise, after the markers (m6a-lanes).
    if (!lanes.empty()) {
        chunk.emplace_back("automationLanes", Value(std::move(lanes)));
    }
    // The MIDI clips likewise, after the lanes (m6b-midi-model).
    if (!midiClips.empty()) {
        chunk.emplace_back("midiClips", Value(std::move(midiClips)));
    }
    // VCAs, then groups, likewise, after the MIDI clips (m6c-groups-vca).
    if (!vcas.empty()) {
        chunk.emplace_back("vcas", Value(std::move(vcas)));
    }
    if (!groups.empty()) {
        chunk.emplace_back("groups", Value(std::move(groups)));
    }
    const Value next = end < pin.order.size() ? Value(pin.syncId + ":" + std::to_string(end)) : Value(nullptr);
    return Value(Object{{"revision", Value(pin.envelope.id)},
                        {"seq", Value(std::to_string(pin.seq))},
                        {"meters", pin.meters},
                        {"pendingTakes", pin.pendingTakes},
                        {"documentHash", Value(hash::formatHash(pin.envelope.documentHash))},
                        {"entities", Value(static_cast<double>(pin.order.size()))},
                        {"chunk", Value(std::move(chunk))},
                        {"next", next}});
}

json::Value ReadModel::fetch(const json::Value& params, const command::History& history) const {
    const Value* refs = params.find("refs");
    if (refs == nullptr || refs->kind() != Value::Kind::array || refs->asArray().empty()) {
        throw ProtocolError("invalid_params", "session.fetch needs a non-empty refs array");
    }
    std::vector<std::pair<std::string, model::EntityRef>> parsed;
    for (const auto& item : refs->asArray()) {
        std::optional<model::EntityRef> ref;
        if (item.kind() == Value::Kind::string) {
            ref = parseRef(item.asString());
        }
        if (!ref) {
            throw ProtocolError("invalid_params", "each ref is \"<type>:<id>\" of a known entity type");
        }
        parsed.emplace_back(item.asString(), std::move(*ref));
    }
    const command::Revision* at = &history.head();
    if (const Value* revision = params.find("revision")) {
        if (revision->kind() != Value::Kind::string) {
            throw ProtocolError("invalid_params", "revision must be a revision id string");
        }
        at = history.find(revision->asString());
        if (at == nullptr) {
            throw ProtocolError("revision_unavailable", "revision " + revision->asString() + " is not kept");
        }
    }
    const command::Revision& head = *at;
    Array entities;
    for (const auto& [text, ref] : parsed) {
        if (auto entity = entityJson(head.document, ref)) {
            entities.push_back(Value(Object{{"ref", Value(text)}, {"entity", std::move(*entity)}}));
        } else {
            entities.push_back(Value(Object{{"ref", Value(text)}, {"missing", Value(true)}}));
        }
    }
    return Value(Object{{"revision", Value(head.envelope.id)},
                        {"documentHash", Value(hash::formatHash(head.envelope.documentHash))},
                        {"entities", Value(std::move(entities))}});
}

void ReadModel::forget(ConnectionId connection) {
    std::lock_guard lock(mutex_);
    pinned_.erase(connection);
}

void ReadModel::forgetAll() {
    std::lock_guard lock(mutex_);
    pinned_.clear();
}

}  // namespace siann::protocol
