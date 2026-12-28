#pragma once

// One ALSA sequencer event as the MIDI 1.0 bytes of a channel voice message
// (m7-headless-host): note on and off, polyphonic and channel pressure, control
// change, program change and pitch bend. Other events (system, sysex, the
// announcements) are no MidiInputEvent. Pure, so it is tested without a sequencer.

#include <alsa/asoundlib.h>

#include <cstdint>
#include <optional>

#include "siann/host/interfaces.hpp"

namespace siann::host {

std::optional<MidiInputEvent> decodeSequencerEvent(const snd_seq_event_t& event, std::int64_t hostTimeNanos) noexcept;

}  // namespace siann::host
