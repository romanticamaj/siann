// midiClips (m6b-midi-record; spec, "MIDI", MIDI recording, Commit and Loop
// recording): a MIDI take's events as MIDI clips, a pure function of the manifest,
// the event records, the end stamp and the tempo map.

#include <algorithm>
#include <bitset>
#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

#include "siann/session/takes.hpp"

namespace siann::session {

namespace {

constexpr std::size_t kKeys = 16 * 128;
constexpr std::uint8_t kEndVelocity = 0x40;

std::size_t keyOf(std::uint8_t status, std::uint8_t key) {
    return static_cast<std::size_t>(status & 0x0F) * 128 + (key & 0x7F);
}

bool noteOn(std::uint8_t status, std::uint8_t velocity) {
    return (status & 0xF0) == 0x90 && velocity > 0;
}

bool noteOff(std::uint8_t status, std::uint8_t velocity) {
    return (status & 0xF0) == 0x80 || ((status & 0xF0) == 0x90 && velocity == 0);
}

// All sound off, reset all controllers excepted, and the channel mode messages that
// end a channel's notes: 120, 123 to 127.
bool endsChannel(std::uint8_t status, std::uint8_t controller) {
    return (status & 0xF0) == 0xB0 && (controller == 120 || (controller >= 123 && controller <= 127));
}

// One clip being filled: its events relative to `start` (ticks) and its sounding keys.
class Part {
public:
    explicit Part(std::int64_t start) : start_(start) {}

    std::int64_t start() const { return start_; }
    std::vector<model::MidiEvent>& events() { return events_; }
    const std::bitset<kKeys>& sounding() const { return sounding_; }

    // Whether `event` fits with the note-offs every key sounding after it needs.
    bool fits(const model::MidiEvent& event) const {
        std::size_t after = sounding_.count();
        if (noteOn(event.status, event.data2) && !sounding_.test(keyOf(event.status, event.data1))) {
            ++after;
        } else if (noteOff(event.status, event.data2) && sounding_.test(keyOf(event.status, event.data1))) {
            --after;
        } else if (endsChannel(event.status, event.data1)) {
            after -= channelCount(event.status & 0x0F);
        }
        return events_.size() + 1 + after <= model::kMaxMidiClipEvents;
    }

    // Adds `event` at absolute tick `tick` by the note rules.
    void add(std::int64_t tick, const model::MidiEvent& event) {
        if (noteOff(event.status, event.data2)) {
            const std::size_t key = keyOf(event.status, event.data1);
            if (!sounding_.test(key)) {
                return;  // its note-on fell before this clip
            }
            sounding_.reset(key);
        } else if (noteOn(event.status, event.data2)) {
            sounding_.set(keyOf(event.status, event.data1));
        } else if (endsChannel(event.status, event.data1)) {
            for (std::size_t k = 0; k < 128; ++k) {
                sounding_.reset(static_cast<std::size_t>(event.status & 0x0F) * 128 + k);
            }
        }
        events_.push_back(model::MidiEvent{tick - start_, event.status, event.data1, event.data2});
    }

    // Ends every sounding key at absolute tick `tick`, lowest channel and key first.
    void endNotes(std::int64_t tick) {
        for (std::size_t key = 0; key < kKeys; ++key) {
            if (sounding_.test(key)) {
                events_.push_back(model::MidiEvent{tick - start_, static_cast<std::uint8_t>(0x80 | key / 128),
                                                   static_cast<std::uint8_t>(key % 128), kEndVelocity});
            }
        }
        sounding_.reset();
    }

private:
    std::size_t channelCount(int channel) const {
        std::size_t n = 0;
        for (std::size_t k = 0; k < 128; ++k) {
            n += sounding_.test(static_cast<std::size_t>(channel) * 128 + k) ? 1 : 0;
        }
        return n;
    }

    std::int64_t start_;
    std::vector<model::MidiEvent> events_;
    std::bitset<kKeys> sounding_;
};

// A range of the take inside one pass: [from, until) in unwrapped positions, placed
// on the timeline from `place`.
struct Segment {
    std::int64_t pass = 1;
    std::int64_t from = 0;
    std::int64_t until = 0;
    std::int64_t place = 0;
    bool complete = false;
};

struct Event {
    std::int64_t position = 0;  // unwrapped
    model::MidiEvent message;   // its tick unset
};

constexpr std::int64_t kMaxPosition = time::kMaxPositionMagnitude;

[[noreturn]] void damaged(const TakeManifest& manifest, const std::string& what) {
    throw SessionError("invalid_take", "MIDI take " + manifest.takeId + " " + what);
}

// The pass an unwrapped position lies in.
std::int64_t passOf(const TakeLoop& loop, std::int64_t position) {
    return position < loop.right ? 1 : 2 + (position - loop.right) / (loop.right - loop.left);
}

// The take's range in unwrapped positions: a loop recording's stamps run on over
// its wraps, and its start is placed in the pass the manifest names. The manifest
// and the end stamp come from files a crash or anybody may have left: every value
// is held to the timeline's range (2^42) and the passes to kMaxMidiTakePasses
// before it is used, so that no sum or product below overflows and the passes are
// bounded.
struct Range {
    std::int64_t from = 0;
    std::int64_t until = 0;
};

Range rangeOf(const TakeManifest& manifest, std::int64_t end) {
    const auto positions = [](std::int64_t value) { return value >= -kMaxPosition && value <= kMaxPosition; };
    const std::int64_t offset = manifest.recordOffset;
    if (manifest.sampleRate < time::kMinSampleRate || manifest.sampleRate > time::kMaxSampleRate) {
        damaged(manifest, "has a sample rate out of range");
    }
    if (!positions(offset) || !positions(*manifest.startPosition) || !positions(end)) {
        damaged(manifest, "has a position out of range");
    }
    Range range;
    range.from = *manifest.startPosition - offset;
    if (manifest.loop) {
        const TakeLoop& loop = *manifest.loop;
        if (loop.left < 0 || loop.right <= loop.left || loop.right > kMaxPosition || loop.pass < 1 ||
            loop.pass > kMaxMidiTakePasses) {
            damaged(manifest, "has a loop out of range");
        }
        if (loop.pass > 1) {
            // At most 2^42 + 2^16 * 2^42 + 2^44.
            range.from = loop.right + (loop.pass - 2) * (loop.right - loop.left) + (range.from - loop.left);
        }
    }
    range.from = std::max<std::int64_t>(range.from, 0);
    range.until = end - offset;
    if (range.from > kMaxPosition || range.until > kMaxPosition) {
        damaged(manifest, "has a position out of range");
    }
    if (manifest.loop && range.until > range.from) {
        const TakeLoop& loop = *manifest.loop;
        const std::int64_t last = passOf(loop, range.until - 1);
        if (last > kMaxMidiTakePasses || loop.pass + (last - passOf(loop, range.from)) > kMaxMidiTakePasses) {
            damaged(manifest, "has more than " + std::to_string(kMaxMidiTakePasses) + " passes");
        }
    }
    return range;
}

}  // namespace

void checkMidiTake(const TakeManifest& manifest, std::int64_t end) {
    if (manifest.startPosition) {
        rangeOf(manifest, end);
    }
}

std::vector<MidiTakeClip> midiClips(const TakeManifest& manifest, const std::vector<media::MidiTakeRecord>& records,
                                    std::int64_t end, const time::TempoMap& tempo) {
    std::vector<MidiTakeClip> clips;
    if (!manifest.startPosition) {
        return clips;
    }
    const std::int64_t offset = manifest.recordOffset;
    const auto tick = [&](std::int64_t sample) {
        return tempo.toMusic(time::AudioTime{std::max<std::int64_t>(sample, 0)}, manifest.sampleRate).ticks;
    };

    const auto [from, until] = rangeOf(manifest, end);  // checked: invalid_take

    std::vector<Event> events;
    for (const media::MidiTakeRecord& record : records) {
        // A stamp is any 64-bit value: compared before the offset is taken off it.
        if (record.kind != media::MidiTakeRecordKind::event || record.stamp < offset + from ||
            record.stamp >= offset + until) {
            continue;
        }
        events.push_back(
            Event{record.stamp - offset, model::MidiEvent{0, record.status, record.data1, record.data2}});
    }
    if (events.empty()) {
        return clips;
    }
    std::stable_sort(events.begin(), events.end(),
                     [](const Event& a, const Event& b) { return a.position < b.position; });

    // The take's passes (one without a loop).
    std::vector<Segment> segments;
    if (!manifest.loop) {
        segments.push_back(Segment{1, from, until, from, false});
    } else {
        const TakeLoop& loop = *manifest.loop;
        const std::int64_t length = loop.right - loop.left;
        std::int64_t at = from;
        // rangeOf bounds the passes: at most kMaxMidiTakePasses segments.
        segments.reserve(static_cast<std::size_t>(passOf(loop, until - 1) - passOf(loop, from) + 1));
        while (at < until) {
            const std::int64_t pass = passOf(loop, at);
            const std::int64_t passEnd = pass == 1 ? loop.right : loop.right + (pass - 1) * length;
            const std::int64_t place = pass == 1 ? at : loop.left + (at - loop.right) % length;
            const std::int64_t stop = std::min(passEnd, until);
            segments.push_back(Segment{pass, at, stop, place, stop == passEnd});
            at = stop;
        }
    }

    // The heard pass: the last complete one, else the last.
    std::int64_t heard = 0;
    for (const Segment& segment : segments) {
        if (segment.complete) {
            heard = std::max(heard, segment.pass);
        }
    }
    if (heard == 0 && !segments.empty()) {
        heard = segments.back().pass;
    }

    const std::string base = "mclp_" + manifest.takeId;
    std::size_t next = 0;  // the first event not yet placed
    for (std::size_t n = 0; n < segments.size(); ++n) {
        const Segment& segment = segments[n];
        const std::int64_t first = tick(segment.place);
        const std::int64_t last = tick(segment.place + (segment.until - segment.from));
        if (last > kMaxPosition) {
            damaged(manifest, "ends past the timeline");  // more ticks than a MIDI clip may reach
        }
        const std::string id = n == 0 ? base : base + "_" + std::to_string(n + 1);
        const auto finish = [&](Part& part, std::int64_t endTick, int k) {
            part.endNotes(endTick);
            if (endTick - part.start() < 1) {
                return;  // shorter than a tick
            }
            MidiTakeClip clip;
            clip.clipId = k == 1 ? id : id + "_p" + std::to_string(k);
            clip.pass = (manifest.loop ? manifest.loop->pass : 1) + static_cast<std::int64_t>(n);
            clip.position = part.start();
            clip.length = endTick - part.start();
            clip.lane = manifest.loop ? static_cast<int>(std::min<std::int64_t>(clip.pass - 1, model::kMaxClipLane)) : 0;
            clip.complete = segment.complete;
            clip.muted = manifest.loop.has_value() && segment.pass != heard;
            clip.events = std::move(part.events());
            clips.push_back(std::move(clip));
        };
        Part part(first);
        int k = 1;
        for (; next < events.size() && events[next].position < segment.until; ++next) {
            const Event& event = events[next];
            const std::int64_t at = std::clamp(tick(segment.place + (event.position - segment.from)), first, last);
            if (!part.fits(event.message) && at > part.start()) {
                finish(part, at, k++);
                part = Part(at);  // a note held over the cut ends there
            }
            if (part.fits(event.message)) {
                part.add(at, event.message);
            }
        }
        finish(part, last, k);
    }
    return clips;
}

}  // namespace siann::session
