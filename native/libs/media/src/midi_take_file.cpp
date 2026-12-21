#include "siann/media/midi_take_file.hpp"

#include <string>
#include <string_view>
#include <system_error>

#include "siann/io/durable_file.hpp"
#include "siann/media/audio.hpp"

namespace siann::media {

namespace {

constexpr std::string_view kMagic = "SIANNMID";
constexpr std::uint32_t kVersion = 1;

void putU32(std::string& out, std::uint32_t value) {
    for (int i = 0; i < 4; ++i) {
        out.push_back(static_cast<char>((value >> (8 * i)) & 0xFF));
    }
}

void putI64(std::string& out, std::int64_t value) {
    const auto bits = static_cast<std::uint64_t>(value);
    for (int i = 0; i < 8; ++i) {
        out.push_back(static_cast<char>((bits >> (8 * i)) & 0xFF));
    }
}

std::uint8_t byteAt(std::string_view bytes, std::size_t at) {
    return static_cast<std::uint8_t>(bytes[at]);
}

std::uint32_t u32At(std::string_view bytes, std::size_t at) {
    std::uint32_t value = 0;
    for (int i = 0; i < 4; ++i) {
        value |= static_cast<std::uint32_t>(byteAt(bytes, at + static_cast<std::size_t>(i))) << (8 * i);
    }
    return value;
}

std::int64_t i64At(std::string_view bytes, std::size_t at) {
    std::uint64_t value = 0;
    for (int i = 0; i < 8; ++i) {
        value |= static_cast<std::uint64_t>(byteAt(bytes, at + static_cast<std::size_t>(i))) << (8 * i);
    }
    return static_cast<std::int64_t>(value);
}

std::string header() {
    std::string out(kMagic);
    putU32(out, kVersion);
    putU32(out, 0);
    return out;
}

}  // namespace

void createMidiTakeFile(const std::filesystem::path& file) {
    io::writeFileAtomic(file, header());
}

void appendMidiTakeRecords(const std::filesystem::path& file, std::span<const MidiTakeRecord> records) {
    std::string bytes;
    bytes.reserve(records.size() * kMidiTakeRecordBytes);
    for (const MidiTakeRecord& record : records) {
        const bool event = record.kind == MidiTakeRecordKind::event;
        bytes.push_back(static_cast<char>(record.kind));
        bytes.push_back(static_cast<char>(event ? record.status : 0));
        bytes.push_back(static_cast<char>(event ? record.data1 : 0));
        bytes.push_back(static_cast<char>(event ? record.data2 : 0));
        putU32(bytes, 0);
        putI64(bytes, record.stamp);
    }
    io::appendDurable(file, bytes);
}

MidiTakeContents readMidiTakeFile(const std::filesystem::path& file) {
    std::error_code ec;
    if (!std::filesystem::exists(file, ec)) {
        throw MediaError("not_found", "no MIDI take file " + file.string());
    }
    const std::string bytes = io::readFile(file);
    if (bytes.size() < kMidiTakeHeaderBytes || std::string_view(bytes).substr(0, kMagic.size()) != kMagic ||
        u32At(bytes, kMagic.size()) != kVersion) {
        throw MediaError("decode_failed", "not a siann.midi_take.v1 file: " + file.string());
    }
    MidiTakeContents out;
    std::size_t at = kMidiTakeHeaderBytes;
    out.records.reserve((bytes.size() - at) / kMidiTakeRecordBytes);
    for (; at + kMidiTakeRecordBytes <= bytes.size(); at += kMidiTakeRecordBytes) {
        const std::uint8_t kind = byteAt(bytes, at);
        if (kind != static_cast<std::uint8_t>(MidiTakeRecordKind::event) &&
            kind != static_cast<std::uint8_t>(MidiTakeRecordKind::position)) {
            break;  // not a record a writer made: the file ends here
        }
        MidiTakeRecord record;
        record.kind = static_cast<MidiTakeRecordKind>(kind);
        record.status = byteAt(bytes, at + 1);
        record.data1 = byteAt(bytes, at + 2);
        record.data2 = byteAt(bytes, at + 3);
        record.stamp = i64At(bytes, at + 8);
        out.records.push_back(record);
    }
    out.trimmedBytes = bytes.size() - at;
    return out;
}

MidiTakeContents repairMidiTakeFile(const std::filesystem::path& file) {
    MidiTakeContents contents = readMidiTakeFile(file);
    if (contents.trimmedBytes > 0) {
        const std::uintmax_t keep = kMidiTakeHeaderBytes + contents.records.size() * kMidiTakeRecordBytes;
        std::error_code ec;
        std::filesystem::resize_file(file, keep, ec);
        if (ec) {
            throw io::IoError(file, "cannot trim the MIDI take file (" + ec.message() + ")");
        }
        io::appendDurable(file, {});  // flushes the new length
    }
    return contents;
}

}  // namespace siann::media
