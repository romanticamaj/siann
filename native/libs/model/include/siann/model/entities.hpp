#pragma once

// M1 session entities (architecture spec, "siann-model"). Every entity is an
// immutable value with a stable ID; its JSON form is hashed with RFC 8785.

#include <climits>
#include <cstddef>
#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "siann/hash/sha256.hpp"
#include "siann/time/tempo_map.hpp"
#include "siann/time/time.hpp"

namespace siann::model {

// Integer milli-dB. kMinusInfinity is the fader minimum; it is special-cased
// before any arithmetic.
struct Gain {
    static constexpr std::int32_t kMinusInfinity = INT32_MIN;
    static constexpr std::int32_t kMinMilliDb = -144'000;
    static constexpr std::int32_t kMaxMilliDb = 24'000;

    std::int32_t milliDb = 0;

    static constexpr Gain minusInfinity() noexcept { return Gain{kMinusInfinity}; }
    constexpr bool isMinusInfinity() const noexcept { return milliDb == kMinusInfinity; }
    constexpr bool isValid() const noexcept {
        return isMinusInfinity() || (milliDb >= kMinMilliDb && milliDb <= kMaxMilliDb);
    }
    friend constexpr bool operator==(const Gain&, const Gain&) = default;
};

// Pan in [-10000, 10000]: hard left to hard right.
inline constexpr std::int32_t kPanMin = -10'000;
inline constexpr std::int32_t kPanMax = 10'000;

struct Root {
    std::string name;
    std::int64_t sampleRate = 48'000;
    std::vector<time::TempoPoint> tempo{time::TempoPoint{}};
    std::vector<std::string> trackOrder;
    // Bus ids in mixer order (m5b-engine-buses-sends). Omitted from the JSON
    // when empty, so a root without buses keeps its earlier hash.
    std::vector<std::string> busOrder;

    friend bool operator==(const Root&, const Root&) = default;
};

enum class MediaFormat { wav, flac };

struct Media {
    std::string id;
    hash::Digest contentHash{};
    std::optional<hash::Digest> originalHash;  // set when imported with conversion
    MediaFormat format = MediaFormat::wav;
    std::int32_t channels = 1;
    std::int64_t sampleRate = 48'000;
    std::int64_t frames = 0;
    // Display name, 1 to 255 UTF-8 bytes (m5b-engine-project-media: the imported
    // file's base name). Omitted from the JSON when absent, so a media entity
    // without a name keeps the hash it had before the field existed.
    std::optional<std::string> name;

    friend bool operator==(const Media&, const Media&) = default;
};

// The longest media name, in UTF-8 bytes.
inline constexpr std::size_t kMaxMediaNameBytes = 255;

// True for well-formed UTF-8 of 1 to kMaxMediaNameBytes bytes.
bool isValidMediaName(std::string_view name) noexcept;

// An audio track holds clips; an instrument track (m6b-midi-model, spec
// "siann-model", M6b MIDI in the document) holds MIDI clips and takes a midiInput
// instead of an input. Everything else is the same on both. No command changes it.
enum class TrackKind { audio, instrument };

// "audio" or "instrument".
std::string_view trackKindName(TrackKind kind) noexcept;
// The kind a name stands for; empty for any other text.
std::optional<TrackKind> trackKindFromName(std::string_view name) noexcept;

// A track's input (m5b-engine-record): an IoPort of "Channels and I/O", the
// first device input channel (0-based) and 1 or 2 channels from it. It indexes
// the input the engine has open; the document never names a device.
struct TrackInput {
    std::int32_t port = 0;
    std::int32_t channels = 1;

    friend bool operator==(const TrackInput&, const TrackInput&) = default;
};

// An instrument track's MIDI input (m6b-midi-model): an index into the engine's
// open MIDI inputs (the document never names a device) and a channel, 0 for every
// channel, else 1 to kMaxMidiChannel.
struct TrackMidiInput {
    std::int32_t port = 0;
    std::int32_t channel = 0;

    friend bool operator==(const TrackMidiInput&, const TrackMidiInput&) = default;
};

inline constexpr std::int32_t kMaxMidiChannel = 16;

// A track's monitoring mode (m5b-engine-monitoring; spec, "Recording"): off
// never passes the track's input, input always does, automatic ("auto") does
// while the transport is stopped on an armed track and while the track captures.
enum class MonitorMode { off, automatic, input };

// "off", "auto" or "input".
std::string_view monitorModeName(MonitorMode mode) noexcept;
// The mode a name stands for; empty for any other text.
std::optional<MonitorMode> monitorModeFromName(std::string_view name) noexcept;

struct Track {
    std::string id;
    std::string name;
    TrackKind kind = TrackKind::audio;
    std::int32_t channels = 2;
    Gain gain;
    std::int32_t pan = 0;
    bool mute = false;
    bool solo = false;
    // Plugin slot ids in signal order (M4). Omitted from the JSON when empty, so a
    // track without inserts keeps its M1 hash.
    std::vector<std::string> inserts;
    // Omitted from the JSON while absent, so a track without an input keeps its
    // earlier hash (m5b-engine-record).
    std::optional<TrackInput> input;
    // Omitted from the JSON while off, so a track that never monitored keeps its
    // earlier hash (m5b-engine-monitoring).
    MonitorMode monitor = MonitorMode::off;
    // Send ids in order (m5b-engine-buses-sends). Omitted from the JSON when empty.
    std::vector<std::string> sends;
    // The bus the track outputs to, or none for the master; JSON {busId},
    // omitted while the track feeds the master.
    std::optional<std::string> output;
    // Plain text, 1 to kMaxTrackNotesBytes of UTF-8 stored byte for byte
    // (m5b-engine-track-notes, UI redesign UR-17). Omitted from the JSON while
    // absent, so a track without notes keeps its earlier hash.
    std::optional<std::string> notes;
    // On an instrument track only; omitted from the JSON while absent (m6b-midi-model).
    std::optional<TrackMidiInput> midiInput;

    friend bool operator==(const Track&, const Track&) = default;
};

// The longest track notes, in UTF-8 bytes.
inline constexpr std::size_t kMaxTrackNotesBytes = 16'384;

// True for well-formed UTF-8 of 1 to kMaxTrackNotesBytes bytes whose only
// control characters are tab, LF and CR and that has no display-unsafe
// character (textFault(notes, "\t\n\r"), the rule of a plan's intent: notes are
// text, not a name).
bool isValidTrackNotes(std::string_view notes) noexcept;

// A bus (m5b-engine-buses-sends, spec "siann-model", M5b bus and send): sums the
// tracks and buses that output to it and the sends that target it, runs its
// inserts and its fader, and outputs to the master or to another bus. Always
// stereo. Ref bus:<id>.
struct Bus {
    std::string id;
    std::string name;
    std::int32_t channels = 2;
    Gain gain;
    std::int32_t pan = 0;
    bool mute = false;
    bool solo = false;
    // Plugin slot ids in signal order; omitted from the JSON when empty.
    std::vector<std::string> inserts;
    // The bus this bus outputs to, or none for the master; omitted while none.
    std::optional<std::string> output;

    friend bool operator==(const Bus&, const Bus&) = default;
};

// A send from a track to a bus (m5b-engine-buses-sends). Pre-fader taps the
// track after its inserts, post-fader after its fader. Ref send:<id>.
struct Send {
    std::string id;
    std::string trackId;
    std::string busId;
    Gain level;
    bool pre = false;
    bool enabled = true;

    friend bool operator==(const Send&, const Send&) = default;
};

// The source of a slot's sidechain (m6c-sidechain; spec "siann-model", M6c
// sidechain): exactly one of trackId or busId, JSON {trackId} or {busId}. The
// master is never a source.
struct SidechainSource {
    std::string trackId;
    std::string busId;

    // "track:<id>" or "bus:<id>".
    std::string ref() const { return trackId.empty() ? "bus:" + busId : "track:" + trackId; }

    friend bool operator==(const SidechainSource&, const SidechainSource&) = default;
};

// A plugin insert on a track or a bus (M4, spec "siann-model", M4 plugin_slot). The
// document holds the state blob's hash only; the blob lives in <bundle>/blobs.
// A slot belongs to exactly one track or bus (m5b-engine-buses-sends), or to the
// master (m6c-engine-master-channel): one of trackId, busId and master is set,
// the others empty (false) and omitted from the JSON.
struct PluginSlot {
    std::string id;
    std::string trackId;
    std::string busId;
    std::string format;  // clap, vst3, au or lv2
    std::string uid;
    std::string name;
    std::string path;  // an install hint, not part of uid
    std::optional<std::string> stateBlob;  // "sha256:<64 lowercase hex>" or none
    bool bypass = false;
    // m6c-engine-master-channel: the master owns the slot (no trackId or busId);
    // written only as true.
    bool master = false;
    // m6c-sidechain: the channel whose post-fader signal keys the slot; omitted
    // from the JSON when none, so a slot without a key keeps its hash.
    std::optional<SidechainSource> sidechain;

    friend bool operator==(const PluginSlot&, const PluginSlot&) = default;
};

// The left and right locators (m5-ui-engine-loop-click): a singleton entity with
// id "locators", audio-domain frames, 0 <= left < right <= kMaxPositionMagnitude.
// Absent from a document until first set. The M5b punch range (m5b-engine-punch-count-in) reuses it.
struct Locators {
    std::int64_t left = 0;
    std::int64_t right = 0;

    friend bool operator==(const Locators&, const Locators&) = default;
};

// The master (m5b-engine-master, UI redesign E-11): a singleton entity with id
// "master", the track gain's range and, since m6c-engine-master-channel, a mute
// and inserts. Present only while the gain is not 0 dB, it is muted or it has
// inserts, so a document whose master is at its defaults hashes as before.
struct Master {
    Gain gain;
    // m6c-engine-master-channel: written only as true, omitted while false.
    bool mute = false;
    // The master's plugin slot ids in signal order; omitted from the JSON when empty.
    std::vector<std::string> inserts{};

    friend bool operator==(const Master&, const Master&) = default;
};

// True for a master at 0 dB, unmuted and without inserts: such a master is
// absent from the document, never stored (m6c-engine-master-channel).
inline bool isDefaultMaster(const Master& master) noexcept {
    return master.gain.milliDb == 0 && !master.mute && master.inserts.empty();
}

// A clip fade's gain curve (m5b-engine-clip-fades): x for linear,
// sin(x * pi / 2) for equal power ("siann-graph and siann-engine").
enum class FadeCurve { linear, equal_power };

// One side of a clip's fades, in media frames. Length 0 is no fade; the
// document normalises its curve to linear (withClip), so operator== and the
// hash agree. Omitted from the JSON at length 0.
struct Fade {
    std::int64_t length = 0;
    FadeCurve curve = FadeCurve::linear;

    friend bool operator==(const Fade&, const Fade&) = default;
};

// "linear" or "equal_power", the JSON names of the curves.
std::string_view fadeCurveName(FadeCurve curve) noexcept;
std::optional<FadeCurve> fadeCurveFromName(std::string_view name) noexcept;

// A position marker or a cycle marker (m5b-engine-markers, UI redesign E-8): an
// entity of type marker, ref marker:<id>. A length makes it a cycle marker.
// number is 1..9999, unique among the markers of its kind; name is 0 to 255
// UTF-8 bytes; 0 <= position, and position + length <= kMaxPositionMagnitude
// with length >= 1 (invalid_marker otherwise). The name is also display-safe,
// the rule of every stored name (isDisplaySafeName; invalid_name otherwise).
struct Marker {
    std::string id;
    std::int32_t number = 1;
    std::string name;
    std::int64_t position = 0;  // audio-domain frames
    std::optional<std::int64_t> length;

    bool isCycle() const noexcept { return length.has_value(); }
    friend bool operator==(const Marker&, const Marker&) = default;
};

inline constexpr std::int32_t kMinMarkerNumber = 1;
inline constexpr std::int32_t kMaxMarkerNumber = 9999;
inline constexpr std::size_t kMaxMarkerNameBytes = 255;

// True for well-formed UTF-8 of 0 to kMaxMarkerNameBytes bytes.
bool isValidMarkerName(std::string_view name) noexcept;

// One breakpoint of an automation lane (m6a-lanes): an audio-domain frame and
// an integer in the target's unit (milli-dB with Gain::kMinusInfinity for gain
// and level, kPanMin..kPanMax for pan), so no non-integer number is hashed.
struct AutomationPoint {
    std::int64_t position = 0;
    std::int32_t value = 0;

    friend bool operator==(const AutomationPoint&, const AutomationPoint&) = default;
};

// What a lane automates: ref "track:<id>", "bus:<id>", "send:<id>" or
// "master:master", and param "gain" or "pan" (track, bus), "level" (send) or
// "gain" (master); or, since m6a-precision, ref "plugin_slot:<id>" with param
// the instance's parameter id (1 to kMaxLaneParamBytes bytes) and values 0 to
// kMaxPluginLaneValue (the normalized value in millionths). Validated by the
// document (invalid_lane_target, unknown_target).
struct AutomationTarget {
    std::string ref;
    std::string param;

    friend bool operator==(const AutomationTarget&, const AutomationTarget&) = default;
};

// An automation lane (m6a-lanes, spec "siann-model", M6a automation_lane): an
// entity of type automation_lane, ref automation_lane:<id>. Points are strictly
// increasing in position, 0 <= position <= kMaxPositionMagnitude, at most
// kMaxAutomationPoints. `read` is omitted from the JSON while true. At most one
// lane per target (lane_target_taken).
struct AutomationLane {
    std::string id;
    AutomationTarget target;
    bool read = true;
    std::vector<AutomationPoint> points;

    friend bool operator==(const AutomationLane&, const AutomationLane&) = default;
};

inline constexpr std::size_t kMaxAutomationPoints = 65'536;
// A plugin parameter lane (m6a-precision): the param's length and the value
// that stands for a normalized 1.0.
inline constexpr std::size_t kMaxLaneParamBytes = 256;
inline constexpr std::int32_t kMaxPluginLaneValue = 1'000'000;

// A clip's last take lane (m6b-clip-lane).
inline constexpr std::uint8_t kMaxClipLane = 255;

struct Clip {
    std::string id;
    std::string trackId;
    std::string mediaId;
    time::Position position;
    std::int64_t sourceStart = 0;  // media frames
    std::int64_t length = 0;       // media frames
    Gain gain;
    // m5b-engine-clip-fades: fadeIn.length + fadeOut.length <= length.
    Fade fadeIn;
    Fade fadeOut;
    // m6a-engine-clip-mute: written only as true, omitted while false.
    bool muted = false;
    // m6b-clip-lane: the take lane, 0 to kMaxClipLane, omitted while 0. Not sound.
    std::uint8_t lane = 0;

    friend bool operator==(const Clip&, const Clip&) = default;
};

// One channel voice message of a MIDI clip (m6b-midi-model), JSON ["<tick>",
// status, data1, data2]: the tick from the clip's start, a status of 0x80 to 0xEF,
// data of 0 to 127, and data2 0 for the two messages with one data byte (program
// change 0xC0, channel pressure 0xD0).
struct MidiEvent {
    std::int64_t tick = 0;
    std::uint8_t status = 0;
    std::uint8_t data1 = 0;
    std::uint8_t data2 = 0;

    friend bool operator==(const MidiEvent&, const MidiEvent&) = default;
};

// A clip of MIDI events on an instrument track (m6b-midi-model): an entity of type
// midi_clip, ref midi_clip:<id>. position >= 0, length >= 1 and position + length
// <= kMaxPositionMagnitude, in ticks. Events are in non-decreasing ticks (a chord
// shares one; events on one tick keep their order) from 0 to the length, the end
// included, at most kMaxMidiClipEvents. Whether notes are paired is not checked.
struct MidiClip {
    std::string id;
    std::string trackId;
    time::MusicTime position;
    std::int64_t length = 0;  // ticks
    std::vector<MidiEvent> events;
    // As on Clip: the take lane omitted while 0, muted written only as true.
    std::uint8_t lane = 0;
    bool muted = false;

    friend bool operator==(const MidiClip&, const MidiClip&) = default;
};

inline constexpr std::size_t kMaxMidiClipEvents = 65'536;

// A VCA (m6c-groups-vca, spec "siann-model", M6c vca and group): ref vca:<id>.
// No audio passes through it: each channel of a group that names it hears its
// own gain plus the VCA's (outside the own clamp), and is silenced while the VCA
// is muted or at minus infinity. Its gain is in the track gain's range.
struct Vca {
    std::string id;
    std::string name;
    Gain gain;
    bool mute = false;

    friend bool operator==(const Vca&, const Vca&) = default;
};

// A group (m6c-groups-vca): ref group:<id>. members are "track:<id>" and
// "bus:<id>" refs, sorted and unique, possibly none; a channel is in at most one
// group. vcaId, when set, names the VCA its channels follow.
struct Group {
    std::string id;
    std::string name;
    std::vector<std::string> members;
    std::optional<std::string> vcaId;

    friend bool operator==(const Group&, const Group&) = default;
};

// The first of a MIDI clip's own rules that it breaks, as the code validate()
// reports (invalid_clip_length, position_out_of_range, too_many_events or
// invalid_midi_events), or an empty text.
std::string_view midiClipFault(const MidiClip& clip) noexcept;

}  // namespace siann::model
