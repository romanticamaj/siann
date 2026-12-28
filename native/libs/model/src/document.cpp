#include "siann/model/document.hpp"

#include <algorithm>
#include <initializer_list>
#include <set>
#include <utility>

#include "siann/model/display_text.hpp"
#include "siann/model/field_reader.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/merkle.hpp"
#include "siann/time/tempo_map.hpp"

namespace siann::model {

using json::Array;
using json::Object;
using json::Value;

ModelError::ModelError(std::string code, const std::string& message)
    : std::runtime_error(message), code_(std::move(code)) {}

std::string_view monitorModeName(MonitorMode mode) noexcept {
    switch (mode) {
        case MonitorMode::automatic:
            return "auto";
        case MonitorMode::input:
            return "input";
        case MonitorMode::off:
            break;
    }
    return "off";
}

std::optional<MonitorMode> monitorModeFromName(std::string_view name) noexcept {
    for (const MonitorMode mode : {MonitorMode::off, MonitorMode::automatic, MonitorMode::input}) {
        if (monitorModeName(mode) == name) {
            return mode;
        }
    }
    return std::nullopt;
}

std::string_view trackKindName(TrackKind kind) noexcept {
    return kind == TrackKind::instrument ? "instrument" : "audio";
}

std::optional<TrackKind> trackKindFromName(std::string_view name) noexcept {
    for (const TrackKind kind : {TrackKind::audio, TrackKind::instrument}) {
        if (trackKindName(kind) == name) {
            return kind;
        }
    }
    return std::nullopt;
}

std::string_view midiClipFault(const MidiClip& clip) noexcept {
    if (clip.length < 1) {
        return "invalid_clip_length";
    }
    if (clip.position.ticks < 0 || clip.position.ticks > time::kMaxPositionMagnitude - clip.length) {
        return "position_out_of_range";
    }
    if (clip.events.size() > kMaxMidiClipEvents) {
        return "too_many_events";
    }
    std::int64_t last = 0;
    for (const MidiEvent& event : clip.events) {
        const int message = event.status & 0xF0;
        const bool oneDataByte = message == 0xC0 || message == 0xD0;
        if (event.tick < last || event.tick > clip.length || message < 0x80 || message > 0xE0 || event.data1 > 127 ||
            event.data2 > (oneDataByte ? 0 : 127)) {
            return "invalid_midi_events";
        }
        last = event.tick;
    }
    return {};
}

std::string_view fadeCurveName(FadeCurve curve) noexcept {
    return curve == FadeCurve::equal_power ? "equal_power" : "linear";
}

std::optional<FadeCurve> fadeCurveFromName(std::string_view name) noexcept {
    if (name == "linear") {
        return FadeCurve::linear;
    }
    if (name == "equal_power") {
        return FadeCurve::equal_power;
    }
    return std::nullopt;
}

bool isValidMediaName(std::string_view name) noexcept {
    return !name.empty() && name.size() <= kMaxMediaNameBytes && isWellFormedUtf8(name);
}

// Notes are shown as text: tab, LF and CR are allowed, as in a plan's intent.
constexpr std::string_view kNotesControls = "\t\n\r";

bool isValidTrackNotes(std::string_view notes) noexcept {
    return !notes.empty() && notes.size() <= kMaxTrackNotesBytes && textFault(notes, kNotesControls) == TextFault::none;
}

bool isValidMarkerName(std::string_view name) noexcept {
    return name.size() <= kMaxMarkerNameBytes && isWellFormedUtf8(name);
}

std::string_view entityTypeName(EntityType type) noexcept {
    switch (type) {
        case EntityType::root: return "root";
        case EntityType::media: return "media";
        case EntityType::track: return "track";
        case EntityType::clip: return "clip";
        case EntityType::plugin_slot: return "plugin_slot";
        case EntityType::locators: return "locators";
        case EntityType::master: return "master";
        case EntityType::bus: return "bus";
        case EntityType::send: return "send";
        case EntityType::marker: return "marker";
        case EntityType::automation_lane: return "automation_lane";
        case EntityType::midi_clip: return "midi_clip";
        case EntityType::vca: return "vca";
        case EntityType::group: return "group";
    }
    return "unknown";
}

namespace {

constexpr std::string_view kDocumentSchema = "siann.session_document.v7";
constexpr std::string_view kDocumentSchemaV6 = "siann.session_document.v6";
constexpr std::string_view kDocumentSchemaV5 = "siann.session_document.v5";
constexpr std::string_view kDocumentSchemaV4 = "siann.session_document.v4";
constexpr std::string_view kDocumentSchemaV3 = "siann.session_document.v3";
constexpr std::string_view kDocumentSchemaV2 = "siann.session_document.v2";
constexpr std::string_view kDocumentSchemaV1 = "siann.session_document.v1";
constexpr std::string_view kBusSchema = "siann.entity.bus.v1";
constexpr std::string_view kSendSchema = "siann.entity.send.v1";
constexpr std::string_view kMarkerSchema = "siann.entity.marker.v1";
constexpr std::string_view kAutomationLaneSchema = "siann.entity.automation_lane.v1";
constexpr std::string_view kMidiClipSchema = "siann.entity.midi_clip.v1";
constexpr std::string_view kVcaSchema = "siann.entity.vca.v1";
constexpr std::string_view kGroupSchema = "siann.entity.group.v1";
constexpr std::string_view kLocatorsSchema = "siann.entity.locators.v1";
constexpr std::string_view kMasterSchema = "siann.entity.master.v1";
constexpr std::string_view kRootSchema = "siann.entity.root.v1";
constexpr std::string_view kMediaSchema = "siann.entity.media.v1";
constexpr std::string_view kTrackSchema = "siann.entity.track.v1";
constexpr std::string_view kClipSchema = "siann.entity.clip.v1";
constexpr std::string_view kPluginSlotSchema = "siann.entity.plugin_slot.v1";
constexpr std::string_view kRootId = "root";

Value str(std::string_view s) {
    return Value(std::string(s));
}

Value int64String(std::int64_t v) {
    return Value(std::to_string(v));
}

Value number(std::int64_t v) {
    return Value(static_cast<double>(v));
}

// The format version a document was read in; later fields are unknown in earlier ones.
enum class Format { v1 = 1, v2 = 2, v3 = 3, v4 = 4, v5 = 5, v6 = 6, v7 = 7 };

std::vector<std::string> idList(detail::FieldReader& r, const Value& list, std::string_view key) {
    if (list.kind() != Value::Kind::array) {
        r.fail(key, "must be an array");
    }
    std::vector<std::string> out;
    for (const Value& id : list.asArray()) {
        if (id.kind() != Value::Kind::string) {
            r.fail(key, "must contain strings");
        }
        out.push_back(id.asString());
    }
    return out;
}

Value idArray(const std::vector<std::string>& ids) {
    Array out;
    for (const auto& id : ids) {
        out.push_back(Value(id));
    }
    return Value(std::move(out));
}

// An output route {busId} (m5b-engine-buses-sends); null or another field is invalid.
std::string outputFromJson(const Value& value, std::string context) {
    detail::FieldReader r(value, std::move(context));
    std::string busId = r.string("busId");
    r.finish();
    return busId;
}

// ---- entity JSON ----------------------------------------------------------

Root rootFromJson(const Value& value, Format format) {
    detail::FieldReader r(value, "root");
    r.expectSchema(kRootSchema);
    if (r.string("id") != kRootId) {
        r.fail("id", "must be \"root\"");
    }
    Root root;
    root.name = r.string("name");
    root.sampleRate = r.integer("sampleRate", 0, INT32_MAX);
    const Value& tempo = r.require("tempo");
    if (tempo.kind() != Value::Kind::array) {
        r.fail("tempo", "must be an array");
    }
    root.tempo.clear();
    for (const Value& point : tempo.asArray()) {
        detail::FieldReader p(point, "root.tempo[]");
        time::TempoPoint tp;
        tp.position = time::MusicTime{p.int64String("ticks")};
        tp.milliBpm = static_cast<std::int32_t>(p.integer("milliBpm", INT32_MIN, INT32_MAX));
        p.finish();
        root.tempo.push_back(tp);
    }
    const Value& order = r.require("trackOrder");
    if (order.kind() != Value::Kind::array) {
        r.fail("trackOrder", "must be an array");
    }
    for (const Value& id : order.asArray()) {
        if (id.kind() != Value::Kind::string) {
            r.fail("trackOrder", "must contain strings");
        }
        root.trackOrder.push_back(id.asString());
    }
    if (format >= Format::v3) {
        if (const Value* buses = r.optional("busOrder")) {
            root.busOrder = idList(r, *buses, "busOrder");
        }
    }
    r.finish();
    return root;
}

Media mediaFromJson(const Value& value) {
    detail::FieldReader r(value, "media");
    r.expectSchema(kMediaSchema);
    Media m;
    m.id = r.string("id");
    m.contentHash = r.digest("contentHash");
    if (r.optional("originalHash") != nullptr) {
        m.originalHash = r.digest("originalHash");
    }
    const std::string format = r.string("format");
    if (format == "wav") {
        m.format = MediaFormat::wav;
    } else if (format == "flac") {
        m.format = MediaFormat::flac;
    } else {
        r.fail("format", "must be wav or flac");
    }
    m.channels = static_cast<std::int32_t>(r.integer("channels", INT32_MIN, INT32_MAX));
    m.sampleRate = r.integer("sampleRate", 0, INT32_MAX);
    m.frames = r.int64String("frames");
    if (const Value* name = r.optional("name")) {
        if (name->kind() != Value::Kind::string || !isValidMediaName(name->asString())) {
            r.fail("name", "must be a string of 1 to 255 UTF-8 bytes");
        }
        m.name = name->asString();
    }
    r.finish();
    return m;
}

Track trackFromJson(const Value& value, Format format) {
    detail::FieldReader r(value, "track");
    r.expectSchema(kTrackSchema);
    Track t;
    t.id = r.string("id");
    t.name = r.string("name");
    const std::optional<TrackKind> kind = trackKindFromName(r.string("kind"));
    // An instrument track is v6's (m6b-midi-model).
    if (!kind || (*kind != TrackKind::audio && format < Format::v6)) {
        r.fail("kind", format < Format::v6 ? "must be audio" : "must be audio or instrument");
    }
    t.kind = *kind;
    t.channels = static_cast<std::int32_t>(r.integer("channels", INT32_MIN, INT32_MAX));
    t.gain = Gain{static_cast<std::int32_t>(r.integer("gainMilliDb", INT32_MIN, INT32_MAX))};
    t.pan = static_cast<std::int32_t>(r.integer("pan", INT32_MIN, INT32_MAX));
    t.mute = r.boolean("mute");
    t.solo = r.boolean("solo");
    if (const Value* inserts = r.optional("inserts")) {
        if (inserts->kind() != Value::Kind::array) {
            r.fail("inserts", "must be an array");
        }
        for (const Value& id : inserts->asArray()) {
            if (id.kind() != Value::Kind::string) {
                r.fail("inserts", "must contain strings");
            }
            t.inserts.push_back(id.asString());
        }
    }
    if (const Value* input = r.optional("input")) {
        detail::FieldReader in(*input, "track.input");
        TrackInput port;
        port.port = static_cast<std::int32_t>(in.integer("port", 0, INT32_MAX));
        port.channels = static_cast<std::int32_t>(in.integer("channels", 1, 2));
        in.finish();
        t.input = port;
    }
    // m5b-engine-monitoring: absent is off; a stored "off" reads as off.
    if (const Value* monitor = r.optional("monitor")) {
        const std::optional<MonitorMode> mode =
            monitor->kind() == Value::Kind::string ? monitorModeFromName(monitor->asString()) : std::nullopt;
        if (!mode) {
            r.fail("monitor", "must be off, auto or input");
        }
        t.monitor = *mode;
    }
    if (const Value* notes = r.optional("notes")) {
        // The shape here; a refused character is validate()'s invalid_notes.
        if (notes->kind() != Value::Kind::string || notes->asString().empty() ||
            notes->asString().size() > kMaxTrackNotesBytes || !isWellFormedUtf8(notes->asString())) {
            r.fail("notes", "must be a string of 1 to 16384 UTF-8 bytes");
        }
        t.notes = notes->asString();
    }
    if (format >= Format::v3) {
        if (const Value* sends = r.optional("sends")) {
            t.sends = idList(r, *sends, "sends");
        }
        if (const Value* output = r.optional("output")) {
            t.output = outputFromJson(*output, "track.output");
        }
    }
    if (format >= Format::v6) {
        if (const Value* midiInput = r.optional("midiInput")) {
            // The shape here; the ranges are validate()'s invalid_midi_input.
            detail::FieldReader in(*midiInput, "track.midiInput");
            TrackMidiInput port;
            port.port = static_cast<std::int32_t>(in.integer("port", INT32_MIN, INT32_MAX));
            port.channel = static_cast<std::int32_t>(in.integer("channel", INT32_MIN, INT32_MAX));
            in.finish();
            t.midiInput = port;
        }
    }
    r.finish();
    return t;
}

PluginSlot pluginSlotFromJson(const Value& value, Format format) {
    detail::FieldReader r(value, "plugin_slot");
    r.expectSchema(kPluginSlotSchema);
    PluginSlot p;
    p.id = r.string("id");
    if (format >= Format::v3) {
        // Exactly one owner (m5b-engine-buses-sends), the master a third one
        // (m6c-engine-master-channel), written only as "master": true.
        const bool onTrack = r.optional("trackId") != nullptr;
        const bool onBus = r.optional("busId") != nullptr;
        const bool onMaster = r.optional("master") != nullptr;
        if (onMaster) {
            p.master = r.boolean("master");
            if (!p.master) {
                r.fail("master", "must be true when present (a track's or a bus's slot omits it)");
            }
        }
        if (static_cast<int>(onTrack) + static_cast<int>(onBus) + static_cast<int>(onMaster) != 1) {
            r.fail(onTrack ? (onBus ? "busId" : "master") : "trackId",
                   "a slot carries exactly one of trackId, busId or master");
        }
        if (onTrack) {
            p.trackId = r.string("trackId");
        } else if (onBus) {
            p.busId = r.string("busId");
        }
    } else {
        p.trackId = r.string("trackId");
    }
    p.format = r.string("format");
    p.uid = r.string("uid");
    p.name = r.string("name");
    p.path = r.string("path");
    const Value& blob = r.require("stateBlob");
    if (blob.kind() == Value::Kind::string) {
        p.stateBlob = blob.asString();
    } else if (blob.kind() != Value::Kind::null) {
        r.fail("stateBlob", "must be a string or null");
    }
    p.bypass = r.boolean("bypass");
    if (const Value* source = r.optional("sidechain")) {
        // m6c-sidechain: {trackId} or {busId}, a string id that is not empty,
        // nothing else; any version may carry it (the version rule: an optional
        // field).
        const Value* trackId = source->kind() == Value::Kind::object ? source->find("trackId") : nullptr;
        const Value* busId = source->kind() == Value::Kind::object ? source->find("busId") : nullptr;
        const Value* id = trackId != nullptr ? trackId : busId;
        if (source->kind() != Value::Kind::object || source->asObject().size() != 1 || id == nullptr ||
            id->kind() != Value::Kind::string || id->asString().empty()) {
            r.fail("sidechain", "must be {trackId} or {busId} with a string id");
        }
        SidechainSource key;
        (trackId != nullptr ? key.trackId : key.busId) = id->asString();
        p.sidechain = std::move(key);
    }
    r.finish();
    return p;
}

Bus busFromJson(const Value& value) {
    detail::FieldReader r(value, "bus");
    r.expectSchema(kBusSchema);
    Bus b;
    b.id = r.string("id");
    b.name = r.string("name");
    b.channels = static_cast<std::int32_t>(r.integer("channels", INT32_MIN, INT32_MAX));
    b.gain = Gain{static_cast<std::int32_t>(r.integer("gainMilliDb", INT32_MIN, INT32_MAX))};
    b.pan = static_cast<std::int32_t>(r.integer("pan", INT32_MIN, INT32_MAX));
    b.mute = r.boolean("mute");
    b.solo = r.boolean("solo");
    if (const Value* inserts = r.optional("inserts")) {
        b.inserts = idList(r, *inserts, "inserts");
    }
    if (const Value* output = r.optional("output")) {
        b.output = outputFromJson(*output, "bus.output");
    }
    r.finish();
    return b;
}

Send sendFromJson(const Value& value) {
    detail::FieldReader r(value, "send");
    r.expectSchema(kSendSchema);
    Send s;
    s.id = r.string("id");
    s.trackId = r.string("trackId");
    s.busId = r.string("busId");
    s.level = Gain{static_cast<std::int32_t>(r.integer("levelMilliDb", INT32_MIN, INT32_MAX))};
    s.pre = r.boolean("pre");
    s.enabled = r.boolean("enabled");
    r.finish();
    return s;
}

Clip clipFromJson(const Value& value) {
    detail::FieldReader r(value, "clip");
    r.expectSchema(kClipSchema);
    Clip c;
    c.id = r.string("id");
    c.trackId = r.string("trackId");
    c.mediaId = r.string("mediaId");
    {
        detail::FieldReader p(r.require("position"), "clip.position");
        const std::string domain = p.string("domain");
        const std::int64_t at = p.int64String("value");
        if (domain == "audio") {
            c.position = time::Position::audio(at);
        } else if (domain == "music") {
            c.position = time::Position::music(at);
        } else {
            p.fail("domain", "must be audio or music");
        }
        p.finish();
    }
    c.sourceStart = r.int64String("sourceStart");
    c.length = r.int64String("length");
    c.gain = Gain{static_cast<std::int32_t>(r.integer("gainMilliDb", INT32_MIN, INT32_MAX))};
    // m5b-engine-clip-fades: present only with a length of at least 1.
    const auto fadeFrom = [&r](std::string_view key, Fade& out) {
        const Value* found = r.optional(key);
        if (found == nullptr) {
            return;
        }
        detail::FieldReader f(*found, "clip." + std::string(key));
        out.length = f.int64String("length");
        if (out.length <= 0) {
            f.fail("length", "must be at least 1 (a fade of length 0 is omitted)");
        }
        const auto curve = fadeCurveFromName(f.string("curve"));
        if (!curve) {
            f.fail("curve", "must be linear or equal_power");
        }
        out.curve = *curve;
        f.finish();
    };
    fadeFrom("fadeIn", c.fadeIn);
    fadeFrom("fadeOut", c.fadeOut);
    // m6a-engine-clip-mute: present only as true (false is written as no field).
    if (r.optional("muted") != nullptr) {
        c.muted = r.boolean("muted");
        if (!c.muted) {
            r.fail("muted", "must be true when present (a clip that is not muted omits it)");
        }
    }
    // m6b-clip-lane: present only while not 0.
    if (r.optional("lane") != nullptr) {
        c.lane = static_cast<std::uint8_t>(r.integer("lane", 0, kMaxClipLane));
        if (c.lane == 0) {
            r.fail("lane", "must be at least 1 when present (a clip on lane 0 omits it)");
        }
    }
    r.finish();
    return c;
}

// A VCA (m6c-groups-vca). The gain range, the name and the id are validate()'s.
Vca vcaFromJson(const Value& value) {
    detail::FieldReader r(value, "vca");
    r.expectSchema(kVcaSchema);
    Vca v;
    v.id = r.string("id");
    v.name = r.string("name");
    v.gain = Gain{static_cast<std::int32_t>(r.integer("gainMilliDb", INT32_MIN, INT32_MAX))};
    v.mute = r.boolean("mute");
    r.finish();
    return v;
}

// A group (m6c-groups-vca). Only the shape is checked here: the members' refs,
// their order and the entities they and vcaId name are validate()'s. vcaId is
// present only while set.
Group groupFromJson(const Value& value) {
    detail::FieldReader r(value, "group");
    r.expectSchema(kGroupSchema);
    Group g;
    g.id = r.string("id");
    g.name = r.string("name");
    g.members = idList(r, r.require("members"), "members");
    if (r.optional("vcaId") != nullptr) {
        g.vcaId = r.string("vcaId");
    }
    r.finish();
    return g;
}

// A marker (m5b-engine-markers). Only the shape is checked here; the ranges
// and the per-kind numbering are validate()'s (invalid_marker,
// marker_number_taken).
Marker markerFromJson(const Value& value) {
    detail::FieldReader r(value, "marker");
    r.expectSchema(kMarkerSchema);
    Marker m;
    m.id = r.string("id");
    m.number = static_cast<std::int32_t>(r.integer("number", INT32_MIN, INT32_MAX));
    m.name = r.string("name");
    m.position = r.int64String("position");
    if (r.optional("length") != nullptr) {
        m.length = r.int64String("length");
    }
    r.finish();
    return m;
}

// An automation lane (m6a-lanes). Only the shape is checked here: the target,
// the point order and ranges, the point count and one lane per target are
// validate()'s (invalid_lane_target, unknown_target, invalid_lane_points,
// too_many_points, lane_target_taken). `read` is written only while false, so
// a stored true is not the canonical form and is refused.
AutomationLane automationLaneFromJson(const Value& value) {
    detail::FieldReader r(value, "automation_lane");
    r.expectSchema(kAutomationLaneSchema);
    AutomationLane lane;
    lane.id = r.string("id");
    {
        detail::FieldReader t(r.require("target"), "automation_lane.target");
        lane.target.ref = t.string("ref");
        lane.target.param = t.string("param");
        t.finish();
    }
    if (r.optional("read") != nullptr) {
        if (r.boolean("read")) {
            r.fail("read", "is omitted while true");
        }
        lane.read = false;
    }
    const Value& points = r.require("points");
    if (points.kind() != Value::Kind::array) {
        r.fail("points", "must be an array");
    }
    lane.points.reserve(points.asArray().size());
    for (const Value& point : points.asArray()) {
        detail::FieldReader p(point, "automation_lane.points[]");
        AutomationPoint parsed;
        parsed.position = p.int64String("position");
        parsed.value = static_cast<std::int32_t>(p.integer("value", INT32_MIN, INT32_MAX));
        p.finish();
        lane.points.push_back(parsed);
    }
    r.finish();
    return lane;
}

// A MIDI clip (m6b-midi-model). Only the shape is checked here, the canonical one
// (no lane of 0, no muted false); the ranges and the messages are validate()'s.
MidiClip midiClipFromJson(const Value& value) {
    detail::FieldReader r(value, "midi_clip");
    r.expectSchema(kMidiClipSchema);
    MidiClip c;
    c.id = r.string("id");
    c.trackId = r.string("trackId");
    {
        detail::FieldReader p(r.require("position"), "midi_clip.position");
        if (p.string("domain") != "music") {
            p.fail("domain", "must be music");
        }
        c.position = time::MusicTime{p.int64String("value")};
        p.finish();
    }
    c.length = r.int64String("length");
    c.events = detail::midiEvents(r, "events");
    if (r.optional("lane") != nullptr) {
        c.lane = static_cast<std::uint8_t>(r.integer("lane", 1, kMaxClipLane));
    }
    if (r.optional("muted") != nullptr) {
        c.muted = r.boolean("muted");
        if (!c.muted) {
            r.fail("muted", "must be true when present (a clip that is not muted omits it)");
        }
    }
    r.finish();
    return c;
}

Locators locatorsFromJson(const Value& value) {
    detail::FieldReader r(value, "locators");
    r.expectSchema(kLocatorsSchema);
    if (r.string("id") != kLocatorsId) {
        r.fail("id", "must be \"locators\"");
    }
    Locators l;
    l.left = r.int64String("left");
    l.right = r.int64String("right");
    r.finish();
    return l;
}

Master masterFromJson(const Value& value) {
    detail::FieldReader r(value, "master");
    r.expectSchema(kMasterSchema);
    if (r.string("id") != kMasterId) {
        r.fail("id", "must be \"master\"");
    }
    Master m;
    m.gain = Gain{static_cast<std::int32_t>(r.integer("gainMilliDb", INT32_MIN, INT32_MAX))};
    // m6c-engine-master-channel: mute present only as true, inserts only while
    // not empty (one encoding per state).
    if (r.optional("mute") != nullptr) {
        m.mute = r.boolean("mute");
        if (!m.mute) {
            r.fail("mute", "must be true when present (a master that is not muted omits it)");
        }
    }
    if (const Value* inserts = r.optional("inserts")) {
        m.inserts = idList(r, *inserts, "inserts");
        if (m.inserts.empty()) {
            r.fail("inserts", "must not be empty when present (a master without inserts omits it)");
        }
    }
    r.finish();
    return m;
}

// ---- tables ---------------------------------------------------------------

template <typename T>
StoredPtr<T> makeStored(T value) {
    const hash::Digest digest = hash::sha256(jcs::canonicalize(toJson(value)));
    return std::make_shared<const Stored<T>>(Stored<T>{std::move(value), digest});
}

template <typename T>
using TableVec = std::vector<StoredPtr<T>>;

template <typename T>
auto lowerBound(const TableVec<T>& table, std::string_view id) {
    return std::lower_bound(table.begin(), table.end(), id,
                            [](const StoredPtr<T>& item, std::string_view key) { return item->value.id < key; });
}

template <typename T>
const Stored<T>* findStored(const TableVec<T>& table, std::string_view id) noexcept {
    const auto it = lowerBound<T>(table, id);
    return it != table.end() && (*it)->value.id == id ? it->get() : nullptr;
}

template <typename T>
std::shared_ptr<const TableVec<T>> upsert(const TableVec<T>& table, T value) {
    auto copy = std::make_shared<TableVec<T>>(table);
    const std::string id = value.id;
    auto it = std::lower_bound(copy->begin(), copy->end(), id,
                               [](const StoredPtr<T>& item, const std::string& key) { return item->value.id < key; });
    StoredPtr<T> stored = makeStored(std::move(value));
    if (it != copy->end() && (*it)->value.id == id) {
        *it = std::move(stored);
    } else {
        copy->insert(it, std::move(stored));
    }
    return copy;
}

template <typename T>
std::shared_ptr<const TableVec<T>> remove(const TableVec<T>& table, std::string_view id) {
    auto copy = std::make_shared<TableVec<T>>(table);
    const auto it = lowerBound<T>(*copy, id);
    if (it == copy->end() || (*it)->value.id != id) {
        throw ModelError("unknown_entity", "no entity with id " + std::string(id));
    }
    copy->erase(it);
    return copy;
}

template <typename T>
void diffTables(EntityType type, const TableVec<T>& before, const TableVec<T>& after, std::vector<DiffEntry>& out) {
    std::size_t i = 0;
    std::size_t j = 0;
    while (i < before.size() || j < after.size()) {
        if (j == after.size() || (i < before.size() && before[i]->value.id < after[j]->value.id)) {
            out.push_back({DiffEntry::Change::removed, {type, before[i]->value.id}});
            ++i;
        } else if (i == before.size() || after[j]->value.id < before[i]->value.id) {
            out.push_back({DiffEntry::Change::added, {type, after[j]->value.id}});
            ++j;
        } else {
            if (before[i] != after[j] && before[i]->hash != after[j]->hash) {
                out.push_back({DiffEntry::Change::modified, {type, after[j]->value.id}});
            }
            ++i;
            ++j;
        }
    }
}

template <typename T>
void collectLeaves(EntityType type, const TableVec<T>& table, std::vector<hash::EntityLeaf>& leaves) {
    for (const auto& item : table) {
        leaves.push_back({std::string(entityTypeName(type)), item->value.id, item->hash});
    }
}

template <typename T, typename Parse>
std::shared_ptr<const TableVec<T>> tableFromJson(const Value& doc, std::string_view key, Parse parse,
                                                 bool optional = false) {
    const Value* array = doc.find(key);
    if (array == nullptr && optional) {
        return std::make_shared<const TableVec<T>>();
    }
    if (array == nullptr || array->kind() != Value::Kind::array) {
        throw ModelError("missing_field", "document." + std::string(key) + " must be an array");
    }
    auto table = std::make_shared<TableVec<T>>();
    for (const Value& item : array->asArray()) {
        table->push_back(makeStored(parse(item)));
    }
    std::sort(table->begin(), table->end(),
              [](const StoredPtr<T>& a, const StoredPtr<T>& b) { return a->value.id < b->value.id; });
    for (std::size_t i = 1; i < table->size(); ++i) {
        if ((*table)[i - 1]->value.id == (*table)[i]->value.id) {
            throw ModelError("duplicate_entity", "duplicate " + std::string(key) + " id " + (*table)[i]->value.id);
        }
    }
    return table;
}

template <typename T>
Value tableToJson(const TableVec<T>& table) {
    Array items;
    items.reserve(table.size());
    for (const auto& item : table) {
        items.push_back(toJson(item->value));
    }
    return Value(std::move(items));
}

void issue(std::vector<ValidationIssue>& out, std::string code, EntityType type, std::string id, std::string message) {
    out.push_back({std::move(code), {type, std::move(id)}, std::move(message)});
}

bool validRate(std::int64_t rate) {
    return rate >= time::kMinSampleRate && rate <= time::kMaxSampleRate;
}

bool validPosition(std::int64_t value) {
    return value >= -time::kMaxPositionMagnitude && value <= time::kMaxPositionMagnitude;
}

}  // namespace

std::vector<MidiEvent> detail::midiEvents(FieldReader& reader, std::string_view key) {
    const Value& list = reader.require(key);
    if (list.kind() != Value::Kind::array) {
        reader.fail(key, "must be an array");
    }
    std::vector<MidiEvent> out;
    out.reserve(list.asArray().size());
    for (const Value& item : list.asArray()) {
        if (item.kind() != Value::Kind::array || item.asArray().size() != 4) {
            reader.fail(key, "must contain [\"<tick>\", status, data1, data2]");
        }
        const Array& parts = item.asArray();
        const auto byte = [&reader, key](const Value& part) {
            return static_cast<std::uint8_t>(reader.integerValue(part, key, 0, UINT8_MAX));
        };
        out.push_back(MidiEvent{reader.int64StringValue(parts[0], key), byte(parts[1]), byte(parts[2]), byte(parts[3])});
    }
    return out;
}

// ---- entity JSON (public) -------------------------------------------------

Value toJson(const Root& root) {
    Array tempo;
    for (const auto& point : root.tempo) {
        tempo.push_back(Value(Object{{"ticks", int64String(point.position.ticks)}, {"milliBpm", number(point.milliBpm)}}));
    }
    Array order;
    for (const auto& id : root.trackOrder) {
        order.push_back(Value(id));
    }
    Object out{
        {"schema", str(kRootSchema)},
        {"id", str(kRootId)},
        {"name", Value(root.name)},
        {"sampleRate", number(root.sampleRate)},
        {"tempo", Value(std::move(tempo))},
        {"trackOrder", Value(std::move(order))},
    };
    // Omitted when empty: a root without buses keeps its earlier hash.
    if (!root.busOrder.empty()) {
        out.emplace_back("busOrder", idArray(root.busOrder));
    }
    return Value(std::move(out));
}

Value toJson(const Media& media) {
    Object out{
        {"schema", str(kMediaSchema)},
        {"id", Value(media.id)},
        {"contentHash", Value(hash::formatHash(media.contentHash))},
        {"format", str(media.format == MediaFormat::wav ? "wav" : "flac")},
        {"channels", number(media.channels)},
        {"sampleRate", number(media.sampleRate)},
        {"frames", int64String(media.frames)},
    };
    if (media.originalHash) {
        out.emplace_back("originalHash", Value(hash::formatHash(*media.originalHash)));
    }
    // Omitted when absent: a media entity without a name keeps its M1 hash.
    if (media.name) {
        out.emplace_back("name", Value(*media.name));
    }
    return Value(std::move(out));
}

Value toJson(const Track& track) {
    Object out{
        {"schema", str(kTrackSchema)},
        {"id", Value(track.id)},
        {"name", Value(track.name)},
        {"kind", str(trackKindName(track.kind))},
        {"channels", number(track.channels)},
        {"gainMilliDb", number(track.gain.milliDb)},
        {"pan", number(track.pan)},
        {"mute", Value(track.mute)},
        {"solo", Value(track.solo)},
    };
    // Omitted when empty: a track without inserts keeps its M1 hash.
    if (!track.inserts.empty()) {
        Array inserts;
        for (const auto& id : track.inserts) {
            inserts.push_back(Value(id));
        }
        out.emplace_back("inserts", Value(std::move(inserts)));
    }
    // Omitted while absent: a track without an input keeps its earlier hash.
    if (track.input) {
        out.emplace_back("input",
                         Value(Object{{"port", number(track.input->port)}, {"channels", number(track.input->channels)}}));
    }
    // Omitted while off: a track that never monitored keeps its earlier hash.
    if (track.monitor != MonitorMode::off) {
        out.emplace_back("monitor", str(monitorModeName(track.monitor)));
    }
    // Omitted while absent (m5b-engine-track-notes): a track without notes keeps
    // its earlier hash.
    if (track.notes) {
        out.emplace_back("notes", Value(*track.notes));
    }
    // Omitted when empty or absent (m5b-engine-buses-sends), so earlier hashes hold.
    if (!track.sends.empty()) {
        out.emplace_back("sends", idArray(track.sends));
    }
    if (track.output) {
        out.emplace_back("output", Value(Object{{"busId", Value(*track.output)}}));
    }
    // Only an instrument track has one; omitted while absent (m6b-midi-model).
    if (track.midiInput) {
        out.emplace_back("midiInput", Value(Object{{"port", number(track.midiInput->port)},
                                                   {"channel", number(track.midiInput->channel)}}));
    }
    return Value(std::move(out));
}

Value toJson(const Bus& bus) {
    Object out{
        {"schema", str(kBusSchema)},
        {"id", Value(bus.id)},
        {"name", Value(bus.name)},
        {"channels", number(bus.channels)},
        {"gainMilliDb", number(bus.gain.milliDb)},
        {"pan", number(bus.pan)},
        {"mute", Value(bus.mute)},
        {"solo", Value(bus.solo)},
    };
    if (!bus.inserts.empty()) {
        out.emplace_back("inserts", idArray(bus.inserts));
    }
    if (bus.output) {
        out.emplace_back("output", Value(Object{{"busId", Value(*bus.output)}}));
    }
    return Value(std::move(out));
}

Value toJson(const Send& send) {
    return Value(Object{
        {"schema", str(kSendSchema)},
        {"id", Value(send.id)},
        {"trackId", Value(send.trackId)},
        {"busId", Value(send.busId)},
        {"levelMilliDb", number(send.level.milliDb)},
        {"pre", Value(send.pre)},
        {"enabled", Value(send.enabled)},
    });
}

Value toJson(const PluginSlot& slot) {
    Object out{
        {"schema", str(kPluginSlotSchema)},
        {"id", Value(slot.id)},
        {"format", Value(slot.format)},
        {"uid", Value(slot.uid)},
        {"name", Value(slot.name)},
        {"path", Value(slot.path)},
        {"stateBlob", slot.stateBlob ? Value(*slot.stateBlob) : Value()},
        {"bypass", Value(slot.bypass)},
    };
    // The owner: trackId on a track's slot (its M4 hash), busId on a bus's,
    // "master": true on the master's (m6c-engine-master-channel).
    if (!slot.trackId.empty()) {
        out.emplace_back("trackId", Value(slot.trackId));
    }
    if (!slot.busId.empty()) {
        out.emplace_back("busId", Value(slot.busId));
    }
    if (slot.master) {
        out.emplace_back("master", Value(true));
    }
    // m6c-sidechain: omitted when none, so a slot without a key keeps its hash.
    if (slot.sidechain) {
        out.emplace_back("sidechain", slot.sidechain->trackId.empty()
                                          ? Value(Object{{"busId", Value(slot.sidechain->busId)}})
                                          : Value(Object{{"trackId", Value(slot.sidechain->trackId)}}));
    }
    return Value(std::move(out));
}

bool isStateBlobHash(std::string_view text) noexcept {
    constexpr std::string_view prefix = "sha256:";
    if (text.size() != prefix.size() + 64 || text.substr(0, prefix.size()) != prefix) {
        return false;
    }
    return std::all_of(text.begin() + static_cast<std::ptrdiff_t>(prefix.size()), text.end(),
                       [](char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

namespace {

bool isSeparator(char c) noexcept {
    return c == '/' || c == '\\';
}

std::filesystem::path pathFromUtf8(std::string_view text) {
    return std::filesystem::path(std::u8string(reinterpret_cast<const char8_t*>(text.data()), text.size()));
}

// The path's components, made absolute and weakly canonical, compared as Windows
// compares names (ASCII case-insensitively) there.
std::vector<std::filesystem::path::string_type> components(const std::filesystem::path& path) {
    std::error_code ignored;
    std::filesystem::path made = std::filesystem::weakly_canonical(path, ignored);
    if (made.empty()) {
        made = std::filesystem::absolute(path, ignored).lexically_normal();
    }
    std::vector<std::filesystem::path::string_type> out;
    for (const auto& part : made.lexically_normal()) {
        auto name = part.native();
        if (name.empty()) {
            continue;  // the trailing separator's empty name
        }
#if defined(_WIN32)
        for (auto& c : name) {
            if (c >= L'A' && c <= L'Z') {
                c = static_cast<wchar_t>(c - L'A' + L'a');
            }
            if (c == L'/') {
                c = L'\\';
            }
        }
#endif
        out.push_back(std::move(name));
    }
    return out;
}

// A share or a Windows device namespace, whichever separators it mixes: two
// leading separators (\\server\share, \\?\UNC\..., \\?\C:\..., \\.\pipe\...),
// the NT object namespace (\??\...), and on Windows any root name that is not
// a drive letter and a drive-relative device prefix (\.\..., \?\...).
bool isShareOrDevicePath(std::string_view path) {
    if (path.size() >= 2 && isSeparator(path[0]) && isSeparator(path[1])) {
        return true;
    }
    if (path.size() >= 4 && isSeparator(path[0]) && path[1] == '?' && path[2] == '?' && isSeparator(path[3])) {
        return true;
    }
#if defined(_WIN32)
    const std::wstring root = pathFromUtf8(path).root_name().native();
    const bool drive = root.size() == 2 && root[1] == L':' &&
                       ((root[0] >= L'A' && root[0] <= L'Z') || (root[0] >= L'a' && root[0] <= L'z'));
    if (!root.empty() && !drive) {
        return true;
    }
    // One leading separator, then a segment of dots or question marks (\.\pipe,
    // \?\C:, \..\x): a device prefix with a separator missing, which resolves on
    // the current drive. A rooted path of another platform (/Library/...) stays.
    if (!path.empty() && isSeparator(path[0])) {
        const std::size_t end = path.find_first_of("\\/", 1);
        const std::string_view first = path.substr(1, end == std::string_view::npos ? std::string_view::npos : end - 1);
        if (!first.empty() && first.find_first_not_of(".?") == std::string_view::npos) {
            return true;
        }
    }
#endif
    return false;
}

}  // namespace

std::optional<std::string> pluginPathRefusal(std::string_view path,
                                             const std::optional<std::filesystem::path>& bundle) {
    if (path.empty()) {
        return std::nullopt;
    }
    if (isShareOrDevicePath(path)) {
        return std::string("unc_path");
    }
    if (bundle && !bundle->empty()) {
        const auto inside = components(*bundle);
        const auto candidate = components(pathFromUtf8(path));
        if (!inside.empty() && candidate.size() >= inside.size() &&
            std::equal(inside.begin(), inside.end(), candidate.begin())) {
            return std::string("inside_bundle");
        }
    }
    return std::nullopt;
}

Value toJson(const Marker& value) {
    Object out{
        {"schema", str(kMarkerSchema)},
        {"id", Value(value.id)},
        {"number", number(value.number)},
        {"name", Value(value.name)},
        {"position", int64String(value.position)},
    };
    // Only a cycle marker has a length.
    if (value.length) {
        out.emplace_back("length", int64String(*value.length));
    }
    return Value(std::move(out));
}

Value toJson(const AutomationLane& value) {
    Array points;
    points.reserve(value.points.size());
    for (const AutomationPoint& point : value.points) {
        points.push_back(Value(Object{{"position", int64String(point.position)}, {"value", number(point.value)}}));
    }
    Object out{
        {"schema", str(kAutomationLaneSchema)},
        {"id", Value(value.id)},
        {"target", Value(Object{{"ref", Value(value.target.ref)}, {"param", Value(value.target.param)}})},
        {"points", Value(std::move(points))},
    };
    // Omitted while true, the default.
    if (!value.read) {
        out.emplace_back("read", Value(false));
    }
    return Value(std::move(out));
}

Value toJson(const MidiClip& value) {
    Array events;
    events.reserve(value.events.size());
    for (const MidiEvent& event : value.events) {
        events.push_back(
            Value(Array{int64String(event.tick), number(event.status), number(event.data1), number(event.data2)}));
    }
    Object out{
        {"schema", str(kMidiClipSchema)},
        {"id", Value(value.id)},
        {"trackId", Value(value.trackId)},
        {"position", Value(Object{{"domain", str("music")}, {"value", int64String(value.position.ticks)}})},
        {"length", int64String(value.length)},
        {"events", Value(std::move(events))},
    };
    // The defaults are omitted, as on Clip.
    if (value.lane != 0) {
        out.emplace_back("lane", number(value.lane));
    }
    if (value.muted) {
        out.emplace_back("muted", Value(true));
    }
    return Value(std::move(out));
}

Value toJson(const Vca& value) {
    return Value(Object{
        {"schema", str(kVcaSchema)},
        {"id", Value(value.id)},
        {"name", Value(value.name)},
        {"gainMilliDb", number(value.gain.milliDb)},
        {"mute", Value(value.mute)},
    });
}

Value toJson(const Group& value) {
    Object out{
        {"schema", str(kGroupSchema)},
        {"id", Value(value.id)},
        {"name", Value(value.name)},
        {"members", idArray(value.members)},
    };
    if (value.vcaId) {
        out.emplace_back("vcaId", Value(*value.vcaId));
    }
    return Value(std::move(out));
}

Value toJson(const Locators& value) {
    return Value(Object{
        {"schema", str(kLocatorsSchema)},
        {"id", str(kLocatorsId)},
        {"left", int64String(value.left)},
        {"right", int64String(value.right)},
    });
}

Value toJson(const Master& value) {
    Object out{
        {"schema", str(kMasterSchema)},
        {"id", str(kMasterId)},
        {"gainMilliDb", number(value.gain.milliDb)},
    };
    // Omitted at their defaults (m6c-engine-master-channel), so a gain-only
    // master keeps its M5b hash.
    if (value.mute) {
        out.emplace_back("mute", Value(true));
    }
    if (!value.inserts.empty()) {
        out.emplace_back("inserts", idArray(value.inserts));
    }
    return Value(std::move(out));
}

Value toJson(const Clip& clip) {
    Object out{
        {"schema", str(kClipSchema)},
        {"id", Value(clip.id)},
        {"trackId", Value(clip.trackId)},
        {"mediaId", Value(clip.mediaId)},
        {"position", Value(Object{{"domain", str(clip.position.domain == time::Domain::audio ? "audio" : "music")},
                                  {"value", int64String(clip.position.value)}})},
        {"sourceStart", int64String(clip.sourceStart)},
        {"length", int64String(clip.length)},
        {"gainMilliDb", number(clip.gain.milliDb)},
    };
    // Omitted at length 0, so a clip without fades keeps its earlier hash.
    const auto fade = [&out](const char* key, const Fade& value) {
        if (value.length != 0) {
            out.emplace_back(key, Value(Object{{"length", int64String(value.length)},
                                               {"curve", str(fadeCurveName(value.curve))}}));
        }
    };
    fade("fadeIn", clip.fadeIn);
    fade("fadeOut", clip.fadeOut);
    // Omitted while false, so a clip that is not muted keeps its earlier hash.
    if (clip.muted) {
        out.emplace_back("muted", Value(true));
    }
    // Omitted while 0, so a clip on lane 0 keeps its earlier hash.
    if (clip.lane != 0) {
        out.emplace_back("lane", number(clip.lane));
    }
    return Value(std::move(out));
}

// ---- Document -------------------------------------------------------------

Document Document::create(std::string name, std::int64_t sampleRate, std::int32_t milliBpm) {
    Root root;
    root.name = std::move(name);
    root.sampleRate = sampleRate;
    root.tempo = {time::TempoPoint{time::MusicTime{0}, milliBpm}};
    Document doc;
    doc.root_ = makeStored(std::move(root));
    doc.media_ = std::make_shared<const TableVec<Media>>();
    doc.tracks_ = std::make_shared<const TableVec<Track>>();
    doc.clips_ = std::make_shared<const TableVec<Clip>>();
    doc.slots_ = std::make_shared<const TableVec<PluginSlot>>();
    doc.buses_ = std::make_shared<const TableVec<Bus>>();
    doc.sends_ = std::make_shared<const TableVec<Send>>();
    doc.markers_ = std::make_shared<const TableVec<Marker>>();
    doc.lanes_ = std::make_shared<const TableVec<AutomationLane>>();
    doc.midiClips_ = std::make_shared<const TableVec<MidiClip>>();
    doc.vcas_ = std::make_shared<const TableVec<Vca>>();
    doc.groups_ = std::make_shared<const TableVec<Group>>();
    const auto issues = doc.validate();
    if (!issues.empty()) {
        throw ModelError("invalid_document", issues.front().message);
    }
    return doc;
}

namespace {

// v1 to v2 (m5-ui-engine-loop-click): v2 only adds the optional locators
// entity, so a v1 document reads unchanged and has none. Nothing is inserted:
// every entity and the document hash stay as recorded (schemaVersion is not
// hashed), which Session::open relies on when it checks replayed revisions and
// the checkpoint against the journal. A v1 document that carries locators fails
// the v1 field check below as an unknown field.
//
// v2 to v3 (m5b-engine-buses-sends): v3 only adds the optional buses and sends
// tables, root.busOrder, Track.sends, Track.output and a slot's busId, all
// omitted when empty, so a v2 document reads unchanged with no buses. A v2
// document that carries any of them fails the field checks as unknown_field.
//
// v3 to v4 (m5b-engine-markers): v4 only adds the optional markers table,
// omitted when empty, so a v3 document reads unchanged with no markers. An
// earlier document that carries markers fails the field check as unknown_field.
//
// v4 to v5 (m6a-lanes): v5 only adds the optional automationLanes table,
// omitted when empty, so a v4 document reads unchanged with no lanes. An
// earlier document that carries automationLanes fails the field check as
// unknown_field.
//
// v5 to v6 (m6b-midi-model): v6 only adds the optional midiClips table (omitted
// when empty), the track kind instrument and the optional Track.midiInput, so a v5
// document reads unchanged with audio tracks only. An earlier document that carries
// midiClips or midiInput fails as unknown_field, an instrument track as invalid_field.
//
// v6 to v7 (m6c-groups-vca): v7 only adds the optional vcas and groups tables,
// omitted when empty, so a v6 document reads unchanged with neither. An earlier
// document that carries either fails the field check as unknown_field.
std::optional<Format> formatOf(std::string_view version) {
    if (version == kDocumentSchema) return Format::v7;
    if (version == kDocumentSchemaV6) return Format::v6;
    if (version == kDocumentSchemaV5) return Format::v5;
    if (version == kDocumentSchemaV4) return Format::v4;
    if (version == kDocumentSchemaV3) return Format::v3;
    if (version == kDocumentSchemaV2) return Format::v2;
    if (version == kDocumentSchemaV1) return Format::v1;
    return std::nullopt;
}

}  // namespace

Document Document::fromJson(const Value& value) {
    detail::FieldReader r(value, "document");
    const std::string version = r.string("schemaVersion");
    const std::optional<Format> read = formatOf(version);
    if (!read) {
        throw ModelError("unsupported_version", "document schemaVersion " + version + " is not supported");
    }
    const Format format = *read;
    const bool fromV1 = format == Format::v1;
    const bool v3 = format >= Format::v3;
    r.require("root");
    r.require("media");
    r.require("tracks");
    r.require("clips");
    (void)r.optional("pluginSlots");
    const Value* locatorsJson = fromV1 ? nullptr : r.optional("locators");
    const Value* masterJson = fromV1 ? nullptr : r.optional("master");
    if (v3) {
        (void)r.optional("buses");
        (void)r.optional("sends");
    }
    if (format >= Format::v4) {
        (void)r.optional("markers");
    }
    if (format >= Format::v5) {
        (void)r.optional("automationLanes");
    }
    if (format >= Format::v6) {
        (void)r.optional("midiClips");
    }
    if (format >= Format::v7) {
        (void)r.optional("vcas");
        (void)r.optional("groups");
    }
    r.finish();

    Document doc;
    doc.root_ = makeStored(rootFromJson(*value.find("root"), format));
    doc.media_ = tableFromJson<Media>(value, "media", &mediaFromJson);
    doc.tracks_ =
        tableFromJson<Track>(value, "tracks", [format](const Value& item) { return trackFromJson(item, format); });
    doc.clips_ = tableFromJson<Clip>(value, "clips", &clipFromJson);
    doc.slots_ = tableFromJson<PluginSlot>(
        value, "pluginSlots", [format](const Value& item) { return pluginSlotFromJson(item, format); }, true);
    doc.buses_ = tableFromJson<Bus>(value, "buses", &busFromJson, true);
    doc.sends_ = tableFromJson<Send>(value, "sends", &sendFromJson, true);
    doc.markers_ = tableFromJson<Marker>(value, "markers", &markerFromJson, true);
    doc.lanes_ = tableFromJson<AutomationLane>(value, "automationLanes", &automationLaneFromJson, true);
    doc.midiClips_ = tableFromJson<MidiClip>(value, "midiClips", &midiClipFromJson, true);
    doc.vcas_ = tableFromJson<Vca>(value, "vcas", &vcaFromJson, true);
    doc.groups_ = tableFromJson<Group>(value, "groups", &groupFromJson, true);
    if (locatorsJson != nullptr) {
        doc.locators_ = makeStored(locatorsFromJson(*locatorsJson));
    }
    if (masterJson != nullptr) {
        doc.master_ = makeStored(masterFromJson(*masterJson));
    }
    const auto issues = doc.validate();
    if (!issues.empty()) {
        throw ModelError("invalid_document", issues.front().code + ": " + issues.front().message);
    }
    return doc;
}

Value Document::toJson() const {
    Object out{
        {"schemaVersion", str(kDocumentSchema)},
        {"root", model::toJson(root_->value)},
        {"media", tableToJson(*media_)},
        {"tracks", tableToJson(*tracks_)},
        {"clips", tableToJson(*clips_)},
    };
    // Omitted when empty, like Track.inserts, so M1 to M3 documents read the same.
    if (!slots_->empty()) {
        out.emplace_back("pluginSlots", tableToJson(*slots_));
    }
    // Omitted while absent, so a document without locators reads as before.
    if (locators_) {
        out.emplace_back("locators", model::toJson(locators_->value));
    }
    // Present only while the master gain is not 0 dB, so existing hashes hold.
    if (master_) {
        out.emplace_back("master", model::toJson(master_->value));
    }
    // Omitted when empty (m5b-engine-buses-sends), like pluginSlots.
    if (!buses_->empty()) {
        out.emplace_back("buses", tableToJson(*buses_));
    }
    if (!sends_->empty()) {
        out.emplace_back("sends", tableToJson(*sends_));
    }
    // Omitted when empty (m5b-engine-markers), so a document without markers
    // keeps its hash and reads as before.
    if (!markers_->empty()) {
        out.emplace_back("markers", tableToJson(*markers_));
    }
    // Omitted when empty (m6a-lanes), so a document without lanes keeps its hash.
    if (!lanes_->empty()) {
        out.emplace_back("automationLanes", tableToJson(*lanes_));
    }
    // Likewise (m6b-midi-model).
    if (!midiClips_->empty()) {
        out.emplace_back("midiClips", tableToJson(*midiClips_));
    }
    // Likewise (m6c-groups-vca), VCAs before groups.
    if (!vcas_->empty()) {
        out.emplace_back("vcas", tableToJson(*vcas_));
    }
    if (!groups_->empty()) {
        out.emplace_back("groups", tableToJson(*groups_));
    }
    return Value(std::move(out));
}

const PluginSlot* Document::pluginSlot(std::string_view id) const noexcept {
    const auto* s = findStored(*slots_, id);
    return s ? &s->value : nullptr;
}

std::vector<const PluginSlot*> Document::slotsOnTrack(std::string_view trackId) const {
    std::vector<const PluginSlot*> out;
    if (const Track* t = track(trackId)) {
        for (const auto& id : t->inserts) {
            if (const PluginSlot* p = pluginSlot(id)) {
                out.push_back(p);
            }
        }
    }
    return out;
}

std::vector<const PluginSlot*> Document::slotsOnBus(std::string_view busId) const {
    std::vector<const PluginSlot*> out;
    if (const Bus* b = bus(busId)) {
        for (const auto& id : b->inserts) {
            if (const PluginSlot* p = pluginSlot(id)) {
                out.push_back(p);
            }
        }
    }
    return out;
}

std::vector<const PluginSlot*> Document::slotsOnMaster() const {
    std::vector<const PluginSlot*> out;
    if (master_) {
        for (const auto& id : master_->value.inserts) {
            if (const PluginSlot* p = pluginSlot(id)) {
                out.push_back(p);
            }
        }
    }
    return out;
}

std::vector<const PluginSlot*> Document::slotsKeyedBy(std::string_view ref) const {
    std::vector<const PluginSlot*> out;
    for (const auto& item : *slots_) {
        const PluginSlot& p = item->value;
        if (p.sidechain && p.sidechain->ref() == ref) {
            out.push_back(&p);
        }
    }
    return out;
}

std::map<std::string, std::vector<std::string>, std::less<>> Document::feedGraph() const {
    std::map<std::string, std::set<std::string>, std::less<>> edges;
    for (const auto& item : *tracks_) {
        const Track& t = item->value;
        auto& to = edges["track:" + t.id];
        if (t.output) {
            to.insert("bus:" + *t.output);
        }
        for (const auto& sendId : t.sends) {
            if (const Send* s = send(sendId)) {
                to.insert("bus:" + s->busId);
            }
        }
    }
    for (const auto& item : *buses_) {
        const Bus& b = item->value;
        auto& to = edges["bus:" + b.id];
        if (b.output) {
            to.insert("bus:" + *b.output);
        }
    }
    for (const auto& item : *slots_) {
        const PluginSlot& p = item->value;
        if (p.sidechain) {
            edges[p.sidechain->ref()].insert(p.master            ? std::string("master:") + std::string(kMasterId)
                                             : !p.busId.empty() ? "bus:" + p.busId
                                                                : "track:" + p.trackId);
        }
    }
    std::map<std::string, std::vector<std::string>, std::less<>> out;
    for (auto& [from, to] : edges) {
        out.emplace(from, std::vector<std::string>(to.begin(), to.end()));
    }
    return out;
}

namespace {

// A depth-first walk from `ref` over the feeds graph; every channel once.
bool reachesItself(const std::map<std::string, std::vector<std::string>, std::less<>>& graph, std::string_view ref) {
    std::set<std::string_view> seen;
    std::vector<std::string_view> pending;
    const auto push = [&](std::string_view from) {
        if (const auto found = graph.find(from); found != graph.end()) {
            pending.insert(pending.end(), found->second.begin(), found->second.end());
        }
    };
    push(ref);
    while (!pending.empty()) {
        const std::string_view next = pending.back();
        pending.pop_back();
        if (next == ref) {
            return true;
        }
        if (seen.insert(next).second) {
            push(next);
        }
    }
    return false;
}

}  // namespace

std::vector<std::string> Document::feeds(std::string_view ref) const {
    const auto graph = feedGraph();
    const auto found = graph.find(ref);
    return found == graph.end() ? std::vector<std::string>{} : found->second;
}

bool Document::feedsItself(std::string_view ref) const {
    return reachesItself(feedGraph(), ref);
}

const Bus* Document::bus(std::string_view id) const noexcept {
    const auto* s = findStored(*buses_, id);
    return s ? &s->value : nullptr;
}

const Send* Document::send(std::string_view id) const noexcept {
    const auto* s = findStored(*sends_, id);
    return s ? &s->value : nullptr;
}

std::vector<const Bus*> Document::busesInOrder() const {
    std::vector<const Bus*> out;
    for (const auto& id : root().busOrder) {
        if (const Bus* b = bus(id)) {
            out.push_back(b);
        }
    }
    return out;
}

std::vector<const Bus*> Document::allBuses() const {
    std::vector<const Bus*> out;
    for (const auto& item : *buses_) {
        out.push_back(&item->value);
    }
    return out;
}

std::vector<const Send*> Document::sendsOnTrack(std::string_view trackId) const {
    std::vector<const Send*> out;
    if (const Track* t = track(trackId)) {
        for (const auto& id : t->sends) {
            if (const Send* s = send(id)) {
                out.push_back(s);
            }
        }
    }
    return out;
}

std::vector<const Send*> Document::allSends() const {
    std::vector<const Send*> out;
    for (const auto& item : *sends_) {
        out.push_back(&item->value);
    }
    return out;
}

const Marker* Document::marker(std::string_view id) const noexcept {
    const auto* s = findStored(*markers_, id);
    return s ? &s->value : nullptr;
}

std::vector<const Marker*> Document::allMarkers() const {
    std::vector<const Marker*> out;
    for (const auto& item : *markers_) {
        out.push_back(&item->value);
    }
    return out;
}

const AutomationLane* Document::automationLane(std::string_view id) const noexcept {
    const auto* s = findStored(*lanes_, id);
    return s ? &s->value : nullptr;
}

const AutomationLane* Document::laneFor(std::string_view ref, std::string_view param) const noexcept {
    for (const auto& item : *lanes_) {
        if (item->value.target.ref == ref && item->value.target.param == param) {
            return &item->value;
        }
    }
    return nullptr;
}

std::vector<const AutomationLane*> Document::lanesOn(std::string_view ref) const {
    std::vector<const AutomationLane*> out;
    for (const auto& item : *lanes_) {
        if (item->value.target.ref == ref) {
            out.push_back(&item->value);
        }
    }
    return out;
}

std::vector<const AutomationLane*> Document::allAutomationLanes() const {
    std::vector<const AutomationLane*> out;
    for (const auto& item : *lanes_) {
        out.push_back(&item->value);
    }
    return out;
}

Document Document::withAutomationLane(AutomationLane value) const {
    Document doc = *this;
    doc.lanes_ = upsert(*lanes_, std::move(value));
    return doc;
}

Document Document::withoutAutomationLane(std::string_view id) const {
    Document doc = *this;
    doc.lanes_ = remove(*lanes_, id);
    return doc;
}

const MidiClip* Document::midiClip(std::string_view id) const noexcept {
    const auto* s = findStored(*midiClips_, id);
    return s ? &s->value : nullptr;
}

std::vector<const MidiClip*> Document::allMidiClips() const {
    std::vector<const MidiClip*> out;
    for (const auto& item : *midiClips_) {
        out.push_back(&item->value);
    }
    return out;
}

std::vector<const MidiClip*> Document::midiClipsOnTrack(std::string_view trackId) const {
    std::vector<const MidiClip*> out;
    for (const auto& item : *midiClips_) {
        if (item->value.trackId == trackId) {
            out.push_back(&item->value);
        }
    }
    return out;
}

Document Document::withMidiClip(MidiClip value) const {
    Document doc = *this;
    doc.midiClips_ = upsert(*midiClips_, std::move(value));
    return doc;
}

Document Document::withoutMidiClip(std::string_view id) const {
    Document doc = *this;
    doc.midiClips_ = remove(*midiClips_, id);
    return doc;
}

const Vca* Document::vca(std::string_view id) const noexcept {
    const auto* s = findStored(*vcas_, id);
    return s ? &s->value : nullptr;
}

const Group* Document::group(std::string_view id) const noexcept {
    const auto* s = findStored(*groups_, id);
    return s ? &s->value : nullptr;
}

const Group* Document::groupOf(std::string_view ref) const noexcept {
    for (const auto& item : *groups_) {
        const auto& members = item->value.members;
        if (std::find(members.begin(), members.end(), ref) != members.end()) {
            return &item->value;
        }
    }
    return nullptr;
}

const Vca* Document::vcaFor(std::string_view ref) const noexcept {
    const Group* owner = groupOf(ref);
    return owner != nullptr && owner->vcaId ? vca(*owner->vcaId) : nullptr;
}

std::vector<const Vca*> Document::allVcas() const {
    std::vector<const Vca*> out;
    for (const auto& item : *vcas_) {
        out.push_back(&item->value);
    }
    return out;
}

std::vector<const Group*> Document::allGroups() const {
    std::vector<const Group*> out;
    for (const auto& item : *groups_) {
        out.push_back(&item->value);
    }
    return out;
}

Document Document::withVca(Vca value) const {
    Document doc = *this;
    doc.vcas_ = upsert(*vcas_, std::move(value));
    return doc;
}

Document Document::withoutVca(std::string_view id) const {
    Document doc = *this;
    doc.vcas_ = remove(*vcas_, id);
    return doc;
}

Document Document::withGroup(Group value) const {
    Document doc = *this;
    doc.groups_ = upsert(*groups_, std::move(value));
    return doc;
}

Document Document::withoutGroup(std::string_view id) const {
    Document doc = *this;
    doc.groups_ = remove(*groups_, id);
    return doc;
}

Document Document::withMarker(Marker value) const {
    Document doc = *this;
    doc.markers_ = upsert(*markers_, std::move(value));
    return doc;
}

Document Document::withoutMarker(std::string_view id) const {
    Document doc = *this;
    doc.markers_ = remove(*markers_, id);
    return doc;
}

Document Document::withBus(Bus value) const {
    Document doc = *this;
    doc.buses_ = upsert(*buses_, std::move(value));
    return doc;
}

Document Document::withoutBus(std::string_view id) const {
    Document doc = *this;
    doc.buses_ = remove(*buses_, id);
    return doc;
}

Document Document::withSend(Send value) const {
    Document doc = *this;
    doc.sends_ = upsert(*sends_, std::move(value));
    return doc;
}

Document Document::withoutSend(std::string_view id) const {
    Document doc = *this;
    doc.sends_ = remove(*sends_, id);
    return doc;
}

std::vector<const PluginSlot*> Document::allPluginSlots() const {
    std::vector<const PluginSlot*> out;
    for (const auto& item : *slots_) {
        out.push_back(&item->value);
    }
    return out;
}

const Locators* Document::locators() const noexcept {
    return locators_ ? &locators_->value : nullptr;
}

Document Document::withLocators(Locators value) const {
    Document doc = *this;
    doc.locators_ = makeStored(value);
    return doc;
}

Document Document::withoutLocators() const {
    if (!locators_) {
        throw ModelError("unknown_entity", "no locators are set");
    }
    Document doc = *this;
    doc.locators_.reset();
    return doc;
}

const Master* Document::master() const noexcept {
    return master_ ? &master_->value : nullptr;
}

Document Document::withMaster(Master value) const {
    Document doc = *this;
    doc.master_ = makeStored(value);
    return doc;
}

Document Document::withoutMaster() const {
    if (!master_) {
        throw ModelError("unknown_entity", "no master is set");
    }
    Document doc = *this;
    doc.master_.reset();
    return doc;
}

Document Document::withPluginSlot(PluginSlot slot) const {
    Document doc = *this;
    doc.slots_ = upsert(*slots_, std::move(slot));
    return doc;
}

Document Document::withoutPluginSlot(std::string_view id) const {
    Document doc = *this;
    doc.slots_ = remove(*slots_, id);
    return doc;
}

const Media* Document::media(std::string_view id) const noexcept {
    const auto* s = findStored(*media_, id);
    return s ? &s->value : nullptr;
}

const Track* Document::track(std::string_view id) const noexcept {
    const auto* s = findStored(*tracks_, id);
    return s ? &s->value : nullptr;
}

const Clip* Document::clip(std::string_view id) const noexcept {
    const auto* s = findStored(*clips_, id);
    return s ? &s->value : nullptr;
}

std::vector<const Media*> Document::allMedia() const {
    std::vector<const Media*> out;
    for (const auto& item : *media_) {
        out.push_back(&item->value);
    }
    return out;
}

std::vector<const Track*> Document::tracksInOrder() const {
    std::vector<const Track*> out;
    for (const auto& id : root().trackOrder) {
        if (const Track* t = track(id)) {
            out.push_back(t);
        }
    }
    return out;
}

std::vector<const Clip*> Document::clipsOnTrack(std::string_view trackId) const {
    std::vector<const Clip*> out;
    for (const auto& item : *clips_) {
        if (item->value.trackId == trackId) {
            out.push_back(&item->value);
        }
    }
    return out;
}

Document Document::withRoot(Root root) const {
    Document doc = *this;
    doc.root_ = makeStored(std::move(root));
    return doc;
}

Document Document::withMedia(Media media) const {
    Document doc = *this;
    doc.media_ = upsert(*media_, std::move(media));
    return doc;
}

Document Document::withTrack(Track track) const {
    Document doc = *this;
    doc.tracks_ = upsert(*tracks_, std::move(track));
    return doc;
}

Document Document::withClip(Clip clip) const {
    // A fade of length 0 is no fade, whatever its curve (m5b-engine-clip-fades).
    for (Fade* fade : {&clip.fadeIn, &clip.fadeOut}) {
        if (fade->length == 0) {
            *fade = Fade{};
        }
    }
    Document doc = *this;
    doc.clips_ = upsert(*clips_, std::move(clip));
    return doc;
}

Document Document::withoutMedia(std::string_view id) const {
    Document doc = *this;
    doc.media_ = remove(*media_, id);
    return doc;
}

Document Document::withoutTrack(std::string_view id) const {
    Document doc = *this;
    doc.tracks_ = remove(*tracks_, id);
    return doc;
}

Document Document::withoutClip(std::string_view id) const {
    Document doc = *this;
    doc.clips_ = remove(*clips_, id);
    return doc;
}

namespace {

// Follow-up to #123 (spec "siann-model", names): what a stored name may not hold.
constexpr const char* kUnsafeNameMessage =
    "a name must be well-formed UTF-8 without control characters, bidi formatting characters "
    "(U+061C, U+200E, U+200F, U+202A to U+202E, U+2066 to U+2069) or U+2028 and U+2029";

}  // namespace

std::vector<ValidationIssue> Document::validate() const {
    std::vector<ValidationIssue> out;
    const Root& r = root();
    const std::string rootId(kRootId);

    if (!validRate(r.sampleRate)) {
        issue(out, "invalid_sample_rate", EntityType::root, rootId, "session sample rate is out of range");
    }
    if (!isDisplaySafeName(r.name)) {
        issue(out, "invalid_name", EntityType::root, rootId, kUnsafeNameMessage);
    }
    try {
        time::TempoMap map(r.tempo);
    } catch (const time::TimeError& error) {
        issue(out, "invalid_tempo", EntityType::root, rootId, error.what());
    }
    {
        std::set<std::string, std::less<>> listed;
        bool mismatch = false;
        for (const auto& id : r.trackOrder) {
            if (!listed.insert(id).second || track(id) == nullptr) {
                mismatch = true;
            }
        }
        if (listed.size() != tracks_->size()) {
            mismatch = true;
        }
        if (mismatch) {
            issue(out, "track_order_mismatch", EntityType::root, rootId,
                  "trackOrder must list every track exactly once");
        }
    }

    for (const auto& item : *media_) {
        const Media& m = item->value;
        if (!hash::isValidEntityId(m.id)) {
            issue(out, "invalid_id", EntityType::media, m.id, "invalid media id");
        }
        if (m.channels < 1 || m.channels > 32) {
            issue(out, "invalid_channels", EntityType::media, m.id, "media channels must be 1 to 32");
        }
        if (m.sampleRate != r.sampleRate) {
            issue(out, "media_rate_mismatch", EntityType::media, m.id, "media must be at the session sample rate");
        }
        if (m.frames < 0) {
            issue(out, "invalid_frames", EntityType::media, m.id, "media frames must not be negative");
        }
        if (m.name && !isValidMediaName(*m.name)) {
            issue(out, "invalid_name", EntityType::media, m.id, "a media name is 1 to 255 bytes of UTF-8");
        } else if (m.name && !isDisplaySafeName(*m.name)) {
            issue(out, "invalid_name", EntityType::media, m.id, kUnsafeNameMessage);
        }
    }

    for (const auto& item : *tracks_) {
        const Track& t = item->value;
        if (!hash::isValidEntityId(t.id)) {
            issue(out, "invalid_id", EntityType::track, t.id, "invalid track id");
        }
        if (!isDisplaySafeName(t.name)) {
            issue(out, "invalid_name", EntityType::track, t.id, kUnsafeNameMessage);
        }
        if (t.channels < 1 || t.channels > 2) {
            issue(out, "invalid_channels", EntityType::track, t.id, "track channels must be 1 or 2");
        }
        if (!t.gain.isValid()) {
            issue(out, "invalid_gain", EntityType::track, t.id, "track gain is out of range");
        }
        if (t.pan < kPanMin || t.pan > kPanMax) {
            issue(out, "invalid_pan", EntityType::track, t.id, "track pan is out of range");
        }
        if (t.input && (t.input->port < 0 || t.input->channels < 1 || t.input->channels > 2)) {
            issue(out, "invalid_input", EntityType::track, t.id, "a track input is a port >= 0 and 1 or 2 channels");
        }
        if (t.notes && !isValidTrackNotes(*t.notes)) {
            issue(out, "invalid_notes", EntityType::track, t.id, "track notes are 1 to 16384 bytes of UTF-8 without a control character "
                  "other than tab, LF and CR or a text-direction control");
        }
        if (t.output && bus(*t.output) == nullptr) {
            issue(out, "unknown_bus", EntityType::track, t.id, "the track outputs to a missing bus");
        }
        // Every id in a track's sends names a send of that track, once.
        std::set<std::string_view> seenSends;
        for (const auto& id : t.sends) {
            const Send* s = send(id);
            if (s == nullptr || s->trackId != t.id || !seenSends.insert(id).second) {
                issue(out, "send_mismatch", EntityType::track, t.id,
                      "track sends must list each of its sends exactly once");
                break;
            }
        }
    }

    for (const auto& item : *clips_) {
        const Clip& c = item->value;
        if (!hash::isValidEntityId(c.id)) {
            issue(out, "invalid_id", EntityType::clip, c.id, "invalid clip id");
        }
        if (const Track* owner = track(c.trackId); owner == nullptr) {
            issue(out, "unknown_track", EntityType::clip, c.id, "clip references a missing track");
        } else if (owner->kind != TrackKind::audio) {
            issue(out, "invalid_track_kind", EntityType::clip, c.id, "an audio clip stands on an audio track");
        }
        const Media* m = media(c.mediaId);
        if (m == nullptr) {
            issue(out, "unknown_media", EntityType::clip, c.id, "clip references missing media");
        }
        if (!validPosition(c.position.value)) {
            issue(out, "position_out_of_range", EntityType::clip, c.id, "clip position is out of range");
        }
        if (c.sourceStart < 0) {
            issue(out, "invalid_source_start", EntityType::clip, c.id, "clip sourceStart must not be negative");
        }
        if (c.length <= 0) {
            issue(out, "invalid_clip_length", EntityType::clip, c.id, "clip length must be positive");
        } else if (m != nullptr && c.sourceStart >= 0 && c.sourceStart > m->frames - c.length) {
            issue(out, "clip_exceeds_media", EntityType::clip, c.id, "clip extends past the end of its media");
        }
        if (!c.gain.isValid()) {
            issue(out, "invalid_gain", EntityType::clip, c.id, "clip gain is out of range");
        }
        if (c.fadeIn.length < 0 || c.fadeOut.length < 0 ||
            c.fadeIn.length > std::max<std::int64_t>(c.length, 0) - c.fadeOut.length) {
            issue(out, "invalid_fade", EntityType::clip, c.id,
                  "clip fades must not be negative, and fadeIn plus fadeOut must not exceed the clip length");
        }
    }

    // Every id in a track's inserts names a slot of that track, once.
    for (const auto& item : *tracks_) {
        const Track& t = item->value;
        std::set<std::string_view> seen;
        for (const auto& id : t.inserts) {
            const PluginSlot* p = pluginSlot(id);
            if (p == nullptr || p->trackId != t.id || !seen.insert(id).second) {
                issue(out, "insert_mismatch", EntityType::track, t.id,
                      "track inserts must list each of its plugin slots exactly once");
                break;
            }
        }
    }
    for (const auto& item : *slots_) {
        const PluginSlot& p = item->value;
        if (!hash::isValidEntityId(p.id)) {
            issue(out, "invalid_id", EntityType::plugin_slot, p.id, "invalid plugin slot id");
        }
        const int owners =
            static_cast<int>(!p.trackId.empty()) + static_cast<int>(!p.busId.empty()) + static_cast<int>(p.master);
        if (owners != 1) {
            issue(out, "invalid_field", EntityType::plugin_slot, p.id,
                  "a plugin slot carries exactly one of trackId, busId or master");
        } else if (p.master) {
            // m6c-engine-master-channel: listed in master.inserts.
            const Master* owner = master();
            if (owner == nullptr ||
                std::find(owner->inserts.begin(), owner->inserts.end(), p.id) == owner->inserts.end()) {
                issue(out, "insert_mismatch", EntityType::plugin_slot, p.id,
                      "the master does not list the slot in inserts");
            }
        } else if (!p.busId.empty()) {
            const Bus* owner = bus(p.busId);
            if (owner == nullptr) {
                issue(out, "unknown_bus", EntityType::plugin_slot, p.id, "plugin slot references a missing bus");
            } else if (std::find(owner->inserts.begin(), owner->inserts.end(), p.id) == owner->inserts.end()) {
                issue(out, "insert_mismatch", EntityType::plugin_slot, p.id, "the slot's bus does not list it in inserts");
            }
        } else if (const Track* owner = track(p.trackId); owner == nullptr) {
            issue(out, "unknown_track", EntityType::plugin_slot, p.id, "plugin slot references a missing track");
        } else if (std::find(owner->inserts.begin(), owner->inserts.end(), p.id) == owner->inserts.end()) {
            issue(out, "insert_mismatch", EntityType::plugin_slot, p.id, "the slot's track does not list it in inserts");
        }
        if (!isDisplaySafeName(p.name)) {
            issue(out, "invalid_name", EntityType::plugin_slot, p.id, kUnsafeNameMessage);
        }
        if (p.format != "clap" && p.format != "vst3" && p.format != "au" && p.format != "lv2") {
            issue(out, "invalid_format", EntityType::plugin_slot, p.id, "plugin format must be clap, vst3, au or lv2");
        }
        if (p.stateBlob && !isStateBlobHash(*p.stateBlob)) {
            issue(out, "invalid_state_blob", EntityType::plugin_slot, p.id,
                  "stateBlob must be null or sha256:<64 lowercase hex>");
        }
        // m6c-sidechain: the key comes from a channel that exists.
        if (p.sidechain) {
            const SidechainSource& key = *p.sidechain;
            if (key.trackId.empty() == key.busId.empty()) {
                issue(out, "invalid_sidechain", EntityType::plugin_slot, p.id,
                      "a sidechain names exactly one of trackId or busId");
            } else if (!key.trackId.empty() && track(key.trackId) == nullptr) {
                issue(out, "unknown_track", EntityType::plugin_slot, p.id, "the slot's sidechain names a missing track");
            } else if (!key.busId.empty() && bus(key.busId) == nullptr) {
                issue(out, "unknown_bus", EntityType::plugin_slot, p.id, "the slot's sidechain names a missing bus");
            }
        }
    }
    if (locators_) {
        const Locators& l = locators_->value;
        if (l.left < 0 || l.right > time::kMaxPositionMagnitude || l.left >= l.right) {
            issue(out, "invalid_locators", EntityType::locators, std::string(kLocatorsId),
                  "locators must satisfy 0 <= left < right <= 2^42");
        }
    }
    validateRouting(out);
    validateMarkers(out);
    validateAutomation(out);
    validateMidi(out);
    validateGroups(out);
    if (master_) {
        const Master& m = master_->value;
        const Gain& gain = m.gain;
        if (!gain.isValid()) {
            issue(out, "invalid_gain", EntityType::master, std::string(kMasterId), "master gain is out of range");
        } else if (isDefaultMaster(m)) {
            // The entity exists only while the gain is not 0 dB, it is muted or
            // it has inserts (m6c-engine-master-channel).
            issue(out, "invalid_master", EntityType::master, std::string(kMasterId),
                  "a master at 0 dB, unmuted and without inserts is absent, not stored");
        }
        // Every id in master.inserts names a master slot, once.
        std::set<std::string_view> seen;
        for (const auto& id : m.inserts) {
            const PluginSlot* p = pluginSlot(id);
            if (p == nullptr || !p->master || !seen.insert(id).second) {
                issue(out, "insert_mismatch", EntityType::master, std::string(kMasterId),
                      "master inserts must list each of its plugin slots exactly once");
                break;
            }
        }
    }
    return out;
}

// Buses, sends, root.busOrder and the bus output chains (m5b-engine-buses-sends).
void Document::validateRouting(std::vector<ValidationIssue>& out) const {
    const std::string rootId(kRootId);
    const auto feeding = feedGraph();
    {
        std::set<std::string, std::less<>> listed;
        bool mismatch = false;
        for (const auto& id : root().busOrder) {
            if (!listed.insert(id).second || bus(id) == nullptr) {
                mismatch = true;
            }
        }
        if (mismatch || listed.size() != buses_->size()) {
            issue(out, "bus_order_mismatch", EntityType::root, rootId, "busOrder must list every bus exactly once");
        }
    }
    for (const auto& item : *buses_) {
        const Bus& b = item->value;
        if (!hash::isValidEntityId(b.id)) {
            issue(out, "invalid_id", EntityType::bus, b.id, "invalid bus id");
        }
        if (!isDisplaySafeName(b.name)) {
            issue(out, "invalid_name", EntityType::bus, b.id, kUnsafeNameMessage);
        }
        if (b.channels != 2) {
            issue(out, "invalid_channels", EntityType::bus, b.id, "a bus has 2 channels");
        }
        if (!b.gain.isValid()) {
            issue(out, "invalid_gain", EntityType::bus, b.id, "bus gain is out of range");
        }
        if (b.pan < kPanMin || b.pan > kPanMax) {
            issue(out, "invalid_pan", EntityType::bus, b.id, "bus pan is out of range");
        }
        if (b.output && bus(*b.output) == nullptr) {
            issue(out, "unknown_bus", EntityType::bus, b.id, "the bus outputs to a missing bus");
        }
        std::set<std::string_view> seen;
        for (const auto& id : b.inserts) {
            const PluginSlot* p = pluginSlot(id);
            if (p == nullptr || p->busId != b.id || !seen.insert(id).second) {
                issue(out, "insert_mismatch", EntityType::bus, b.id,
                      "bus inserts must list each of its plugin slots exactly once");
                break;
            }
        }
        // A bus that feeds itself: through its output chain, or since
        // m6c-sidechain through a key edge ("Channels and I/O").
        if (reachesItself(feeding, "bus:" + b.id)) {
            issue(out, "routing_cycle", EntityType::bus, b.id, "the bus feeds itself through its routing");
        }
    }
    // A track that feeds itself, which only a key edge makes possible (m6c-sidechain).
    for (const auto& item : *tracks_) {
        if (reachesItself(feeding, "track:" + item->value.id)) {
            issue(out, "routing_cycle", EntityType::track, item->value.id, "the track feeds itself through its routing");
        }
    }
    for (const auto& item : *sends_) {
        const Send& s = item->value;
        if (!hash::isValidEntityId(s.id)) {
            issue(out, "invalid_id", EntityType::send, s.id, "invalid send id");
        }
        const Track* owner = track(s.trackId);
        if (owner == nullptr) {
            issue(out, "unknown_track", EntityType::send, s.id, "send references a missing track");
        } else if (std::find(owner->sends.begin(), owner->sends.end(), s.id) == owner->sends.end()) {
            issue(out, "send_mismatch", EntityType::send, s.id, "the send's track does not list it in sends");
        }
        if (bus(s.busId) == nullptr) {
            issue(out, "unknown_bus", EntityType::send, s.id, "send targets a missing bus");
        }
        if (!s.level.isValid()) {
            issue(out, "invalid_gain", EntityType::send, s.id, "send level is out of range");
        }
    }
}

// Markers (m5b-engine-markers): ranges, a display-safe name (invalid_name, the
// rule of every stored name), and numbers unique per kind. A taken
// number is reported on the later marker in id order.
void Document::validateMarkers(std::vector<ValidationIssue>& out) const {
    std::set<std::pair<bool, std::int32_t>> numbers;
    for (const auto& item : *markers_) {
        const Marker& m = item->value;
        if (!hash::isValidEntityId(m.id)) {
            issue(out, "invalid_id", EntityType::marker, m.id, "invalid marker id");
        }
        const bool inRange =
            m.number >= kMinMarkerNumber && m.number <= kMaxMarkerNumber && isValidMarkerName(m.name) &&
            m.position >= 0 && m.position <= time::kMaxPositionMagnitude &&
            (!m.length || (*m.length >= 1 && m.position <= time::kMaxPositionMagnitude - *m.length));
        if (!inRange) {
            issue(out, "invalid_marker", EntityType::marker, m.id,
                  "a marker has number 1 to 9999, a name of 0 to 255 UTF-8 bytes, 0 <= position and, on a cycle "
                  "marker, length >= 1 with position + length <= 2^42");
        }
        if (!isDisplaySafeName(m.name)) {
            issue(out, "invalid_name", EntityType::marker, m.id, kUnsafeNameMessage);
        }
        if (!numbers.insert({m.isCycle(), m.number}).second) {
            issue(out, "marker_number_taken", EntityType::marker, m.id,
                  std::string(m.isCycle() ? "cycle" : "position") + " marker number " + std::to_string(m.number) +
                      " is taken");
        }
    }
}

// Automation lanes (m6a-lanes): the target, the points and one lane per target.
// A target taken twice is reported on the later lane in id order.
void Document::validateAutomation(std::vector<ValidationIssue>& out) const {
    std::set<std::pair<std::string_view, std::string_view>> targets;
    for (const auto& item : *lanes_) {
        const AutomationLane& lane = item->value;
        if (!hash::isValidEntityId(lane.id)) {
            issue(out, "invalid_id", EntityType::automation_lane, lane.id, "invalid automation lane id");
        }
        const std::string_view ref = lane.target.ref;
        const std::string_view param = lane.target.param;
        const auto colon = ref.find(':');
        const std::string_view kind = colon == std::string_view::npos ? std::string_view{} : ref.substr(0, colon);
        const std::string_view target = colon == std::string_view::npos ? std::string_view{} : ref.substr(colon + 1);
        const bool gainLike = param == "gain" || param == "level";
        bool known = false;
        bool exists = false;
        bool pluginParameter = false;
        if (kind == "plugin_slot") {
            // m6a-precision: any parameter id the instance may list, 1 to 256 bytes.
            pluginParameter = true;
            known = !param.empty() && param.size() <= kMaxLaneParamBytes;
            exists = pluginSlot(target) != nullptr;
        } else if (kind == "track") {
            known = param == "gain" || param == "pan";
            exists = track(target) != nullptr;
        } else if (kind == "bus") {
            known = param == "gain" || param == "pan";
            exists = bus(target) != nullptr;
        } else if (kind == "send") {
            known = param == "level";
            exists = send(target) != nullptr;
        } else if (kind == "master") {
            known = target == kMasterId && param == "gain";
            exists = true;  // the master is a target whether or not its entity exists
        }
        if (!known) {
            issue(out, "invalid_lane_target", EntityType::automation_lane, lane.id,
                  "a lane targets track:<id> or bus:<id> (gain, pan), send:<id> (level), master:master (gain) "
                  "or plugin_slot:<id> (a parameter id of 1 to 256 bytes)");
        } else if (!exists) {
            issue(out, "unknown_target", EntityType::automation_lane, lane.id,
                  "the lane targets a missing " + std::string(kind));
        }
        if (lane.points.size() > kMaxAutomationPoints) {
            issue(out, "too_many_points", EntityType::automation_lane, lane.id,
                  "a lane holds at most 65536 points");
        }
        bool pointsValid = true;
        for (std::size_t i = 0; i < lane.points.size() && pointsValid; ++i) {
            const AutomationPoint& point = lane.points[i];
            const bool positioned = point.position >= 0 && point.position <= time::kMaxPositionMagnitude &&
                                    (i == 0 || point.position > lane.points[i - 1].position);
            const bool valued =
                !known || (pluginParameter ? point.value >= 0 && point.value <= kMaxPluginLaneValue
                                           : (gainLike ? Gain{point.value}.isValid()
                                                       : point.value >= kPanMin && point.value <= kPanMax));
            pointsValid = positioned && valued;
        }
        if (!pointsValid) {
            issue(out, "invalid_lane_points", EntityType::automation_lane, lane.id,
                  "lane points are strictly increasing in 0 <= position <= 2^42 with values in the target's range");
        }
        if (!targets.insert({ref, param}).second) {
            issue(out, "lane_target_taken", EntityType::automation_lane, lane.id,
                  "another lane already targets " + lane.target.ref + " " + lane.target.param);
        }
    }
}

// Track kinds, MIDI inputs and MIDI clips (m6b-midi-model). An audio clip on an
// instrument track is reported with the clips.
void Document::validateMidi(std::vector<ValidationIssue>& out) const {
    for (const auto& item : *tracks_) {
        const Track& t = item->value;
        const bool instrument = t.kind == TrackKind::instrument;
        if (instrument ? t.input.has_value() : t.midiInput.has_value()) {
            issue(out, "invalid_track_kind", EntityType::track, t.id,
                  instrument ? "an instrument track has a MIDI input, not an input"
                             : "an audio track has an input, not a MIDI input");
        }
        if (t.midiInput &&
            (t.midiInput->port < 0 || t.midiInput->channel < 0 || t.midiInput->channel > kMaxMidiChannel)) {
            issue(out, "invalid_midi_input", EntityType::track, t.id,
                  "a MIDI input is a port >= 0 and a channel of 0 (all) to 16");
        }
    }
    for (const auto& item : *midiClips_) {
        const MidiClip& c = item->value;
        if (!hash::isValidEntityId(c.id)) {
            issue(out, "invalid_id", EntityType::midi_clip, c.id, "invalid MIDI clip id");
        }
        if (const Track* owner = track(c.trackId); owner == nullptr) {
            issue(out, "unknown_track", EntityType::midi_clip, c.id, "MIDI clip references a missing track");
        } else if (owner->kind != TrackKind::instrument) {
            issue(out, "invalid_track_kind", EntityType::midi_clip, c.id, "a MIDI clip stands on an instrument track");
        }
        if (const std::string_view fault = midiClipFault(c); !fault.empty()) {
            issue(out, std::string(fault), EntityType::midi_clip, c.id,
                  "a MIDI clip has position >= 0, length >= 1 and position + length <= 2^42 ticks, and at most 65536 "
                  "channel voice messages in non-decreasing ticks from 0 to its length");
        }
    }
}

// VCAs and groups (m6c-groups-vca). A group's issues are one per kind: a member
// that is not a "track:<id>" or "bus:<id>" ref, or members out of order or
// repeated (invalid_field); a member or a vcaId that names nothing
// (unknown_entity); a channel already in a group earlier by id (group_conflict).
void Document::validateGroups(std::vector<ValidationIssue>& out) const {
    for (const auto& item : *vcas_) {
        const Vca& v = item->value;
        if (!hash::isValidEntityId(v.id)) {
            issue(out, "invalid_id", EntityType::vca, v.id, "invalid VCA id");
        }
        if (!isDisplaySafeName(v.name)) {
            issue(out, "invalid_name", EntityType::vca, v.id, kUnsafeNameMessage);
        }
        if (!v.gain.isValid()) {
            issue(out, "invalid_gain", EntityType::vca, v.id, "VCA gain is out of range");
        }
    }
    std::set<std::string_view> grouped;
    for (const auto& item : *groups_) {
        const Group& g = item->value;
        if (!hash::isValidEntityId(g.id)) {
            issue(out, "invalid_id", EntityType::group, g.id, "invalid group id");
        }
        if (!isDisplaySafeName(g.name)) {
            issue(out, "invalid_name", EntityType::group, g.id, kUnsafeNameMessage);
        }
        bool wellFormed = true;
        bool missing = g.vcaId && vca(*g.vcaId) == nullptr;
        for (std::size_t i = 0; i < g.members.size() && wellFormed; ++i) {
            const std::string_view ref = g.members[i];
            const std::size_t colon = ref.find(':');
            const std::string_view kind = colon == std::string_view::npos ? ref : ref.substr(0, colon);
            const std::string_view id = colon == std::string_view::npos ? std::string_view{} : ref.substr(colon + 1);
            if ((kind != "track" && kind != "bus") || !hash::isValidEntityId(id) || (i > 0 && g.members[i - 1] >= ref)) {
                wellFormed = false;
            } else if (kind == "track" ? track(id) == nullptr : bus(id) == nullptr) {
                missing = true;
            }
        }
        if (!wellFormed) {
            issue(out, "invalid_field", EntityType::group, g.id,
                  "group members are track:<id> and bus:<id> refs, sorted and unique");
        }
        if (missing) {
            issue(out, "unknown_entity", EntityType::group, g.id, "the group names a missing channel or VCA");
        }
        if (!wellFormed) {
            continue;
        }
        bool conflict = false;
        for (const std::string& ref : g.members) {
            conflict = !grouped.insert(ref).second || conflict;
        }
        if (conflict) {
            issue(out, "group_conflict", EntityType::group, g.id, "a channel is in at most one group");
        }
    }
}

hash::Digest Document::entityHash(const EntityRef& ref) const {
    const std::optional<hash::Digest> found = findEntityHash(ref);
    if (!found) {
        throw ModelError("unknown_entity",
                         "no " + std::string(entityTypeName(ref.type)) + " with id " + ref.id);
    }
    return *found;
}

std::optional<hash::Digest> Document::findEntityHash(const EntityRef& ref) const noexcept {
    const hash::Digest* found = nullptr;
    switch (ref.type) {
        case EntityType::root:
            if (ref.id == kRootId) {
                found = &root_->hash;
            }
            break;
        case EntityType::media:
            if (const auto* s = findStored(*media_, ref.id)) found = &s->hash;
            break;
        case EntityType::track:
            if (const auto* s = findStored(*tracks_, ref.id)) found = &s->hash;
            break;
        case EntityType::clip:
            if (const auto* s = findStored(*clips_, ref.id)) found = &s->hash;
            break;
        case EntityType::plugin_slot:
            if (const auto* s = findStored(*slots_, ref.id)) found = &s->hash;
            break;
        case EntityType::locators:
            if (locators_ && ref.id == kLocatorsId) found = &locators_->hash;
            break;
        case EntityType::master:
            if (master_ && ref.id == kMasterId) found = &master_->hash;
            break;
        case EntityType::bus:
            if (const auto* s = findStored(*buses_, ref.id)) found = &s->hash;
            break;
        case EntityType::send:
            if (const auto* s = findStored(*sends_, ref.id)) found = &s->hash;
            break;
        case EntityType::marker:
            if (const auto* s = findStored(*markers_, ref.id)) found = &s->hash;
            break;
        case EntityType::automation_lane:
            if (const auto* s = findStored(*lanes_, ref.id)) found = &s->hash;
            break;
        case EntityType::midi_clip:
            if (const auto* s = findStored(*midiClips_, ref.id)) found = &s->hash;
            break;
        case EntityType::vca:
            if (const auto* s = findStored(*vcas_, ref.id)) found = &s->hash;
            break;
        case EntityType::group:
            if (const auto* s = findStored(*groups_, ref.id)) found = &s->hash;
            break;
    }
    if (found == nullptr) {
        return std::nullopt;
    }
    return *found;
}

hash::Digest Document::documentHash() const {
    std::vector<hash::EntityLeaf> leaves;
    leaves.reserve(1 + media_->size() + tracks_->size() + clips_->size() + slots_->size());
    leaves.push_back({"root", std::string(kRootId), root_->hash});
    collectLeaves(EntityType::media, *media_, leaves);
    collectLeaves(EntityType::track, *tracks_, leaves);
    collectLeaves(EntityType::clip, *clips_, leaves);
    collectLeaves(EntityType::plugin_slot, *slots_, leaves);
    if (locators_) {
        leaves.push_back({"locators", std::string(kLocatorsId), locators_->hash});
    }
    if (master_) {
        leaves.push_back({"master", std::string(kMasterId), master_->hash});
    }
    collectLeaves(EntityType::bus, *buses_, leaves);
    collectLeaves(EntityType::send, *sends_, leaves);
    collectLeaves(EntityType::marker, *markers_, leaves);
    collectLeaves(EntityType::automation_lane, *lanes_, leaves);
    collectLeaves(EntityType::midi_clip, *midiClips_, leaves);
    collectLeaves(EntityType::vca, *vcas_, leaves);
    collectLeaves(EntityType::group, *groups_, leaves);
    try {
        return hash::documentHash(std::move(leaves));
    } catch (const hash::DocumentHashError& error) {
        throw ModelError(error.code(), error.what());
    }
}

bool Document::sharesEntity(const Document& other, const EntityRef& ref) const noexcept {
    switch (ref.type) {
        case EntityType::root:
            return root_ == other.root_;
        case EntityType::media: {
            const auto* a = findStored(*media_, ref.id);
            return a != nullptr && a == findStored(*other.media_, ref.id);
        }
        case EntityType::track: {
            const auto* a = findStored(*tracks_, ref.id);
            return a != nullptr && a == findStored(*other.tracks_, ref.id);
        }
        case EntityType::clip: {
            const auto* a = findStored(*clips_, ref.id);
            return a != nullptr && a == findStored(*other.clips_, ref.id);
        }
        case EntityType::plugin_slot: {
            const auto* a = findStored(*slots_, ref.id);
            return a != nullptr && a == findStored(*other.slots_, ref.id);
        }
        case EntityType::locators:
            return locators_ != nullptr && ref.id == kLocatorsId && locators_ == other.locators_;
        case EntityType::master:
            return master_ != nullptr && ref.id == kMasterId && master_ == other.master_;
        case EntityType::bus: {
            const auto* a = findStored(*buses_, ref.id);
            return a != nullptr && a == findStored(*other.buses_, ref.id);
        }
        case EntityType::send: {
            const auto* a = findStored(*sends_, ref.id);
            return a != nullptr && a == findStored(*other.sends_, ref.id);
        }
        case EntityType::marker: {
            const auto* a = findStored(*markers_, ref.id);
            return a != nullptr && a == findStored(*other.markers_, ref.id);
        }
        case EntityType::automation_lane: {
            const auto* a = findStored(*lanes_, ref.id);
            return a != nullptr && a == findStored(*other.lanes_, ref.id);
        }
        case EntityType::midi_clip: {
            const auto* a = findStored(*midiClips_, ref.id);
            return a != nullptr && a == findStored(*other.midiClips_, ref.id);
        }
        case EntityType::vca: {
            const auto* a = findStored(*vcas_, ref.id);
            return a != nullptr && a == findStored(*other.vcas_, ref.id);
        }
        case EntityType::group: {
            const auto* a = findStored(*groups_, ref.id);
            return a != nullptr && a == findStored(*other.groups_, ref.id);
        }
    }
    return false;
}

std::vector<DiffEntry> diff(const Document& before, const Document& after) {
    std::vector<DiffEntry> out;
    if (before.root_ != after.root_ && before.root_->hash != after.root_->hash) {
        out.push_back({DiffEntry::Change::modified, {EntityType::root, std::string(kRootId)}});
    }
    diffTables(EntityType::media, *before.media_, *after.media_, out);
    diffTables(EntityType::track, *before.tracks_, *after.tracks_, out);
    diffTables(EntityType::clip, *before.clips_, *after.clips_, out);
    diffTables(EntityType::plugin_slot, *before.slots_, *after.slots_, out);
    if (before.locators_ != after.locators_) {
        const EntityRef ref{EntityType::locators, std::string(kLocatorsId)};
        if (!before.locators_) {
            out.push_back({DiffEntry::Change::added, ref});
        } else if (!after.locators_) {
            out.push_back({DiffEntry::Change::removed, ref});
        } else if (before.locators_->hash != after.locators_->hash) {
            out.push_back({DiffEntry::Change::modified, ref});
        }
    }
    if (before.master_ != after.master_) {
        const EntityRef ref{EntityType::master, std::string(kMasterId)};
        if (!before.master_) {
            out.push_back({DiffEntry::Change::added, ref});
        } else if (!after.master_) {
            out.push_back({DiffEntry::Change::removed, ref});
        } else if (before.master_->hash != after.master_->hash) {
            out.push_back({DiffEntry::Change::modified, ref});
        }
    }
    diffTables(EntityType::bus, *before.buses_, *after.buses_, out);
    diffTables(EntityType::send, *before.sends_, *after.sends_, out);
    diffTables(EntityType::marker, *before.markers_, *after.markers_, out);
    diffTables(EntityType::automation_lane, *before.lanes_, *after.lanes_, out);
    diffTables(EntityType::midi_clip, *before.midiClips_, *after.midiClips_, out);
    diffTables(EntityType::vca, *before.vcas_, *after.vcas_, out);
    diffTables(EntityType::group, *before.groups_, *after.groups_, out);
    return out;
}

}  // namespace siann::model
