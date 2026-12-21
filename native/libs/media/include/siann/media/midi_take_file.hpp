#pragma once

// The event file of a MIDI take, siann.midi_take.v1 (m6b-midi-record;
// docs/schemas/midi-take-v1.md; architecture spec, "MIDI", MIDI recording): a
// 16-byte header ("SIANNMID", the version 1 as a 32-bit little-endian integer, four
// zero bytes), then records of 16 bytes, {kind, status, data1, data2, four zero
// bytes, stamp as a signed 64-bit little-endian integer}. An event record holds an
// event the take captured at its stamp; a position record the stamp the take had
// been captured up to when it was written, so every event before it is in the file
// before it.
//
// The writer appends whole records and flushes them to stable storage at each
// checkpoint; a kill can leave a torn last record, which a reader trims.

#include <cstddef>
#include <cstdint>
#include <filesystem>
#include <span>
#include <vector>

namespace siann::media {

inline constexpr std::size_t kMidiTakeHeaderBytes = 16;
inline constexpr std::size_t kMidiTakeRecordBytes = 16;

enum class MidiTakeRecordKind : std::uint8_t { event = 1, position = 2 };

struct MidiTakeRecord {
    MidiTakeRecordKind kind = MidiTakeRecordKind::event;
    std::uint8_t status = 0;
    std::uint8_t data1 = 0;
    std::uint8_t data2 = 0;
    std::int64_t stamp = 0;

    friend bool operator==(const MidiTakeRecord&, const MidiTakeRecord&) = default;
};

// What a file holds: its whole records up to the first that is torn or of no known
// kind, and the bytes after them.
struct MidiTakeContents {
    std::vector<MidiTakeRecord> records;
    std::uintmax_t trimmedBytes = 0;
};

// Creates (or truncates) `file` with the header alone, flushed to stable storage
// with its directory. Throws io::IoError.
void createMidiTakeFile(const std::filesystem::path& file);

// Appends `records` to a file createMidiTakeFile made and flushes them to stable
// storage. Throws io::IoError; a failure may leave part of a record, which a reader
// trims.
void appendMidiTakeRecords(const std::filesystem::path& file, std::span<const MidiTakeRecord> records);

// Reads a file. Throws MediaError decode_failed for a file shorter than the header
// or with another magic or version, not_found for a missing one, io::IoError.
MidiTakeContents readMidiTakeFile(const std::filesystem::path& file);

// readMidiTakeFile, then cuts the file after its whole records (when anything was
// trimmed) and flushes it. Throws what that throws.
MidiTakeContents repairMidiTakeFile(const std::filesystem::path& file);

}  // namespace siann::media
