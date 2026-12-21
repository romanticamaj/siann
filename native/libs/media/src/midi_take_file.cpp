#include "siann/media/midi_take_file.hpp"

namespace siann::media {

void createMidiTakeFile(const std::filesystem::path&) {}

void appendMidiTakeRecords(const std::filesystem::path&, std::span<const MidiTakeRecord>) {}

MidiTakeContents readMidiTakeFile(const std::filesystem::path&) {
    return {};
}

MidiTakeContents repairMidiTakeFile(const std::filesystem::path&) {
    return {};
}

}  // namespace siann::media
