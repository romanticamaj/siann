#pragma once

// MIDI input through the ALSA sequencer (m7-headless-host; architecture spec,
// "MIDI", MIDI input, and "Embedded Linux"). AlsaMidiDevices lists the readable,
// subscribable ports of every other client ("<client>:<port>", stable while the
// device stays plugged in); an AlsaMidiDevice opens a client of its own with one
// input port subscribed to the source, and a thread that waits on the sequencer and
// a wake pipe. Each channel voice message reaches onInput with the steady clock's
// nanoseconds at its arrival (the clock the graph driver reads, as every MIDI device
// stamps it). close() wakes that thread and joins it, so onInput has exited when it
// returns. The thread also watches the system announce port: when the source port or
// its client goes away, the device closes itself and calls the lost handler, off
// the audio thread. Without /dev/snd/seq the list is empty and open() throws
// device_open_failed.

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "siann/host/interfaces.hpp"

namespace siann::host {

class AlsaMidiDevice final : public MidiDevice {
public:
    AlsaMidiDevice();
    ~AlsaMidiDevice() override;
    AlsaMidiDevice(const AlsaMidiDevice&) = delete;
    AlsaMidiDevice& operator=(const AlsaMidiDevice&) = delete;

    void open(const std::string& deviceId, std::function<void(const MidiInputEvent&)> onInput) override;
    void close() override;
    void setOnLost(std::function<void()> handler) override;

    struct Impl;

private:
    std::unique_ptr<Impl> impl_;
};

class AlsaMidiDevices final : public MidiDevices {
public:
    std::vector<MidiDeviceInfo> list() override;
    std::unique_ptr<MidiDevice> create(const std::string& id) override;
};

// Whether this process can open the sequencer (/dev/snd/seq).
bool alsaSequencerAvailable();

}  // namespace siann::host
