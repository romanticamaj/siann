#include "siann/host/alsa_midi_device.hpp"

#include <alsa/asoundlib.h>
#include <fcntl.h>
#include <poll.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <mutex>
#include <stdexcept>
#include <thread>
#include <utility>

#include "siann/host/alsa_midi_decode.hpp"

namespace siann::host {

std::optional<MidiInputEvent> decodeSequencerEvent(const snd_seq_event_t& event, std::int64_t hostTimeNanos) noexcept {
    MidiInputEvent out;
    out.hostTimeNanos = hostTimeNanos;
    const auto three = [&](std::uint8_t status, unsigned channel, unsigned data1, unsigned data2) {
        out.bytes[0] = static_cast<std::uint8_t>(status | (channel & 0x0Fu));
        out.bytes[1] = static_cast<std::uint8_t>(data1 & 0x7Fu);
        out.bytes[2] = static_cast<std::uint8_t>(data2 & 0x7Fu);
        out.length = 3;
    };
    const auto two = [&](std::uint8_t status, unsigned channel, unsigned data1) {
        out.bytes[0] = static_cast<std::uint8_t>(status | (channel & 0x0Fu));
        out.bytes[1] = static_cast<std::uint8_t>(data1 & 0x7Fu);
        out.bytes[2] = 0;
        out.length = 2;
    };
    switch (event.type) {
        case SND_SEQ_EVENT_NOTEON:
            three(0x90, event.data.note.channel, event.data.note.note, event.data.note.velocity);
            return out;
        case SND_SEQ_EVENT_NOTEOFF:
            three(0x80, event.data.note.channel, event.data.note.note, event.data.note.velocity);
            return out;
        case SND_SEQ_EVENT_KEYPRESS:
            three(0xA0, event.data.note.channel, event.data.note.note, event.data.note.velocity);
            return out;
        case SND_SEQ_EVENT_CONTROLLER:
            three(0xB0, event.data.control.channel, event.data.control.param,
                  static_cast<unsigned>(event.data.control.value));
            return out;
        case SND_SEQ_EVENT_PGMCHANGE:
            two(0xC0, event.data.control.channel, static_cast<unsigned>(event.data.control.value));
            return out;
        case SND_SEQ_EVENT_CHANPRESS:
            two(0xD0, event.data.control.channel, static_cast<unsigned>(event.data.control.value));
            return out;
        case SND_SEQ_EVENT_PITCHBEND: {
            // The sequencer's value is centred on 0 (-8192 to 8191); MIDI's on 8192.
            const int value = std::clamp(event.data.control.value + 8'192, 0, 16'383);
            three(0xE0, event.data.control.channel, static_cast<unsigned>(value) & 0x7Fu,
                  static_cast<unsigned>(value) >> 7);
            return out;
        }
        default:
            return std::nullopt;
    }
}

namespace {

std::int64_t steadyNanos() {
    return std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch())
        .count();
}

snd_seq_t* openSequencer(int mode, int flags) {
    snd_seq_t* seq = nullptr;
    if (snd_seq_open(&seq, "default", mode, flags) < 0) {
        return nullptr;
    }
    return seq;
}

}  // namespace

bool alsaSequencerAvailable() {
    snd_seq_t* seq = openSequencer(SND_SEQ_OPEN_INPUT, SND_SEQ_NONBLOCK);
    if (seq == nullptr) {
        return false;
    }
    snd_seq_close(seq);
    return true;
}

std::vector<MidiDeviceInfo> AlsaMidiDevices::list() {
    std::vector<MidiDeviceInfo> out;
    snd_seq_t* seq = openSequencer(SND_SEQ_OPEN_INPUT, SND_SEQ_NONBLOCK);
    if (seq == nullptr) {
        return out;
    }
    const int self = snd_seq_client_id(seq);
    snd_seq_client_info_t* client = nullptr;
    snd_seq_port_info_t* port = nullptr;
    snd_seq_client_info_malloc(&client);
    snd_seq_port_info_malloc(&port);
    snd_seq_client_info_set_client(client, -1);
    while (snd_seq_query_next_client(seq, client) >= 0) {
        const int id = snd_seq_client_info_get_client(client);
        if (id == SND_SEQ_CLIENT_SYSTEM || id == self) {
            continue;
        }
        snd_seq_port_info_set_client(port, id);
        snd_seq_port_info_set_port(port, -1);
        while (snd_seq_query_next_port(seq, port) >= 0) {
            const unsigned caps = snd_seq_port_info_get_capability(port);
            const unsigned wanted = SND_SEQ_PORT_CAP_READ | SND_SEQ_PORT_CAP_SUBS_READ;
            if ((caps & wanted) != wanted || (caps & SND_SEQ_PORT_CAP_NO_EXPORT) != 0) {
                continue;
            }
            MidiDeviceInfo info;
            info.id = std::to_string(id) + ":" + std::to_string(snd_seq_port_info_get_port(port));
            info.name = std::string(snd_seq_client_info_get_name(client)) + ": " + snd_seq_port_info_get_name(port);
            out.push_back(std::move(info));
        }
    }
    snd_seq_port_info_free(port);
    snd_seq_client_info_free(client);
    snd_seq_close(seq);
    return out;
}

std::unique_ptr<MidiDevice> AlsaMidiDevices::create(const std::string& id) {
    const std::vector<MidiDeviceInfo> listed = list();
    if (std::none_of(listed.begin(), listed.end(), [&](const MidiDeviceInfo& one) { return one.id == id; })) {
        throw DeviceError("not_found", "no ALSA sequencer port " + id);
    }
    return std::make_unique<AlsaMidiDevice>();
}

struct AlsaMidiDevice::Impl {
    std::mutex controlMutex;
    snd_seq_t* seq = nullptr;
    snd_seq_addr_t source{};
    int wake[2] = {-1, -1};
    std::thread thread;
    std::function<void(const MidiInputEvent&)> onInput;
    std::function<void()> onLost;
    std::atomic<bool> lost{false};

    void run() {
        const int count = snd_seq_poll_descriptors_count(seq, POLLIN);
        std::vector<pollfd> fds(static_cast<std::size_t>(count) + 1);
        snd_seq_poll_descriptors(seq, fds.data(), static_cast<unsigned>(count), POLLIN);
        fds.back() = pollfd{wake[0], POLLIN, 0};
        bool gone = false;
        while (!gone) {
            if (poll(fds.data(), fds.size(), -1) < 0 && errno != EINTR) {
                break;
            }
            if ((fds.back().revents & POLLIN) != 0) {
                break;  // close()
            }
            snd_seq_event_t* event = nullptr;
            int left = 0;
            while ((left = snd_seq_event_input(seq, &event)) >= 0 && event != nullptr) {
                const std::int64_t now = steadyNanos();
                if (event->source.client == SND_SEQ_CLIENT_SYSTEM) {
                    const snd_seq_addr_t& addr = event->data.addr;
                    if ((event->type == SND_SEQ_EVENT_PORT_EXIT && addr.client == source.client &&
                         addr.port == source.port) ||
                        (event->type == SND_SEQ_EVENT_CLIENT_EXIT && addr.client == source.client)) {
                        gone = true;
                    }
                    continue;
                }
                if (const auto decoded = decodeSequencerEvent(*event, now)) {
                    onInput(*decoded);
                }
            }
            if (left < 0 && left != -EAGAIN && left != -ENOSPC) {
                gone = true;  // the sequencer itself failed
            }
        }
        if (gone) {
            lost.store(true, std::memory_order_release);
            if (onLost) {
                onLost();
            }
        }
    }

    void shut() {
        if (thread.joinable()) {
            const char byte = 1;
            (void)!write(wake[1], &byte, 1);
            if (thread.get_id() == std::this_thread::get_id()) {
                thread.detach();  // the lost handler closing it: past the last onInput
            } else {
                thread.join();
            }
        }
        if (seq != nullptr) {
            snd_seq_close(seq);
            seq = nullptr;
        }
        for (int& fd : wake) {
            if (fd >= 0) {
                ::close(fd);
                fd = -1;
            }
        }
    }
};

AlsaMidiDevice::AlsaMidiDevice() : impl_(std::make_unique<Impl>()) {}

AlsaMidiDevice::~AlsaMidiDevice() {
    close();
}

void AlsaMidiDevice::setOnLost(std::function<void()> handler) {
    std::lock_guard lock(impl_->controlMutex);
    impl_->onLost = std::move(handler);
}

void AlsaMidiDevice::open(const std::string& deviceId, std::function<void(const MidiInputEvent&)> onInput) {
    close();
    Impl& d = *impl_;
    std::lock_guard lock(d.controlMutex);
    d.seq = openSequencer(SND_SEQ_OPEN_INPUT, SND_SEQ_NONBLOCK);
    if (d.seq == nullptr) {
        throw DeviceError("device_open_failed", "the ALSA sequencer cannot be opened (/dev/snd/seq)");
    }
    const auto fail = [&](const std::string& message) {
        snd_seq_close(d.seq);
        d.seq = nullptr;
        throw DeviceError("device_open_failed", message);
    };
    snd_seq_set_client_name(d.seq, "SIANN");
    const int port = snd_seq_create_simple_port(d.seq, "SIANN MIDI in",
                                                SND_SEQ_PORT_CAP_WRITE | SND_SEQ_PORT_CAP_SUBS_WRITE,
                                                SND_SEQ_PORT_TYPE_MIDI_GENERIC | SND_SEQ_PORT_TYPE_APPLICATION);
    if (port < 0) {
        fail("the ALSA sequencer refused an input port");
    }
    if (snd_seq_parse_address(d.seq, &d.source, deviceId.c_str()) < 0 ||
        snd_seq_connect_from(d.seq, port, d.source.client, d.source.port) < 0) {
        fail("the ALSA sequencer port " + deviceId + " cannot be subscribed");
    }
    // Port and client exits, to tell a device that goes away.
    (void)snd_seq_connect_from(d.seq, port, SND_SEQ_CLIENT_SYSTEM, SND_SEQ_PORT_SYSTEM_ANNOUNCE);
    if (pipe2(d.wake, O_CLOEXEC | O_NONBLOCK) != 0) {
        fail("no wake pipe for the MIDI input thread");
    }
    d.onInput = std::move(onInput);
    d.lost.store(false, std::memory_order_release);
    d.thread = std::thread([&d] { d.run(); });
}

void AlsaMidiDevice::close() {
    std::lock_guard lock(impl_->controlMutex);
    impl_->shut();
}

}  // namespace siann::host
