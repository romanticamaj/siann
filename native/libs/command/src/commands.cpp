#include "siann/command/command.hpp"

#include <algorithm>
#include <functional>
#include <initializer_list>
#include <map>
#include <optional>
#include <utility>

#include "siann/command/automation_pass.hpp"
#include "siann/model/display_text.hpp"
#include "siann/model/field_reader.hpp"
#include "siann/time/time.hpp"

namespace siann::command {

using model::Clip;
using model::Document;
using model::EntityRef;
using model::EntityType;
using model::Gain;
using model::Media;
using model::Track;
using model::detail::FieldReader;

CommandError::CommandError(std::string code, const std::string& message, std::size_t step)
    : std::runtime_error(message), code_(std::move(code)), step_(step) {}

Command Command::fromJson(json::Value value) {
    if (value.kind() != json::Value::Kind::object) {
        throw CommandError("invalid_params", "a command must be a JSON object");
    }
    const json::Value* op = value.find("op");
    if (op == nullptr || op->kind() != json::Value::Kind::string) {
        throw CommandError("invalid_params", "a command needs a string \"op\"");
    }
    return Command{std::move(value)};
}

std::string_view Command::op() const {
    return json.find("op")->asString();
}

namespace {

const EntityRef kRoot{EntityType::root, "root"};

EntityRef trackRef(std::string id) {
    return {EntityType::track, std::move(id)};
}
EntityRef clipRef(std::string id) {
    return {EntityType::clip, std::move(id)};
}
EntityRef mediaRef(std::string id) {
    return {EntityType::media, std::move(id)};
}
EntityRef slotRef(std::string id) {
    return {EntityType::plugin_slot, std::move(id)};
}
EntityRef busRef(std::string id) {
    return {EntityType::bus, std::move(id)};
}
const EntityRef kMasterRef{EntityType::master, std::string(model::kMasterId)};

// The master as the commands see it: its defaults while the entity is absent.
model::Master masterOf(const Document& doc) {
    const model::Master* master = doc.master();
    return master != nullptr ? *master : model::Master{};
}

// Stores the master, or removes it at its defaults (m6c-engine-master-channel:
// present only while the gain is not 0 dB, it is muted or it has inserts), so a
// master back at its defaults hashes as the document did before.
Document storeMaster(const Document& doc, model::Master master) {
    if (model::isDefaultMaster(master)) {
        return doc.master() != nullptr ? doc.withoutMaster() : doc;
    }
    return doc.withMaster(std::move(master));
}
EntityRef sendRef(std::string id) {
    return {EntityType::send, std::move(id)};
}
EntityRef markerRef(std::string id) {
    return {EntityType::marker, std::move(id)};
}
EntityRef laneRef(std::string id) {
    return {EntityType::automation_lane, std::move(id)};
}

EntityRef midiClipRef(std::string id) {
    return {EntityType::midi_clip, std::move(id)};
}

EntityRef vcaRef(std::string id) {
    return {EntityType::vca, std::move(id)};
}

EntityRef groupRef(std::string id) {
    return {EntityType::group, std::move(id)};
}

// Drops `ref` from the group that holds it, if any, and declares the group
// (m6c-groups-vca: the cascades of track.remove and bus.remove).
void leaveGroup(const Document& doc, const std::string& ref, Document& result, DeclaredEffects& effects) {
    const model::Group* owner = doc.groupOf(ref);
    if (owner == nullptr) {
        return;
    }
    model::Group edited = *owner;
    edited.members.erase(std::remove(edited.members.begin(), edited.members.end(), ref), edited.members.end());
    effects.insert(groupRef(edited.id));
    result = result.withGroup(std::move(edited));
}

// Removes every lane whose target ref is `ref` from `result` and declares it
// (m6a-lanes: the cascades of track.remove, bus.remove and send.remove).
void removeLanesOn(const Document& doc, const std::string& ref, Document& result, DeclaredEffects& effects) {
    for (const model::AutomationLane* lane : doc.lanesOn(ref)) {
        effects.insert(laneRef(lane->id));
        result = result.withoutAutomationLane(lane->id);
    }
}

// Reads a command's parameters; "op" is consumed up front.
class Params {
public:
    explicit Params(const Command& command) : reader_(command.json, std::string(command.op())) {
        reader_.string("op");
    }
    FieldReader& operator*() { return reader_; }
    FieldReader* operator->() { return &reader_; }
    void finish() const { reader_.finish(); }

private:
    FieldReader reader_;
};

Gain gainParam(FieldReader& r, std::string_view key) {
    return Gain{static_cast<std::int32_t>(r.integer(key, INT32_MIN, INT32_MAX))};
}

time::Position positionParam(FieldReader& r, std::string_view key) {
    FieldReader p(r.require(key), std::string(key));
    const std::string domain = p.string("domain");
    const std::int64_t value = p.int64String("value");
    p.finish();
    if (domain == "audio") {
        return time::Position::audio(value);
    }
    if (domain == "music") {
        return time::Position::music(value);
    }
    r.fail(key, "domain must be audio or music");
}

// A name the document stores (spec "siann-model", names; follow-up to #123):
// well-formed UTF-8 without a control character, a bidi formatting character
// or U+2028/U+2029, else invalid_name. Checked here, before the entity is
// hashed (JCS refuses malformed UTF-8 with an error of its own), and again by
// Document::validate for every name of the result.
std::string nameParam(FieldReader& r) {
    std::string name = r.string("name");
    if (!model::isDisplaySafeName(name)) {
        throw CommandError("invalid_name",
                           "name must be well-formed UTF-8 without control characters, bidi formatting "
                           "characters or line separators");
    }
    return name;
}

// The media name (m5b-engine-project-media): 1 to 255 bytes, invalid_params
// otherwise; what it may hold is nameParam's rule.
std::string mediaNameParam(FieldReader& r) {
    std::string name = nameParam(r);
    if (name.empty() || name.size() > model::kMaxMediaNameBytes) {
        r.fail("name", "must be 1 to 255 bytes of UTF-8");
    }
    return name;
}

const Track& requireTrack(const Document& doc, const std::string& id) {
    const Track* t = doc.track(id);
    if (t == nullptr) {
        throw CommandError("not_found", "no track with id " + id);
    }
    return *t;
}

// Audio and MIDI do not mix (m6b-midi-model): an audio clip and an input belong to
// an audio track, a MIDI clip and a MIDI input to an instrument track.
void requireKind(const Track& track, model::TrackKind kind, std::string_view op) {
    if (track.kind != kind) {
        throw CommandError("invalid_params", std::string(op) + " needs an " + std::string(model::trackKindName(kind)) +
                                                 " track; " + track.id + " is an " +
                                                 std::string(model::trackKindName(track.kind)) + " track");
    }
}

const Clip& requireClip(const Document& doc, const std::string& id) {
    const Clip* c = doc.clip(id);
    if (c == nullptr) {
        throw CommandError("not_found", "no clip with id " + id);
    }
    return *c;
}

// Applies a change to one track field.
Prepared editTrack(const Document& doc, const Command& command, const std::function<void(Track&, FieldReader&)>& edit) {
    Params p(command);
    Track t = requireTrack(doc, p->string("trackId"));
    edit(t, *p);
    p.finish();
    const std::string id = t.id;
    return {{trackRef(id)}, doc.withTrack(std::move(t))};
}

Prepared editClip(const Document& doc, const Command& command, const std::function<void(Clip&, FieldReader&)>& edit) {
    Params p(command);
    Clip c = requireClip(doc, p->string("clipId"));
    edit(c, *p);
    p.finish();
    const std::string id = c.id;
    return {{clipRef(id)}, doc.withClip(std::move(c))};
}

Prepared trackAdd(const Document& doc, const Command& command) {
    Params p(command);
    Track t;
    t.id = p->string("trackId");
    t.name = nameParam(*p);
    t.channels = static_cast<std::int32_t>(p->integer("channels", INT32_MIN, INT32_MAX));
    if (p->optional("kind") != nullptr) {
        const std::optional<model::TrackKind> kind = model::trackKindFromName(p->string("kind"));
        if (!kind) {
            p->fail("kind", "must be audio or instrument");
        }
        t.kind = *kind;
    }
    auto root = doc.root();
    std::size_t index = root.trackOrder.size();
    if (p->optional("index") != nullptr) {
        index = static_cast<std::size_t>(p->integer("index", 0, static_cast<std::int64_t>(root.trackOrder.size())));
    }
    p.finish();
    if (doc.track(t.id) != nullptr) {
        throw CommandError("already_exists", "a track with id " + t.id + " already exists");
    }
    root.trackOrder.insert(root.trackOrder.begin() + static_cast<std::ptrdiff_t>(index), t.id);
    const std::string id = t.id;
    return {{kRoot, trackRef(id)}, doc.withTrack(std::move(t)).withRoot(std::move(root))};
}

// Clears the key of every slot `ref` fed (m6c-sidechain): the cascade of
// track.remove and bus.remove.
void clearKeysFrom(const Document& doc, const std::string& ref, Document& result, DeclaredEffects& effects) {
    for (const model::PluginSlot* keyed : doc.slotsKeyedBy(ref)) {
        const model::PluginSlot* current = result.pluginSlot(keyed->id);
        if (current == nullptr) {
            continue;  // removed with its owner
        }
        model::PluginSlot cleared = *current;
        cleared.sidechain.reset();
        effects.insert(slotRef(cleared.id));
        result = result.withPluginSlot(std::move(cleared));
    }
}

Prepared trackRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("trackId");
    p.finish();
    requireTrack(doc, id);
    DeclaredEffects effects{kRoot, trackRef(id)};
    Document result = doc;
    for (const Clip* c : doc.clipsOnTrack(id)) {
        effects.insert(clipRef(c->id));
        result = result.withoutClip(c->id);
    }
    for (const model::MidiClip* c : doc.midiClipsOnTrack(id)) {
        effects.insert(midiClipRef(c->id));
        result = result.withoutMidiClip(c->id);
    }
    for (const model::PluginSlot* s : doc.slotsOnTrack(id)) {
        effects.insert(slotRef(s->id));
        result = result.withoutPluginSlot(s->id);
        removeLanesOn(doc, "plugin_slot:" + s->id, result, effects);
    }
    for (const model::Send* s : doc.sendsOnTrack(id)) {
        effects.insert(sendRef(s->id));
        result = result.withoutSend(s->id);
        removeLanesOn(doc, "send:" + s->id, result, effects);
    }
    removeLanesOn(doc, "track:" + id, result, effects);
    leaveGroup(doc, "track:" + id, result, effects);
    clearKeysFrom(doc, "track:" + id, result, effects);
    auto root = doc.root();
    root.trackOrder.erase(std::remove(root.trackOrder.begin(), root.trackOrder.end(), id), root.trackOrder.end());
    return {std::move(effects), result.withoutTrack(id).withRoot(std::move(root))};
}

Prepared mediaAdd(const Document& doc, const Command& command) {
    Params p(command);
    Media m;
    m.id = p->string("mediaId");
    m.contentHash = p->digest("contentHash");
    if (p->optional("originalHash") != nullptr) {
        m.originalHash = p->digest("originalHash");
    }
    const std::string format = p->string("format");
    if (format == "wav") {
        m.format = model::MediaFormat::wav;
    } else if (format == "flac") {
        m.format = model::MediaFormat::flac;
    } else {
        p->fail("format", "must be wav or flac");
    }
    m.channels = static_cast<std::int32_t>(p->integer("channels", INT32_MIN, INT32_MAX));
    m.sampleRate = p->integer("sampleRate", 0, INT32_MAX);
    m.frames = p->int64String("frames");
    if (p->optional("name") != nullptr) {
        m.name = mediaNameParam(*p);
    }
    p.finish();
    if (doc.media(m.id) != nullptr) {
        throw CommandError("already_exists", "media with id " + m.id + " already exists");
    }
    const std::string id = m.id;
    return {{mediaRef(id)}, doc.withMedia(std::move(m))};
}

// media.rename {mediaId, name}: a string sets the display name, null removes it
// (the entity then hashes as it did before it had one).
Prepared mediaRename(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("mediaId");
    const json::Value& given = p->require("name");
    std::optional<std::string> name;
    if (given.kind() != json::Value::Kind::null) {
        name = mediaNameParam(*p);
    }
    p.finish();
    const Media* existing = doc.media(id);
    if (existing == nullptr) {
        throw CommandError("not_found", "no media with id " + id);
    }
    Media m = *existing;
    m.name = std::move(name);
    return {{mediaRef(id)}, doc.withMedia(std::move(m))};
}

Prepared mediaRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("mediaId");
    p.finish();
    if (doc.media(id) == nullptr) {
        throw CommandError("not_found", "no media with id " + id);
    }
    for (const Track* t : doc.tracksInOrder()) {
        for (const Clip* c : doc.clipsOnTrack(t->id)) {
            if (c->mediaId == id) {
                throw CommandError("media_in_use", "media " + id + " is used by clip " + c->id);
            }
        }
    }
    return {{mediaRef(id)}, doc.withoutMedia(id)};
}

// A take lane (m6b-clip-lane): an integer from 0 to 255.
std::uint8_t laneParam(FieldReader& r) {
    return static_cast<std::uint8_t>(r.integer("lane", 0, model::kMaxClipLane));
}

Prepared clipPlace(const Document& doc, const Command& command) {
    Params p(command);
    Clip c;
    c.id = p->string("clipId");
    c.trackId = p->string("trackId");
    c.mediaId = p->string("mediaId");
    c.position = positionParam(*p, "position");
    c.sourceStart = p->int64String("sourceStart");
    c.length = p->int64String("length");
    if (p->optional("gainMilliDb") != nullptr) {
        c.gain = gainParam(*p, "gainMilliDb");
    }
    if (p->optional("lane") != nullptr) {
        c.lane = laneParam(*p);
    }
    p.finish();
    if (doc.clip(c.id) != nullptr) {
        throw CommandError("already_exists", "a clip with id " + c.id + " already exists");
    }
    requireKind(requireTrack(doc, c.trackId), model::TrackKind::audio, command.op());
    if (doc.media(c.mediaId) == nullptr) {
        throw CommandError("not_found", "no media with id " + c.mediaId);
    }
    const std::string id = c.id;
    return {{clipRef(id)}, doc.withClip(std::move(c))};
}

Prepared clipMove(const Document& doc, const Command& command) {
    return editClip(doc, command, [&](Clip& c, FieldReader& r) {
        c.position = positionParam(r, "position");
        if (r.optional("trackId") != nullptr) {
            c.trackId = r.string("trackId");
            requireKind(requireTrack(doc, c.trackId), model::TrackKind::audio, command.op());
        }
    });
}

Prepared clipRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("clipId");
    p.finish();
    requireClip(doc, id);
    return {{clipRef(id)}, doc.withoutClip(id)};
}

const model::Bus& requireBus(const Document& doc, const std::string& id) {
    const model::Bus* b = doc.bus(id);
    if (b == nullptr) {
        throw CommandError("not_found", "no bus with id " + id);
    }
    return *b;
}

const model::Send& requireSend(const Document& doc, const std::string& id) {
    const model::Send* s = doc.send(id);
    if (s == nullptr) {
        throw CommandError("not_found", "no send with id " + id);
    }
    return *s;
}

// An output route, {busId} or null for the master (m5b-engine-buses-sends). An
// unknown bus is not_found; another shape is invalid_params.
std::optional<std::string> outputParam(const Document& doc, FieldReader& r) {
    const json::Value& output = r.require("output");
    if (output.isNull()) {
        return std::nullopt;
    }
    FieldReader o(output, "output");
    std::string busId = o.string("busId");
    o.finish();
    requireBus(doc, busId);
    return busId;
}

const model::PluginSlot& requireSlot(const Document& doc, const std::string& id) {
    const model::PluginSlot* s = doc.pluginSlot(id);
    if (s == nullptr) {
        throw CommandError("not_found", "no plugin slot with id " + id);
    }
    return *s;
}

// plugin.insert {trackId | busId | master: true, index, slotId, descriptor{format,
// uid, name?, path?}, stateBlob}: the completion command of plugin.instantiate.
// index clamps to the end.
Prepared pluginInsert(const Document& doc, const Command& command) {
    Params p(command);
    model::PluginSlot s;
    // Exactly one owner (m5b-engine-buses-sends), the master a third one, given
    // only as true (m6c-engine-master-channel).
    const bool onTrack = p->optional("trackId") != nullptr;
    const bool onBus = p->optional("busId") != nullptr;
    const bool onMaster = p->optional("master") != nullptr;
    if (onMaster && !p->boolean("master")) {
        p->fail("master", "must be true when given");
    }
    if (static_cast<int>(onTrack) + static_cast<int>(onBus) + static_cast<int>(onMaster) != 1) {
        p->fail(onTrack ? (onBus ? "busId" : "master") : "trackId",
                "plugin.insert takes exactly one of trackId, busId or master");
    }
    if (onTrack) {
        s.trackId = p->string("trackId");
    } else if (onBus) {
        s.busId = p->string("busId");
    } else {
        s.master = true;
    }
    const std::int64_t index = p->integer("index", 0, INT32_MAX);
    s.id = p->string("slotId");
    {
        FieldReader d(p->require("descriptor"), "descriptor");
        s.format = d.string("format");
        s.uid = d.string("uid");
        if (d.optional("name") != nullptr) {
            s.name = nameParam(d);
        }
        if (d.optional("path") != nullptr) {
            s.path = d.string("path");
            // No bundle in reach here: the UNC forms only (Protocol v0 item 21).
            if (const auto refused = model::pluginPathRefusal(s.path)) {
                d.fail("path", "is refused (" + *refused + "): plugins load from registered installs only");
            }
        }
        d.finish();
    }
    const json::Value& blob = p->require("stateBlob");
    if (blob.kind() == json::Value::Kind::string) {
        s.stateBlob = blob.asString();
    } else if (blob.kind() != json::Value::Kind::null) {
        p->fail("stateBlob", "must be a string or null");
    }
    p.finish();
    if (doc.pluginSlot(s.id) != nullptr) {
        throw CommandError("already_exists", "a plugin slot with id " + s.id + " already exists");
    }
    const std::string slotId = s.id;
    auto insertAt = [index, &slotId](std::vector<std::string>& inserts) {
        const auto at = std::min<std::size_t>(static_cast<std::size_t>(index), inserts.size());
        inserts.insert(inserts.begin() + static_cast<std::ptrdiff_t>(at), slotId);
    };
    if (onMaster) {
        model::Master m = masterOf(doc);
        insertAt(m.inserts);
        return {{kMasterRef, slotRef(slotId)}, storeMaster(doc.withPluginSlot(std::move(s)), std::move(m))};
    }
    if (onBus) {
        model::Bus b = requireBus(doc, s.busId);
        insertAt(b.inserts);
        const std::string busId = b.id;
        return {{busRef(busId), slotRef(slotId)}, doc.withPluginSlot(std::move(s)).withBus(std::move(b))};
    }
    Track t = requireTrack(doc, s.trackId);
    insertAt(t.inserts);
    const std::string trackId = t.id;
    return {{trackRef(trackId), slotRef(slotId)}, doc.withPluginSlot(std::move(s)).withTrack(std::move(t))};
}

Prepared pluginRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("slotId");
    p.finish();
    const model::PluginSlot& slot = requireSlot(doc, id);
    // The lanes on the slot go with it (m6a-precision).
    DeclaredEffects effects{slotRef(id)};
    Document result = doc.withoutPluginSlot(id);
    removeLanesOn(doc, "plugin_slot:" + id, result, effects);
    if (slot.master) {
        // The master's last slot takes the entity with it at its defaults.
        model::Master m = masterOf(doc);
        m.inserts.erase(std::remove(m.inserts.begin(), m.inserts.end(), id), m.inserts.end());
        effects.insert(kMasterRef);
        return {std::move(effects), storeMaster(result, std::move(m))};
    }
    if (!slot.busId.empty()) {
        model::Bus b = requireBus(doc, slot.busId);
        b.inserts.erase(std::remove(b.inserts.begin(), b.inserts.end(), id), b.inserts.end());
        effects.insert(busRef(b.id));
        return {std::move(effects), result.withBus(std::move(b))};
    }
    Track t = requireTrack(doc, slot.trackId);
    t.inserts.erase(std::remove(t.inserts.begin(), t.inserts.end(), id), t.inserts.end());
    effects.insert(trackRef(t.id));
    return {std::move(effects), result.withTrack(std::move(t))};
}

Prepared pluginSetBypass(const Document& doc, const Command& command) {
    Params p(command);
    model::PluginSlot s = requireSlot(doc, p->string("slotId"));
    s.bypass = p->boolean("bypass");
    p.finish();
    const std::string id = s.id;
    return {{slotRef(id)}, doc.withPluginSlot(std::move(s))};
}

// m6c-sidechain (spec, "Channels and I/O"): the edit refused when `ref`, the
// channel it changed, would feed itself.
void refuseLoop(const Document& result, const std::string& ref) {
    if (result.feedsItself(ref)) {
        throw CommandError("routing_cycle", ref + " would feed itself");
    }
}

// The channel that owns a slot: "track:<id>", "bus:<id>" or "master:master".
std::string ownerRef(const model::PluginSlot& slot) {
    return slot.master ? std::string("master:") + std::string(model::kMasterId)
           : !slot.busId.empty() ? "bus:" + slot.busId
                                 : "track:" + slot.trackId;
}

// plugin.set_sidechain {slotId, source: {trackId} | {busId} | null}
// (m6c-sidechain): one revision on the slot. An unknown slot, track or bus is
// not_found; a source naming both or neither invalid_params; a loop routing_cycle.
Prepared pluginSetSidechain(const Document& doc, const Command& command) {
    Params p(command);
    model::PluginSlot s = requireSlot(doc, p->string("slotId"));
    const json::Value& source = p->require("source");
    std::optional<model::SidechainSource> key;
    bool onTrack = false;
    if (!source.isNull()) {
        FieldReader r(source, "source");
        onTrack = r.optional("trackId") != nullptr;
        const bool onBus = r.optional("busId") != nullptr;
        if (onTrack == onBus) {
            r.fail(onTrack ? "busId" : "trackId", "a source names exactly one of trackId or busId");
        }
        model::SidechainSource chosen;
        if (onTrack) {
            chosen.trackId = r.string("trackId");
        } else {
            chosen.busId = r.string("busId");
        }
        r.finish();
        key = std::move(chosen);
    }
    p.finish();
    // By the key the source named, so an empty id is a missing track or a
    // missing bus, never the other kind.
    if (key && onTrack) {
        requireTrack(doc, key->trackId);
    } else if (key) {
        requireBus(doc, key->busId);
    }
    s.sidechain = std::move(key);
    const std::string id = s.id;
    const std::string owner = ownerRef(s);
    Document result = doc.withPluginSlot(std::move(s));
    refuseLoop(result, owner);
    return {{slotRef(id)}, std::move(result)};
}


Prepared sessionRename(const Document& doc, const Command& command) {
    Params p(command);
    auto root = doc.root();
    root.name = nameParam(*p);
    p.finish();
    return {{kRoot}, doc.withRoot(std::move(root))};
}

Prepared sessionSetTempo(const Document& doc, const Command& command) {
    Params p(command);
    const json::Value& tempo = p->require("tempo");
    if (tempo.kind() != json::Value::Kind::array) {
        p->fail("tempo", "must be an array");
    }
    auto root = doc.root();
    root.tempo.clear();
    for (const json::Value& point : tempo.asArray()) {
        FieldReader t(point, "tempo[]");
        time::TempoPoint tp;
        tp.position = time::MusicTime{t.int64String("ticks")};
        tp.milliBpm = static_cast<std::int32_t>(t.integer("milliBpm", INT32_MIN, INT32_MAX));
        t.finish();
        root.tempo.push_back(tp);
    }
    p.finish();
    return {{kRoot}, doc.withRoot(std::move(root))};
}

// The left and right locators (m5-ui-engine-loop-click), audio-domain frames
// as decimal strings. A number or a malformed string is invalid_params (the
// field reader's ModelError); an order or range problem is the document's
// invalid_locators.
Prepared sessionSetLocators(const Document& doc, const Command& command) {
    Params p(command);
    model::Locators value;
    value.left = p->int64String("left");
    value.right = p->int64String("right");
    p.finish();
    return {{EntityRef{EntityType::locators, std::string(model::kLocatorsId)}}, doc.withLocators(value)};
}

// The master gain (m5b-engine-master): {gainMilliDb}, the track gain's range and
// error. The entity exists only while it is not at its defaults (gain 0 dB,
// unmuted, no inserts; m6c-engine-master-channel), so 0 on a master at its other
// defaults removes it, or leaves the document as it is when there is none (a
// revision with an empty diff, as track.set_gain to the value already set). The
// mute and the inserts are kept. Always declares exactly master:master, so a
// master change never touches root:root.
Prepared masterSetGain(const Document& doc, const Command& command) {
    Params p(command);
    const Gain gain = gainParam(*p, "gainMilliDb");
    p.finish();
    model::Master m = masterOf(doc);
    m.gain = gain;
    return {{kMasterRef}, storeMaster(doc, std::move(m))};
}

// The master mute (m6c-engine-master-channel): {muted}, a required boolean. As
// master.set_gain: declares exactly master:master, and unmuting a master at its
// other defaults removes the entity.
Prepared masterSetMute(const Document& doc, const Command& command) {
    Params p(command);
    const bool muted = p->boolean("muted");
    p.finish();
    model::Master m = masterOf(doc);
    m.mute = muted;
    return {{kMasterRef}, storeMaster(doc, std::move(m))};
}

// A track's input (m5b-engine-record): {port, channels} or null, as one edit of
// the track. A negative port, channels other than 1 or 2, a missing or extra
// field are invalid_params (the field reader's ModelError).
Prepared trackSetInput(const Document& doc, const Command& command) {
    return editTrack(doc, command, [&command](Track& t, FieldReader& r) {
        requireKind(t, model::TrackKind::audio, command.op());
        const json::Value& input = r.require("input");
        if (input.isNull()) {
            t.input.reset();
            return;
        }
        FieldReader in(input, "input");
        model::TrackInput value;
        value.port = static_cast<std::int32_t>(in.integer("port", 0, INT32_MAX));
        value.channels = static_cast<std::int32_t>(in.integer("channels", 1, 2));
        in.finish();
        t.input = value;
    });
}

// An instrument track's MIDI input (m6b-midi-model): {port, channel} or null, as
// one edit of the track; invalid_params as track.set_input, and on an audio track.
Prepared trackSetMidiInput(const Document& doc, const Command& command) {
    return editTrack(doc, command, [&command](Track& t, FieldReader& r) {
        requireKind(t, model::TrackKind::instrument, command.op());
        const json::Value& input = r.require("input");
        if (input.isNull()) {
            t.midiInput.reset();
            return;
        }
        FieldReader in(input, "input");
        model::TrackMidiInput value;
        value.port = static_cast<std::int32_t>(in.integer("port", 0, INT32_MAX));
        value.channel = static_cast<std::int32_t>(in.integer("channel", 0, model::kMaxMidiChannel));
        in.finish();
        t.midiInput = value;
    });
}

// ---- MIDI clips (m6b-midi-model) --------------------------------------------

// A MIDI clip's position: the music domain only.
time::MusicTime midiPositionParam(FieldReader& r) {
    const time::Position position = positionParam(r, "position");
    if (position.domain != time::Domain::music) {
        r.fail("position", "must be in the music domain");
    }
    return time::MusicTime{position.value};
}

// A range or an event the model refuses is a bad parameter here, whatever the
// code validate() has for it.
void requireMidiClipParams(const model::MidiClip& clip) {
    if (const std::string_view fault = model::midiClipFault(clip); !fault.empty()) {
        throw CommandError("invalid_params",
                           std::string(fault) +
                               ": a MIDI clip has position >= 0, length >= 1 and position + length <= 2^42 ticks, and "
                               "at most 65536 channel voice messages in non-decreasing ticks from 0 to its length");
    }
}

// One edit of one MIDI clip, declaring exactly the clip.
Prepared editMidiClip(const Document& doc, const Command& command,
                      const std::function<void(model::MidiClip&, FieldReader&)>& edit) {
    Params p(command);
    const std::string id = p->string("clipId");
    const model::MidiClip* found = doc.midiClip(id);
    if (found == nullptr) {
        throw CommandError("not_found", "no MIDI clip with id " + id);
    }
    model::MidiClip c = *found;
    edit(c, *p);
    p.finish();
    requireMidiClipParams(c);
    return {{midiClipRef(id)}, doc.withMidiClip(std::move(c))};
}

Prepared midiClipPlace(const Document& doc, const Command& command) {
    Params p(command);
    model::MidiClip c;
    c.id = p->string("clipId");
    c.trackId = p->string("trackId");
    c.position = midiPositionParam(*p);
    c.length = p->int64String("length");
    c.events = model::detail::midiEvents(*p, "events");
    if (p->optional("lane") != nullptr) {
        c.lane = laneParam(*p);
    }
    if (p->optional("muted") != nullptr) {
        c.muted = p->boolean("muted");
    }
    p.finish();
    requireMidiClipParams(c);
    if (doc.midiClip(c.id) != nullptr) {
        throw CommandError("already_exists", "a MIDI clip with id " + c.id + " already exists");
    }
    requireKind(requireTrack(doc, c.trackId), model::TrackKind::instrument, command.op());
    const std::string id = c.id;
    return {{midiClipRef(id)}, doc.withMidiClip(std::move(c))};
}

Prepared midiClipMove(const Document& doc, const Command& command) {
    return editMidiClip(doc, command, [&](model::MidiClip& c, FieldReader& r) {
        c.position = midiPositionParam(r);
        if (r.optional("trackId") != nullptr) {
            c.trackId = r.string("trackId");
            requireKind(requireTrack(doc, c.trackId), model::TrackKind::instrument, command.op());
        }
    });
}

Prepared midiClipRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("clipId");
    p.finish();
    if (doc.midiClip(id) == nullptr) {
        throw CommandError("not_found", "no MIDI clip with id " + id);
    }
    return {{midiClipRef(id)}, doc.withoutMidiClip(id)};
}

// A track's notes (m5b-engine-track-notes): plain text stored byte for byte;
// "" removes the field, so the track hashes as it did before it had notes. Over
// kMaxTrackNotesBytes, malformed UTF-8, a control character other than tab, LF
// and CR or a display-unsafe character is invalid_notes; a non-string (null
// included), a missing or an extra field is invalid_params.
Prepared trackSetNotes(const Document& doc, const Command& command) {
    return editTrack(doc, command, [](Track& t, FieldReader& r) {
        std::string notes = r.string("notes");
        if (notes.empty()) {
            t.notes.reset();
            return;
        }
        if (!model::isValidTrackNotes(notes)) {
            throw CommandError("invalid_notes", "track notes are at most 16384 bytes of well-formed UTF-8 without a control character "
                               "other than tab, LF and CR or a text-direction control");
        }
        t.notes = std::move(notes);
    });
}

// A track's monitoring mode (m5b-engine-monitoring): {trackId, monitor: "off" |
// "auto" | "input"}, one edit of the track. Any other value, a missing or an
// extra field is invalid_params (the field reader's ModelError).
Prepared trackSetMonitor(const Document& doc, const Command& command) {
    return editTrack(doc, command, [](Track& t, FieldReader& r) {
        const std::optional<model::MonitorMode> mode = model::monitorModeFromName(r.string("monitor"));
        if (!mode) {
            r.fail("monitor", "must be off, auto or input");
        }
        t.monitor = *mode;
    });
}

// ---- buses and sends (m5b-engine-buses-sends) -------------------------------

Prepared editBus(const Document& doc, const Command& command,
                 const std::function<void(model::Bus&, FieldReader&)>& edit) {
    Params p(command);
    model::Bus b = requireBus(doc, p->string("busId"));
    edit(b, *p);
    p.finish();
    const std::string id = b.id;
    return {{busRef(id)}, doc.withBus(std::move(b))};
}

Prepared editSend(const Document& doc, const Command& command,
                  const std::function<void(model::Send&, FieldReader&)>& edit) {
    Params p(command);
    model::Send s = requireSend(doc, p->string("sendId"));
    edit(s, *p);
    p.finish();
    const std::string id = s.id;
    return {{sendRef(id)}, doc.withSend(std::move(s))};
}

// bus.add {busId, name, index?}: a stereo bus at 0 dB, centre, feeding the master.
Prepared busAdd(const Document& doc, const Command& command) {
    Params p(command);
    model::Bus b;
    b.id = p->string("busId");
    b.name = nameParam(*p);
    auto root = doc.root();
    std::size_t index = root.busOrder.size();
    if (p->optional("index") != nullptr) {
        index = static_cast<std::size_t>(p->integer("index", 0, static_cast<std::int64_t>(root.busOrder.size())));
    }
    p.finish();
    if (doc.bus(b.id) != nullptr) {
        throw CommandError("already_exists", "a bus with id " + b.id + " already exists");
    }
    root.busOrder.insert(root.busOrder.begin() + static_cast<std::ptrdiff_t>(index), b.id);
    const std::string id = b.id;
    return {{kRoot, busRef(id)}, doc.withBus(std::move(b)).withRoot(std::move(root))};
}

// bus.remove {busId}: the bus, its sends and slots; every track and bus that
// outputs to it feeds the master afterwards. All of it is declared.
Prepared busRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("busId");
    p.finish();
    requireBus(doc, id);
    DeclaredEffects effects{kRoot, busRef(id)};
    Document result = doc;
    for (const model::PluginSlot* s : doc.slotsOnBus(id)) {
        effects.insert(slotRef(s->id));
        result = result.withoutPluginSlot(s->id);
        removeLanesOn(doc, "plugin_slot:" + s->id, result, effects);
    }
    for (const model::Send* s : doc.allSends()) {
        if (s->busId != id) {
            continue;
        }
        effects.insert(sendRef(s->id));
        result = result.withoutSend(s->id);
        removeLanesOn(doc, "send:" + s->id, result, effects);
        Track owner = *result.track(s->trackId);
        owner.sends.erase(std::remove(owner.sends.begin(), owner.sends.end(), s->id), owner.sends.end());
        effects.insert(trackRef(owner.id));
        result = result.withTrack(std::move(owner));
    }
    for (const Track* t : doc.tracksInOrder()) {
        if (t->output == id) {
            Track rerouted = *result.track(t->id);
            rerouted.output.reset();
            effects.insert(trackRef(rerouted.id));
            result = result.withTrack(std::move(rerouted));
        }
    }
    for (const model::Bus* b : doc.allBuses()) {
        if (b->output == id) {
            model::Bus rerouted = *b;
            rerouted.output.reset();
            effects.insert(busRef(rerouted.id));
            result = result.withBus(std::move(rerouted));
        }
    }
    removeLanesOn(doc, "bus:" + id, result, effects);
    leaveGroup(doc, "bus:" + id, result, effects);
    clearKeysFrom(doc, "bus:" + id, result, effects);
    auto root = doc.root();
    root.busOrder.erase(std::remove(root.busOrder.begin(), root.busOrder.end(), id), root.busOrder.end());
    return {std::move(effects), result.withoutBus(id).withRoot(std::move(root))};
}

// bus.set_output {busId, output: {busId} | null}: a route back to the bus itself,
// directly or through other channels (a chain of buses, or since m6c-sidechain
// a key edge), is routing_cycle.
Prepared busSetOutput(const Document& doc, const Command& command) {
    Prepared prepared =
        editBus(doc, command, [&doc](model::Bus& b, FieldReader& r) { b.output = outputParam(doc, r); });
    refuseLoop(prepared.result, "bus:" + prepared.effects.begin()->id);
    return prepared;
}

// track.set_output {trackId, output: {busId} | null}: since m6c-sidechain a route
// can close a loop through a key edge (routing_cycle).
Prepared trackSetOutput(const Document& doc, const Command& command) {
    Prepared prepared =
        editTrack(doc, command, [&doc](Track& t, FieldReader& r) { t.output = outputParam(doc, r); });
    refuseLoop(prepared.result, "track:" + prepared.effects.begin()->id);
    return prepared;
}

// send.add {sendId, trackId, busId, levelMilliDb?, pre?, enabled?, index?}.
Prepared sendAdd(const Document& doc, const Command& command) {
    Params p(command);
    model::Send s;
    s.id = p->string("sendId");
    s.trackId = p->string("trackId");
    s.busId = p->string("busId");
    if (p->optional("levelMilliDb") != nullptr) {
        s.level = gainParam(*p, "levelMilliDb");
    }
    if (p->optional("pre") != nullptr) {
        s.pre = p->boolean("pre");
    }
    if (p->optional("enabled") != nullptr) {
        s.enabled = p->boolean("enabled");
    }
    const bool hasIndex = p->optional("index") != nullptr;
    const std::int64_t index = hasIndex ? p->integer("index", 0, INT32_MAX) : -1;
    p.finish();
    if (doc.send(s.id) != nullptr) {
        throw CommandError("already_exists", "a send with id " + s.id + " already exists");
    }
    Track t = requireTrack(doc, s.trackId);
    requireBus(doc, s.busId);
    if (index > static_cast<std::int64_t>(t.sends.size())) {
        throw CommandError("invalid_params", "send.add: index is past the end of the track's sends");
    }
    const auto at = hasIndex ? static_cast<std::size_t>(index) : t.sends.size();
    t.sends.insert(t.sends.begin() + static_cast<std::ptrdiff_t>(at), s.id);
    const std::string id = s.id;
    const std::string trackId = t.id;
    Document result = doc.withSend(std::move(s)).withTrack(std::move(t));
    // A send feeds its bus enabled or not, so it can close a loop through a key
    // edge (m6c-sidechain).
    refuseLoop(result, "track:" + trackId);
    return {{trackRef(trackId), sendRef(id)}, std::move(result)};
}

Prepared sendRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("sendId");
    p.finish();
    Track t = requireTrack(doc, requireSend(doc, id).trackId);
    t.sends.erase(std::remove(t.sends.begin(), t.sends.end(), id), t.sends.end());
    const std::string trackId = t.id;
    DeclaredEffects effects{trackRef(trackId), sendRef(id)};
    Document result = doc.withoutSend(id).withTrack(std::move(t));
    removeLanesOn(doc, "send:" + id, result, effects);
    return {std::move(effects), std::move(result)};
}

// Clip fades (m5b-engine-clip-fades): {clipId, fadeIn?, fadeOut?}, at least one
// side, each {length, curve} with a decimal length >= 0 ("0" removes the side).
// A malformed side or a missing one is invalid_params; an over-long fade is the
// document's invalid_fade. One edit of the clip, so it declares clip:<id> only.
Prepared clipSetFade(const Document& doc, const Command& command) {
    return editClip(doc, command, [](Clip& c, FieldReader& r) {
        bool any = false;
        const auto side = [&r, &any](std::string_view key, model::Fade& out) {
            const json::Value* found = r.optional(key);
            if (found == nullptr) {
                return;
            }
            any = true;
            FieldReader f(*found, std::string(key));
            const std::int64_t frames = f.int64String("length");
            if (frames < 0) {
                f.fail("length", "must not be negative");
            }
            const auto curve = model::fadeCurveFromName(f.string("curve"));
            if (!curve) {
                f.fail("curve", "must be linear or equal_power");
            }
            f.finish();
            out = frames == 0 ? model::Fade{} : model::Fade{frames, *curve};
        };
        side("fadeIn", c.fadeIn);
        side("fadeOut", c.fadeOut);
        if (!any) {
            throw CommandError("invalid_params", "clip.set_fade needs fadeIn, fadeOut or both");
        }
    });
}

// clip.trim (sourceStart, length). Fades that no longer fit the new length are
// shortened in the same edit: the fade in keeps min(fadeIn, length), the fade
// out takes min(fadeOut, length - fadeIn); a side shortened to 0 is removed.
Prepared clipTrim(const Document& doc, const Command& command) {
    return editClip(doc, command, [](Clip& c, FieldReader& r) {
        c.sourceStart = r.int64String("sourceStart");
        c.length = r.int64String("length");
        if (c.length > 0 && c.fadeIn.length + c.fadeOut.length > c.length) {
            c.fadeIn.length = std::min(c.fadeIn.length, c.length);
            c.fadeOut.length = std::min(c.fadeOut.length, c.length - c.fadeIn.length);
            for (model::Fade* fade : {&c.fadeIn, &c.fadeOut}) {
                if (fade->length == 0) {
                    *fade = model::Fade{};
                }
            }
        }
    });
}

// ---- markers (m5b-engine-markers) ------------------------------------------
// Each command declares exactly marker:<id>. Ranges and a taken number are the
// document's validate() codes (invalid_marker, marker_number_taken); a name is
// nameParam's rule (invalid_name); a missing or mistyped field is invalid_params.

const model::Marker& requireMarker(const Document& doc, const std::string& id) {
    const model::Marker* m = doc.marker(id);
    if (m == nullptr) {
        throw CommandError("not_found", "no marker with id " + id);
    }
    return *m;
}

// The lowest number >= 1 no marker of the kind holds in `doc`.
std::int32_t lowestFreeMarkerNumber(const Document& doc, bool cycle) {
    std::vector<std::int32_t> taken;
    for (const model::Marker* m : doc.allMarkers()) {
        if (m->isCycle() == cycle) {
            taken.push_back(m->number);
        }
    }
    std::sort(taken.begin(), taken.end());
    std::int32_t next = model::kMinMarkerNumber;
    for (const std::int32_t number : taken) {
        if (number == next) {
            ++next;
        } else if (number > next) {
            break;
        }
    }
    return next;
}

// marker.add {markerId, position, length?, name?, number?}.
Prepared markerAdd(const Document& doc, const Command& command) {
    Params p(command);
    model::Marker m;
    m.id = p->string("markerId");
    m.position = p->int64String("position");
    if (p->optional("length") != nullptr) {
        m.length = p->int64String("length");
    }
    if (p->optional("name") != nullptr) {
        m.name = nameParam(*p);
    }
    const bool hasNumber = p->optional("number") != nullptr;
    if (hasNumber) {
        m.number = static_cast<std::int32_t>(p->integer("number", INT32_MIN, INT32_MAX));
    }
    p.finish();
    if (doc.marker(m.id) != nullptr) {
        throw CommandError("already_exists", "a marker with id " + m.id + " already exists");
    }
    if (!hasNumber) {
        m.number = lowestFreeMarkerNumber(doc, m.isCycle());
    }
    const std::string id = m.id;
    return {{markerRef(id)}, doc.withMarker(std::move(m))};
}

// marker.move {markerId, position, length?}: number and name stay; a length
// resizes a cycle marker and is invalid_params on a position marker (a marker
// never changes its kind).
Prepared markerMove(const Document& doc, const Command& command) {
    Params p(command);
    model::Marker m = requireMarker(doc, p->string("markerId"));
    m.position = p->int64String("position");
    if (p->optional("length") != nullptr) {
        if (!m.isCycle()) {
            p->fail("length", "only a cycle marker has a length; a marker never changes its kind");
        }
        m.length = p->int64String("length");
    }
    p.finish();
    const std::string id = m.id;
    return {{markerRef(id)}, doc.withMarker(std::move(m))};
}

Prepared markerRename(const Document& doc, const Command& command) {
    Params p(command);
    model::Marker m = requireMarker(doc, p->string("markerId"));
    m.name = nameParam(*p);
    p.finish();
    const std::string id = m.id;
    return {{markerRef(id)}, doc.withMarker(std::move(m))};
}

Prepared markerRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("markerId");
    p.finish();
    requireMarker(doc, id);
    return {{markerRef(id)}, doc.withoutMarker(id)};
}

// ---- automation lanes (m6a-lanes) ------------------------------------------
// Each command declares exactly automation_lane:<id>. The target, the points'
// order and ranges, their count and one lane per target are the document's
// validate() codes (invalid_lane_target, invalid_lane_points, too_many_points,
// lane_target_taken); a target entity that does not exist is not_found here; a
// missing, mistyped or extra field is invalid_params.

const model::AutomationLane& requireLane(const Document& doc, const std::string& id) {
    const model::AutomationLane* lane = doc.automationLane(id);
    if (lane == nullptr) {
        throw CommandError("not_found", "no automation lane with id " + id);
    }
    return *lane;
}

// [{position, value}, ...]: decimal-string positions, integer values.
std::vector<model::AutomationPoint> pointsParam(FieldReader& r) {
    const json::Value& list = r.require("points");
    if (list.kind() != json::Value::Kind::array) {
        r.fail("points", "must be an array");
    }
    std::vector<model::AutomationPoint> points;
    points.reserve(list.asArray().size());
    for (const json::Value& point : list.asArray()) {
        FieldReader p(point, "points[]");
        model::AutomationPoint parsed;
        parsed.position = p.int64String("position");
        parsed.value = static_cast<std::int32_t>(p.integer("value", INT32_MIN, INT32_MAX));
        p.finish();
        points.push_back(parsed);
    }
    return points;
}

// A target the lanes do not take is invalid_params; a target entity that does
// not exist is not_found.
void requireLaneTarget(const Document& doc, const model::AutomationTarget& lane, std::string_view op) {
    const auto colon = lane.ref.find(':');
    const std::string kind = colon == std::string::npos ? std::string{} : lane.ref.substr(0, colon);
    const std::string target = colon == std::string::npos ? std::string{} : lane.ref.substr(colon + 1);
    // A plugin slot's lane names the instance's parameter id (m6a-precision).
    const bool known = isPassTarget(lane) ||
                       (kind == "plugin_slot" && !lane.param.empty() && lane.param.size() <= model::kMaxLaneParamBytes);
    if (!known) {
        throw CommandError("invalid_params", std::string(op) +
                                                 ": a lane targets track:<id> or bus:<id> (gain, pan), "
                                                 "send:<id> (level), master:master (gain) or plugin_slot:<id> (a "
                                                 "parameter id of 1 to 256 bytes)");
    }
    const bool missing = (kind == "track" && doc.track(target) == nullptr) ||
                         (kind == "bus" && doc.bus(target) == nullptr) ||
                         (kind == "send" && doc.send(target) == nullptr) ||
                         (kind == "plugin_slot" && doc.pluginSlot(target) == nullptr);
    if (missing) {
        throw CommandError("not_found", "no " + kind + " with id " + target);
    }
}

// automation.add_lane {laneId, target: {ref, param}, points?, read?}.
Prepared automationAddLane(const Document& doc, const Command& command) {
    Params p(command);
    model::AutomationLane lane;
    lane.id = p->string("laneId");
    {
        FieldReader t(p->require("target"), "target");
        lane.target.ref = t.string("ref");
        lane.target.param = t.string("param");
        t.finish();
    }
    if (p->optional("points") != nullptr) {
        lane.points = pointsParam(*p);
    }
    if (p->optional("read") != nullptr) {
        lane.read = p->boolean("read");
    }
    p.finish();
    if (doc.automationLane(lane.id) != nullptr) {
        throw CommandError("already_exists", "an automation lane with id " + lane.id + " already exists");
    }
    requireLaneTarget(doc, lane.target, "automation.add_lane");
    const std::string id = lane.id;
    return {{laneRef(id)}, doc.withAutomationLane(std::move(lane))};
}

// automation.write_pass {laneId, target: {ref, param}, start, end, points,
// mode, trim?} (m6a-write-passes; spec, "siann-model", M6a
// automation.write_pass): replaces [start, end] of the lane with the pass's
// points, between guards that keep the old curve outside the range, and turns
// read on. Creates the lane when laneId names none.
Prepared automationWritePass(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("laneId");
    model::AutomationTarget target;
    {
        FieldReader t(p->require("target"), "target");
        target.ref = t.string("ref");
        target.param = t.string("param");
        t.finish();
    }
    const std::int64_t start = p->int64String("start");
    const std::int64_t end = p->int64String("end");
    const std::vector<model::AutomationPoint> points = pointsParam(*p);
    const std::string mode = p->string("mode");
    const bool trim = p->optional("trim") != nullptr && p->boolean("trim");
    p.finish();
    if (mode != "write" && mode != "touch" && mode != "latch") {
        p->fail("mode", "must be write, touch or latch");
    }
    if (trim && mode == "write") {
        p->fail("trim", "trim is a Touch or Latch pass's");
    }
    if (!isPassTarget(target)) {
        throw CommandError("invalid_params", "automation.write_pass: a pass targets track:<id> or bus:<id> (gain, pan), "
                                             "send:<id> (level) or master:master (gain)");
    }
    // The range and the points: inside [0, 2^42], start <= end, at least one
    // point, strictly increasing, each inside the range, each value in range.
    const bool gainLike = target.param != "pan";
    bool valid = start >= 0 && start <= end && end <= time::kMaxPositionMagnitude && !points.empty();
    for (std::size_t i = 0; valid && i < points.size(); ++i) {
        const model::AutomationPoint& point = points[i];
        valid = point.position >= start && point.position <= end &&
                (i == 0 || point.position > points[i - 1].position) &&
                (gainLike ? Gain{point.value}.isValid() : point.value >= model::kPanMin && point.value <= model::kPanMax);
    }
    if (!valid) {
        throw CommandError("invalid_lane_points",
                           "a write pass's range is 0 <= start <= end <= 2^42 and its points, at least one, are "
                           "strictly increasing inside it with values in the target's range");
    }
    model::AutomationLane lane;
    if (const model::AutomationLane* existing = doc.automationLane(id)) {
        if (!(existing->target == target)) {
            throw CommandError("already_exists",
                               "the automation lane " + id + " targets " + existing->target.ref + " " +
                                   existing->target.param);
        }
        lane = *existing;
    } else {
        requireLaneTarget(doc, target, "automation.write_pass");
        if (doc.laneFor(target.ref, target.param) != nullptr) {
            throw CommandError("lane_target_taken", "another lane already targets " + target.ref + " " + target.param);
        }
        lane.id = id;
        lane.target = target;
    }
    // The guards hold the old curve where the range meets it: the old points
    // whether or not the lane reads, or the static value without points.
    const auto oldAt = [&](std::int64_t position) {
        return lane.points.empty() ? staticTargetValue(doc, target)
                                   : curveValueAt(lane.points, target.param, position);
    };
    const auto sitsAt = [&](std::int64_t position) {
        return std::any_of(lane.points.begin(), lane.points.end(),
                           [position](const model::AutomationPoint& point) { return point.position == position; });
    };
    std::vector<model::AutomationPoint> merged;
    for (const model::AutomationPoint& point : lane.points) {
        if (point.position < start) {
            merged.push_back(point);
        }
    }
    if (start > 0 && !sitsAt(start - 1)) {
        merged.push_back({start - 1, oldAt(start - 1)});
    }
    merged.insert(merged.end(), points.begin(), points.end());
    if (end < time::kMaxPositionMagnitude && !sitsAt(end + 1)) {
        merged.push_back({end + 1, oldAt(end + 1)});
    }
    for (const model::AutomationPoint& point : lane.points) {
        if (point.position > end) {
            merged.push_back(point);
        }
    }
    if (merged.size() > model::kMaxAutomationPoints) {
        throw CommandError("too_many_points", "a lane holds at most 65536 points");
    }
    lane.points = std::move(merged);
    lane.read = true;
    return {{laneRef(id)}, doc.withAutomationLane(std::move(lane))};
}

Prepared automationRemoveLane(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("laneId");
    p.finish();
    requireLane(doc, id);
    return {{laneRef(id)}, doc.withoutAutomationLane(id)};
}

// automation.set_points {laneId, points}: replaces the whole list.
Prepared automationSetPoints(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("laneId");
    std::vector<model::AutomationPoint> points = pointsParam(*p);
    p.finish();
    model::AutomationLane lane = requireLane(doc, id);
    lane.points = std::move(points);
    return {{laneRef(id)}, doc.withAutomationLane(std::move(lane))};
}

Prepared automationSetRead(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("laneId");
    const bool read = p->boolean("read");
    p.finish();
    model::AutomationLane lane = requireLane(doc, id);
    lane.read = read;
    return {{laneRef(id)}, doc.withAutomationLane(std::move(lane))};
}

// ---- VCAs and groups (m6c-groups-vca) ----------------------------------------

const model::Vca& requireVca(const Document& doc, const std::string& id) {
    const model::Vca* v = doc.vca(id);
    if (v == nullptr) {
        throw CommandError("not_found", "no VCA with id " + id);
    }
    return *v;
}

const model::Group& requireGroup(const Document& doc, const std::string& id) {
    const model::Group* g = doc.group(id);
    if (g == nullptr) {
        throw CommandError("not_found", "no group with id " + id);
    }
    return *g;
}

// A member ref's entity: track:<id> or bus:<id>, as members holds it.
EntityRef memberRef(const std::string& ref) {
    const std::size_t colon = ref.find(':');
    const std::string id = ref.substr(colon + 1);
    return ref.compare(0, colon, "track") == 0 ? trackRef(id) : busRef(id);
}

// members: an array of "track:<id>" and "bus:<id>" refs to channels that exist,
// each once, returned sorted. Another ref or a repeat is invalid_params; a
// channel that does not exist is not_found.
std::vector<std::string> membersParam(const Document& doc, FieldReader& r) {
    const json::Value& list = r.require("members");
    if (list.kind() != json::Value::Kind::array) {
        r.fail("members", "must be an array of track:<id> and bus:<id> refs");
    }
    std::vector<std::string> members;
    for (const json::Value& item : list.asArray()) {
        if (item.kind() != json::Value::Kind::string) {
            r.fail("members", "must contain strings");
        }
        const std::string& ref = item.asString();
        const std::size_t colon = ref.find(':');
        const std::string kind = colon == std::string::npos ? ref : ref.substr(0, colon);
        const std::string id = colon == std::string::npos ? std::string() : ref.substr(colon + 1);
        if ((kind != "track" && kind != "bus") || id.empty()) {
            r.fail("members", "a member is track:<id> or bus:<id>, not " + ref);
        }
        if (kind == "track" ? doc.track(id) == nullptr : doc.bus(id) == nullptr) {
            throw CommandError("not_found", "no " + kind + " with id " + id);
        }
        members.push_back(ref);
    }
    std::sort(members.begin(), members.end());
    if (std::adjacent_find(members.begin(), members.end()) != members.end()) {
        r.fail("members", "must not repeat a channel");
    }
    return members;
}

// group.set_vca's vcaId: a VCA that exists, or null for none.
std::optional<std::string> vcaIdParam(const Document& doc, FieldReader& r) {
    if (r.require("vcaId").kind() == json::Value::Kind::null) {
        return std::nullopt;
    }
    return requireVca(doc, r.string("vcaId")).id;
}

Prepared editVca(const Document& doc, const Command& command,
                 const std::function<void(model::Vca&, FieldReader&)>& edit) {
    Params p(command);
    model::Vca v = requireVca(doc, p->string("vcaId"));
    edit(v, *p);
    p.finish();
    const std::string id = v.id;
    return {{vcaRef(id)}, doc.withVca(std::move(v))};
}

Prepared editGroup(const Document& doc, const Command& command,
                   const std::function<void(model::Group&, FieldReader&)>& edit) {
    Params p(command);
    model::Group g = requireGroup(doc, p->string("groupId"));
    edit(g, *p);
    p.finish();
    const std::string id = g.id;
    return {{groupRef(id)}, doc.withGroup(std::move(g))};
}

// A change to every member of a group, in one revision: each member is declared
// (not the group), whether or not its value changes.
Prepared editMembers(const Document& doc, const Command& command,
                     const std::function<void(Track&)>& onTrack, const std::function<void(model::Bus&)>& onBus,
                     const std::function<void(FieldReader&)>& read) {
    Params p(command);
    const std::string groupId = p->string("groupId");
    const model::Group& g = requireGroup(doc, groupId);
    read(*p);
    p.finish();
    DeclaredEffects effects;
    Document result = doc;
    for (const std::string& ref : g.members) {
        const EntityRef member = memberRef(ref);
        effects.insert(member);
        if (member.type == EntityType::track) {
            Track t = *doc.track(member.id);
            onTrack(t);
            result = result.withTrack(std::move(t));
        } else {
            model::Bus b = *doc.bus(member.id);
            onBus(b);
            result = result.withBus(std::move(b));
        }
    }
    return {std::move(effects), std::move(result)};
}

// vca.add {vcaId, name}: at 0 dB, not muted.
Prepared vcaAdd(const Document& doc, const Command& command) {
    Params p(command);
    model::Vca v;
    v.id = p->string("vcaId");
    v.name = nameParam(*p);
    p.finish();
    if (doc.vca(v.id) != nullptr) {
        throw CommandError("already_exists", "a VCA with id " + v.id + " already exists");
    }
    const std::string id = v.id;
    return {{vcaRef(id)}, doc.withVca(std::move(v))};
}

// vca.remove {vcaId}: the groups that name it keep their members and lose vcaId.
Prepared vcaRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("vcaId");
    p.finish();
    requireVca(doc, id);
    DeclaredEffects effects{vcaRef(id)};
    Document result = doc;
    for (const model::Group* g : doc.allGroups()) {
        if (g->vcaId == id) {
            model::Group edited = *g;
            edited.vcaId.reset();
            effects.insert(groupRef(edited.id));
            result = result.withGroup(std::move(edited));
        }
    }
    return {std::move(effects), result.withoutVca(id)};
}

// group.add {groupId, name, members?, vcaId?}: members default to none, vcaId to
// no VCA. vcaId is a VCA's id when given: null is group.set_vca's way to clear
// it and invalid_params here (r.string refuses it). A channel already in another
// group is group_conflict (validate).
Prepared groupAdd(const Document& doc, const Command& command) {
    Params p(command);
    model::Group g;
    g.id = p->string("groupId");
    g.name = nameParam(*p);
    if (p->optional("members") != nullptr) {
        g.members = membersParam(doc, *p);
    }
    if (p->optional("vcaId") != nullptr) {
        g.vcaId = requireVca(doc, p->string("vcaId")).id;
    }
    p.finish();
    if (doc.group(g.id) != nullptr) {
        throw CommandError("already_exists", "a group with id " + g.id + " already exists");
    }
    const std::string id = g.id;
    return {{groupRef(id)}, doc.withGroup(std::move(g))};
}

Prepared groupRemove(const Document& doc, const Command& command) {
    Params p(command);
    const std::string id = p->string("groupId");
    p.finish();
    requireGroup(doc, id);
    return {{groupRef(id)}, doc.withoutGroup(id)};
}

// group.adjust_gain {groupId, deltaMilliDb}: every member's gain moves by the
// delta; a member at minus infinity stays there. A member the delta would take
// out of [-144 dB, +24 dB] refuses the whole command (invalid_gain).
Prepared groupAdjustGain(const Document& doc, const Command& command) {
    std::int64_t delta = 0;
    const auto moved = [&delta](Gain gain) {
        if (gain.isMinusInfinity()) {
            return gain;
        }
        const std::int64_t to = static_cast<std::int64_t>(gain.milliDb) + delta;
        if (to < Gain::kMinMilliDb || to > Gain::kMaxMilliDb) {
            throw CommandError("invalid_gain", "the delta takes a member's gain out of -144 dB to +24 dB");
        }
        return Gain{static_cast<std::int32_t>(to)};
    };
    return editMembers(
        doc, command, [&moved](Track& t) { t.gain = moved(t.gain); },
        [&moved](model::Bus& b) { b.gain = moved(b.gain); },
        [&delta](FieldReader& r) { delta = r.integer("deltaMilliDb", INT32_MIN, INT32_MAX); });
}

Prepared groupSetMute(const Document& doc, const Command& command) {
    bool value = false;
    return editMembers(
        doc, command, [&value](Track& t) { t.mute = value; }, [&value](model::Bus& b) { b.mute = value; },
        [&value](FieldReader& r) { value = r.boolean("mute"); });
}

Prepared groupSetSolo(const Document& doc, const Command& command) {
    bool value = false;
    return editMembers(
        doc, command, [&value](Track& t) { t.solo = value; }, [&value](model::Bus& b) { b.solo = value; },
        [&value](FieldReader& r) { value = r.boolean("solo"); });
}

using Handler = Prepared (*)(const Document&, const Command&);

const std::map<std::string, Handler, std::less<>>& registry() {
    static const std::map<std::string, Handler, std::less<>> handlers = {
        {"automation.add_lane", &automationAddLane},
        {"automation.remove_lane", &automationRemoveLane},
        {"automation.set_points", &automationSetPoints},
        {"automation.set_read", &automationSetRead},
        {"automation.write_pass", &automationWritePass},
        {"bus.add", &busAdd},
        {"bus.remove", &busRemove},
        {"bus.rename",
         [](const Document& d, const Command& c) {
             return editBus(d, c, [](model::Bus& b, FieldReader& r) { b.name = nameParam(r); });
         }},
        {"bus.set_gain",
         [](const Document& d, const Command& c) {
             return editBus(d, c, [](model::Bus& b, FieldReader& r) { b.gain = gainParam(r, "gainMilliDb"); });
         }},
        {"bus.set_mute",
         [](const Document& d, const Command& c) {
             return editBus(d, c, [](model::Bus& b, FieldReader& r) { b.mute = r.boolean("mute"); });
         }},
        {"bus.set_output", &busSetOutput},
        {"bus.set_pan",
         [](const Document& d, const Command& c) {
             return editBus(d, c, [](model::Bus& b, FieldReader& r) {
                 b.pan = static_cast<std::int32_t>(r.integer("pan", INT32_MIN, INT32_MAX));
             });
         }},
        {"bus.set_solo",
         [](const Document& d, const Command& c) {
             return editBus(d, c, [](model::Bus& b, FieldReader& r) { b.solo = r.boolean("solo"); });
         }},
        {"clip.move", &clipMove},
        {"clip.place", &clipPlace},
        {"clip.remove", &clipRemove},
        {"clip.set_fade", &clipSetFade},
        {"clip.set_gain",
         [](const Document& d, const Command& c) {
             return editClip(d, c, [](Clip& clip, FieldReader& r) { clip.gain = gainParam(r, "gainMilliDb"); });
         }},
        // m6b-clip-lane: {clipId, lane}, a required integer from 0 to 255.
        {"clip.set_lane",
         [](const Document& d, const Command& c) {
             return editClip(d, c, [](Clip& clip, FieldReader& r) { clip.lane = laneParam(r); });
         }},
        // m6a-engine-clip-mute: {clipId, muted}, a required boolean.
        {"clip.set_mute",
         [](const Document& d, const Command& c) {
             return editClip(d, c, [](Clip& clip, FieldReader& r) { clip.muted = r.boolean("muted"); });
         }},
        {"clip.trim", &clipTrim},
        {"group.add", &groupAdd},
        {"group.adjust_gain", &groupAdjustGain},
        {"group.remove", &groupRemove},
        {"group.rename",
         [](const Document& d, const Command& c) {
             return editGroup(d, c, [](model::Group& g, FieldReader& r) { g.name = nameParam(r); });
         }},
        {"group.set_members",
         [](const Document& d, const Command& c) {
             return editGroup(d, c, [&d](model::Group& g, FieldReader& r) { g.members = membersParam(d, r); });
         }},
        {"group.set_mute", &groupSetMute},
        {"group.set_solo", &groupSetSolo},
        {"group.set_vca",
         [](const Document& d, const Command& c) {
             return editGroup(d, c, [&d](model::Group& g, FieldReader& r) { g.vcaId = vcaIdParam(d, r); });
         }},
        {"marker.add", &markerAdd},
        {"marker.move", &markerMove},
        {"marker.remove", &markerRemove},
        {"marker.rename", &markerRename},
        {"master.set_gain", &masterSetGain},
        {"master.set_mute", &masterSetMute},
        {"media.add", &mediaAdd},
        {"media.remove", &mediaRemove},
        {"media.rename", &mediaRename},
        {"midi_clip.move", &midiClipMove},
        {"midi_clip.place", &midiClipPlace},
        {"midi_clip.remove", &midiClipRemove},
        {"midi_clip.set_events",
         [](const Document& d, const Command& c) {
             return editMidiClip(d, c, [](model::MidiClip& clip, FieldReader& r) {
                 clip.events = model::detail::midiEvents(r, "events");
             });
         }},
        {"midi_clip.set_mute",
         [](const Document& d, const Command& c) {
             return editMidiClip(d, c,
                                 [](model::MidiClip& clip, FieldReader& r) { clip.muted = r.boolean("muted"); });
         }},
        {"plugin.insert", &pluginInsert},
        {"plugin.remove", &pluginRemove},
        {"plugin.set_bypass", &pluginSetBypass},
        {"plugin.set_sidechain", &pluginSetSidechain},
        {"send.add", &sendAdd},
        {"send.remove", &sendRemove},
        {"send.set_enabled",
         [](const Document& d, const Command& c) {
             return editSend(d, c, [](model::Send& s, FieldReader& r) { s.enabled = r.boolean("enabled"); });
         }},
        {"send.set_level",
         [](const Document& d, const Command& c) {
             return editSend(d, c, [](model::Send& s, FieldReader& r) { s.level = gainParam(r, "levelMilliDb"); });
         }},
        {"send.set_pre",
         [](const Document& d, const Command& c) {
             return editSend(d, c, [](model::Send& s, FieldReader& r) { s.pre = r.boolean("pre"); });
         }},
        {"session.rename", &sessionRename},
        {"session.set_locators", &sessionSetLocators},
        {"session.set_tempo", &sessionSetTempo},
        {"track.add", &trackAdd},
        {"track.remove", &trackRemove},
        {"track.rename",
         [](const Document& d, const Command& c) {
             return editTrack(d, c, [](Track& t, FieldReader& r) { t.name = nameParam(r); });
         }},
        {"track.set_gain",
         [](const Document& d, const Command& c) {
             return editTrack(d, c, [](Track& t, FieldReader& r) { t.gain = gainParam(r, "gainMilliDb"); });
         }},
        {"track.set_input", &trackSetInput},
        {"track.set_midi_input", &trackSetMidiInput},
        {"track.set_monitor", &trackSetMonitor},
        {"track.set_output", &trackSetOutput},
        {"track.set_mute",
         [](const Document& d, const Command& c) {
             return editTrack(d, c, [](Track& t, FieldReader& r) { t.mute = r.boolean("mute"); });
         }},
        {"track.set_notes", &trackSetNotes},
        {"track.set_pan",
         [](const Document& d, const Command& c) {
             return editTrack(d, c, [](Track& t, FieldReader& r) {
                 t.pan = static_cast<std::int32_t>(r.integer("pan", INT32_MIN, INT32_MAX));
             });
         }},
        {"track.set_solo",
         [](const Document& d, const Command& c) {
             return editTrack(d, c, [](Track& t, FieldReader& r) { t.solo = r.boolean("solo"); });
         }},
        {"vca.add", &vcaAdd},
        {"vca.remove", &vcaRemove},
        {"vca.rename",
         [](const Document& d, const Command& c) {
             return editVca(d, c, [](model::Vca& v, FieldReader& r) { v.name = nameParam(r); });
         }},
        {"vca.set_gain",
         [](const Document& d, const Command& c) {
             return editVca(d, c, [](model::Vca& v, FieldReader& r) { v.gain = gainParam(r, "gainMilliDb"); });
         }},
        {"vca.set_mute",
         [](const Document& d, const Command& c) {
             return editVca(d, c, [](model::Vca& v, FieldReader& r) { v.mute = r.boolean("mute"); });
         }},
    };
    return handlers;
}

void requireValid(const Document& doc) {
    const auto issues = doc.validate();
    if (!issues.empty()) {
        throw CommandError(issues.front().code, issues.front().message);
    }
}

}  // namespace

void checkDeclaredEffects(const Document& before, const Document& after, const DeclaredEffects& declared) {
    for (const auto& change : diff(before, after)) {
        if (declared.count(change.entity) == 0) {
            throw CommandError("undeclared_effect", "command changed " +
                                                        std::string(model::entityTypeName(change.entity.type)) + ":" +
                                                        change.entity.id + " without declaring it");
        }
    }
}

Prepared prepare(const Document& document, const Command& command) {
    const auto& handlers = registry();
    const auto it = handlers.find(command.op());
    if (it == handlers.end()) {
        throw CommandError("unknown_command", "unknown command " + std::string(command.op()));
    }
    Prepared prepared = [&] {
        try {
            return it->second(document, command);
        } catch (const model::ModelError& error) {
            throw CommandError("invalid_params", error.what());
        }
    }();
    requireValid(prepared.result);
    checkDeclaredEffects(document, prepared.result, prepared.effects);
    return prepared;
}

Prepared prepareTransaction(const Document& document, const std::vector<Command>& commands) {
    if (commands.empty()) {
        throw CommandError("empty_transaction", "a transaction needs at least one command");
    }
    DeclaredEffects effects;
    Document current = document;
    for (std::size_t i = 0; i < commands.size(); ++i) {
        try {
            Prepared step = prepare(current, commands[i]);
            effects.insert(step.effects.begin(), step.effects.end());
            current = std::move(step.result);
        } catch (const CommandError& error) {
            throw CommandError(error.code(), error.what(), i);
        }
    }
    checkDeclaredEffects(document, current, effects);
    return {std::move(effects), std::move(current)};
}

std::map<std::string, std::vector<std::string>> commandCascades() {
    // Sorted entity type names a command may remove or change besides its
    // target (spec, Protocol v0 item 14): a bus that output to the removed bus
    // is changed; a track losing a send to it is changed; the lanes on what is
    // removed go with it (m6a-lanes), the lanes on a removed slot too (m6a-precision);
    // the group a removed channel leaves, and the groups whose vcaId a removed VCA
    // clears (m6c-groups-vca).
    return {
        {"bus.remove", {"automation_lane", "bus", "group", "plugin_slot", "root", "send", "track"}},
        {"plugin.remove", {"automation_lane"}},
        {"send.remove", {"automation_lane"}},
        {"track.remove", {"automation_lane", "clip", "group", "midi_clip", "plugin_slot", "root", "send"}},
        {"vca.remove", {"group"}},
    };
}

std::vector<std::string> commandNames() {
    std::vector<std::string> names;
    for (const auto& entry : registry()) {
        names.push_back(entry.first);
    }
    return names;
}

}  // namespace siann::command
