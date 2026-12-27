#pragma once

// A take of a track, heard without choosing it (architecture spec, "Proposal
// audition (A/B)", take audition, decided 2026-12-27; UI redesign 3.5 (b)).
// A take is a lane of a track (Clip.lane); the take heard is chosen by muting.
// The clips are the track's audio clips whose position is in the audio domain.
// A take clip of the lane overlaps in time (start < other end and other start
// < end) a clip of the track on another lane.

#include <cstdint>
#include <string_view>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/model/document.hpp"

namespace siann::command {

// The clip.set_mute steps that choose the take on `lane` of `trackId`: every
// muted take clip of the lane unmuted, then every unmuted clip of the track on
// another lane that overlaps one of them muted, each group by start then id.
// Empty when the take is already the chosen one. Throws CommandError
// not_found for an unknown track and for a lane without a take clip.
std::vector<Command> chooseTakeCommands(const model::Document& document, std::string_view trackId, std::uint8_t lane);

// The document choosing that take would give: prepareTransaction of the steps
// above on `document` (the document itself when there are none). Nothing is
// committed. Throws as chooseTakeCommands does.
model::Document takeDocument(const model::Document& document, std::string_view trackId, std::uint8_t lane);

}  // namespace siann::command
