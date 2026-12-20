#pragma once

// Write-through recording to 32-bit float WAV (architecture spec, "Recording").
// The header's sizes are rewritten and the file flushed to stable storage on
// every checkpoint(), so a crash leaves a readable file up to the last
// checkpoint. repairWav() fixes a file whose writer never finished.
//
// The two halves of a checkpoint are separate (m6b-writer-stall): writeHeader()
// hands every appended frame and a header naming them to the operating system,
// sync() waits for stable storage. sync() alone may run on another thread while
// this one appends; on Windows it flushes through a file object of its own,
// because Windows serialises the operations on one file object (a duplicated
// handle included), so a flush on the writer's would hold every write up.
// Non-realtime.
//
// m6b-rf64: a take is BWF with a fixed 702-byte header (JUNK, bext, fmt, fact,
// data). The header rewrite that finds the file past the limit of a 32-bit size
// makes it RF64: JUNK becomes ds64, which holds the sizes.

#include <cstdint>
#include <filesystem>
#include <functional>
#include <memory>

#include "siann/host/buffer.hpp"

namespace siann::media {

// The largest RIFF size (the file's bytes less 8) a header names in 32 bits.
inline constexpr std::uint64_t kRiffLimit = 0xFFFF'FFFFu;

// A date and time of day, as bext writes them.
struct WallTime {
    int year = 0;
    int month = 1;
    int day = 1;
    int hour = 0;
    int minute = 0;
    int second = 0;
};

struct WavStreamOptions {
    std::uint64_t riffLimit = kRiffLimit;  // a header past it is RF64 (tests lower it)
    std::function<WallTime()> clock;       // the origination date and time; empty is the local time
};

class WavStreamWriter {
public:
    using Options = WavStreamOptions;

    // Creates (or truncates) the file and writes a header for 0 frames.
    WavStreamWriter(const std::filesystem::path& path, int channels, std::int64_t sampleRate, Options options = {});
    ~WavStreamWriter();
    WavStreamWriter(const WavStreamWriter&) = delete;
    WavStreamWriter& operator=(const WavStreamWriter&) = delete;

    // The take's timeline position in samples (bext TimeReference, 0 when
    // negative). Rewrites the header as writeHeader() does, so called before the
    // first append() the position is in the file before any audio.
    // Throws MediaError (write_failed).
    void setTimeReference(std::int64_t samples);

    // Appends planar frames (source.channelCount must equal channels).
    void append(const host::AudioBufferView& source, int frames);

    // Rewrites the header for the frames written so far and pushes it and their
    // data to the operating system, not to stable storage: another handle reads
    // them, and they survive this process. Returns the frames the header names.
    // Throws MediaError (write_failed).
    std::int64_t writeHeader();

    // Flushes what reached the operating system to stable storage. Any thread,
    // also while another one is in append() or writeHeader(); never during or
    // after close(). Covers every writeHeader() that returned before it began.
    // Throws MediaError (write_failed).
    void sync();

    // writeHeader() and sync().
    void checkpoint();

    // checkpoint() and close. Further calls are invalid.
    void close();

    std::int64_t frames() const noexcept;

private:
    struct Impl;
    std::unique_ptr<Impl> impl_;
};

struct RepairResult {
    std::int64_t frames = 0;        // complete frames kept
    std::int64_t droppedBytes = 0;  // bytes of a trailing partial frame removed
    bool headerRewritten = false;
};

// Makes a float WAV written by WavStreamWriter consistent after a crash: keeps
// every complete frame in the data chunk, drops a trailing partial frame and
// rewrites the header's sizes and nothing else (bext is kept). A file past
// riffLimit becomes RF64, and an RF64 file stays one. A take in the layout of M2
// (a 56-byte header without JUNK and bext) keeps that layout. Throws MediaError
// (decode_failed) if the file is not such a WAV.
RepairResult repairWav(const std::filesystem::path& path, std::uint64_t riffLimit = kRiffLimit);

}  // namespace siann::media
