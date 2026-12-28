#pragma once

// The seam between AlsaAudioDevice and alsa-lib (m7-headless-host): one PCM stream,
// opened, configured and moved in interleaved blocks. alsaPcmIo() is alsa-lib's;
// the device tests script their own, so the stop contract, xrun recovery, the
// sample conversion and the negotiation are tested without a sound card.
//
// open() negotiates the way the device needs it: the rate asked exactly, else the
// stream's own rate (near 48 kHz) when `anyRateOnRefusal` allows it; the channels
// near the count asked; one period of the frames asked (0 for the driver's own
// size) and at least two periods in the buffer; the first sample format of float32,
// S32 and S16 (little endian) that the PCM takes. It throws DeviceError no_device
// for a PCM name nothing defines and device_open_failed for one that cannot be had.

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace siann::host {

enum class PcmDirection { playback, capture };

enum class PcmFormat { float32, s32, s16 };

// Bytes per sample in the interleaved buffers.
constexpr int pcmSampleBytes(PcmFormat format) noexcept {
    return format == PcmFormat::s16 ? 2 : 4;
}

struct PcmRequest {
    std::string name;  // the PCM's ALSA name ("default", "hw:0,0", "null")
    PcmDirection direction = PcmDirection::playback;
    std::int64_t rate = 48'000;  // 0: the stream's own rate
    bool anyRateOnRefusal = true;  // a rate refused opens at the stream's own instead
    int channels = 2;
    int periodFrames = 256;  // 0: the driver's own period size
};

// What the stream runs at, and what its configuration space allowed.
struct PcmGranted {
    std::int64_t rate = 0;
    int channels = 0;
    int periodFrames = 0;
    int bufferFrames = 0;
    PcmFormat format = PcmFormat::float32;
    std::vector<std::int64_t> rates;  // of the common rates, those the PCM takes
    std::vector<int> periodSizes;     // powers of two the PCM takes as a period
    int maxChannels = 0;
};

class PcmStream {
public:
    virtual ~PcmStream() = default;
    virtual const PcmGranted& granted() const = 0;
    // One blocking transfer of `frames` interleaved frames in granted().format: a
    // write for playback, a read for capture. Frames moved, or a negative errno
    // (-EPIPE an xrun, -ESTRPIPE a suspend, -ENODEV and -EBADFD a lost device).
    virtual long transfer(void* interleaved, long frames) = 0;
    // After -EPIPE or -ESTRPIPE: 0 when the stream runs on, else a negative errno.
    virtual int recover(int error) = 0;
};

struct PcmInfo {
    std::string name;
    std::string description;
    bool playback = true;
    bool capture = true;
};

class PcmIo {
public:
    virtual ~PcmIo() = default;
    virtual std::unique_ptr<PcmStream> open(const PcmRequest& request) = 0;
    // The PCMs the configuration names for display (alsa-lib's name hints).
    virtual std::vector<PcmInfo> list() = 0;
};

// alsa-lib.
std::shared_ptr<PcmIo> alsaPcmIo();

}  // namespace siann::host
