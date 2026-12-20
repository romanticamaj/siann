#pragma once

// MIDI channel voice messages in a block's event list (BlockEventKind::midi), and
// the set of keys that are down (architecture spec, "MIDI", MIDI playback;
// m6b-midi-graph). Fixed size, header-only, no lock and no allocation: whoever
// processes the block owns the set.

#include <array>
#include <bit>
#include <cstdint>

#include "siann/host/buffer.hpp"

namespace siann::host {

constexpr BlockEvent midiEvent(int sampleOffset, std::uint8_t status, std::uint8_t data1, std::uint8_t data2) noexcept {
    return BlockEvent{sampleOffset, BlockEventKind::midi,
                      static_cast<std::uint32_t>(status) | static_cast<std::uint32_t>(data1) << 8 |
                          static_cast<std::uint32_t>(data2) << 16,
                      0, 0.0};
}

constexpr std::uint8_t midiStatus(const BlockEvent& event) noexcept { return static_cast<std::uint8_t>(event.data0); }
constexpr std::uint8_t midiData1(const BlockEvent& event) noexcept { return static_cast<std::uint8_t>(event.data0 >> 8); }
constexpr std::uint8_t midiData2(const BlockEvent& event) noexcept { return static_cast<std::uint8_t>(event.data0 >> 16); }

// A note-on of velocity 0 is a note-off.
constexpr bool isNoteOn(std::uint8_t status, std::uint8_t data2) noexcept {
    return (status & 0xF0) == 0x90 && data2 > 0;
}
constexpr bool isNoteOff(std::uint8_t status, std::uint8_t data2) noexcept {
    return (status & 0xF0) == 0x80 || ((status & 0xF0) == 0x90 && data2 == 0);
}

// A key of a channel as one number, 0 to HeldNotes::kKeys - 1.
constexpr std::uint32_t noteKey(std::uint8_t status, std::uint8_t data1) noexcept {
    return static_cast<std::uint32_t>(status & 0x0F) * 128u + (data1 & 0x7Fu);
}

// One bit per channel and key: down or not, however many note-ons it had.
class HeldNotes {
public:
    static constexpr std::uint32_t kKeys = 16 * 128;

    bool held(std::uint32_t key) const noexcept { return (bits_[key / 64] >> (key % 64) & 1u) != 0; }
    std::uint32_t count() const noexcept { return count_; }
    bool any() const noexcept { return count_ != 0; }

    void press(std::uint32_t key) noexcept {
        if (!held(key)) {
            bits_[key / 64] |= std::uint64_t{1} << (key % 64);
            ++count_;
        }
    }
    void release(std::uint32_t key) noexcept {
        if (held(key)) {
            bits_[key / 64] &= ~(std::uint64_t{1} << (key % 64));
            --count_;
        }
    }

    // Releases up to `limit` held keys, lowest channel and key first, and hands
    // each one's note-off at `sampleOffset` to `emit`.
    template <typename Emit>
    void releaseAll(int sampleOffset, std::uint32_t limit, Emit&& emit) noexcept {
        for (std::uint32_t word = 0; word < bits_.size() && count_ > 0 && limit > 0; ++word) {
            while (bits_[word] != 0 && limit > 0) {
                const std::uint32_t key = word * 64 + static_cast<std::uint32_t>(std::countr_zero(bits_[word]));
                release(key);
                --limit;
                emit(midiEvent(sampleOffset, static_cast<std::uint8_t>(0x80u | key / 128), static_cast<std::uint8_t>(key % 128),
                               0));
            }
        }
    }

    // The same for every held key of `channel` (0 to 15).
    template <typename Emit>
    void releaseChannel(std::uint32_t channel, int sampleOffset, Emit&& emit) noexcept {
        for (std::uint32_t key = channel * 128; key < (channel + 1) * 128 && count_ > 0; ++key) {
            if (held(key)) {
                release(key);
                emit(midiEvent(sampleOffset, static_cast<std::uint8_t>(0x80u | channel), static_cast<std::uint8_t>(key % 128),
                               0));
            }
        }
    }

private:
    std::array<std::uint64_t, kKeys / 64> bits_{};
    std::uint32_t count_ = 0;
};

// A host adapter's: the keys `events` end, in a block its plugin is held out of. The
// next processed block sends their note-offs first (interfaces.hpp, process()).
inline void oweNoteOffs(HeldNotes& owed, EventList events) noexcept {
    for (const BlockEvent& event : events) {
        if (event.kind == BlockEventKind::midi && isNoteOff(midiStatus(event), midiData2(event))) {
            owed.press(noteKey(midiStatus(event), midiData1(event)));
        }
    }
}

}  // namespace siann::host
