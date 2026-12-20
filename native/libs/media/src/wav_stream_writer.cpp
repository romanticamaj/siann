#include "siann/media/wav_stream_writer.hpp"

#include <algorithm>
#include <cstdio>
#include <ctime>
#include <filesystem>
#include <string>
#include <string_view>
#include <vector>

#include "siann/media/audio.hpp"

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>

#include <io.h>
#include <share.h>
#else
#include <unistd.h>
#endif

namespace siann::media {

namespace {

// The layout of a take (architecture spec, "Recording"): where each chunk starts.
constexpr std::size_t kDs64At = 12;  // JUNK until the file is RF64
constexpr std::size_t kDs64Bytes = 28;
constexpr std::size_t kBextAt = 48;
constexpr std::size_t kBextBytes = 602;  // EBU Tech 3285, no coding history
constexpr std::size_t kTimeReferenceAt = kBextAt + 8 + 338;
constexpr std::size_t kFmtAt = 658;
constexpr std::size_t kFactAt = 682;
constexpr std::size_t kDataAt = 694;
constexpr std::size_t kHeaderBytes = 702;

// The layout of M2: RIFF, fmt, fact, data. Repaired, never written anew.
constexpr std::size_t kM2FmtAt = 12;
constexpr std::size_t kM2FactAt = 36;
constexpr std::size_t kM2DataAt = 48;
constexpr std::size_t kM2HeaderBytes = 56;

constexpr std::uint32_t kSizeInDs64 = 0xFFFF'FFFFu;

std::FILE* openFile(const std::filesystem::path& path, bool truncate) {
#if defined(_WIN32)
    // Other processes and threads may read the take while it is recorded. A new
    // one also shares writing, which the writer's own SyncHandle needs.
    return _wfsopen(path.c_str(), truncate ? L"wb+" : L"rb+", truncate ? _SH_DENYNO : _SH_DENYWR);
#else
    return std::fopen(path.c_str(), truncate ? "wb+" : "rb+");
#endif
}

void syncFile(std::FILE* file) {
    std::fflush(file);
#if defined(_WIN32)
    _commit(_fileno(file));
#else
    ::fsync(fileno(file));
#endif
}

// The handle sync() flushes the take through, apart from the writer's FILE.
class SyncHandle {
public:
    SyncHandle() = default;
    SyncHandle(const SyncHandle&) = delete;
    SyncHandle& operator=(const SyncHandle&) = delete;
    ~SyncHandle() { close(); }

#if defined(_WIN32)
    // A second open of the file, not DuplicateHandle: a duplicate shares the file
    // object, and Windows runs the operations on one file object one at a time.
    bool open(const std::filesystem::path& path, std::FILE*) {
        handle_ = CreateFileW(path.c_str(), GENERIC_WRITE, FILE_SHARE_READ | FILE_SHARE_WRITE, nullptr, OPEN_EXISTING,
                              FILE_ATTRIBUTE_NORMAL, nullptr);
        return handle_ != INVALID_HANDLE_VALUE;
    }
    bool flush() const { return FlushFileBuffers(handle_) != 0; }
    void close() {
        if (handle_ != INVALID_HANDLE_VALUE) {
            CloseHandle(handle_);
            handle_ = INVALID_HANDLE_VALUE;
        }
    }

private:
    HANDLE handle_ = INVALID_HANDLE_VALUE;
#else
    bool open(const std::filesystem::path&, std::FILE* file) {
        handle_ = ::dup(fileno(file));
        return handle_ >= 0;
    }
    bool flush() const { return ::fsync(handle_) == 0; }
    void close() {
        if (handle_ >= 0) {
            ::close(handle_);
            handle_ = -1;
        }
    }

private:
    int handle_ = -1;
#endif
};

int seekFile(std::FILE* file, std::int64_t offset, int origin) {
#if defined(_WIN32)
    return _fseeki64(file, offset, origin);  // long is 32 bits here
#else
    return fseeko(file, static_cast<off_t>(offset), origin);
#endif
}

// Little-endian integers in place.
void set(std::string& bytes, std::size_t at, std::size_t width, std::uint64_t v) {
    for (std::size_t i = 0; i < width; ++i) {
        bytes[at + i] = static_cast<char>((v >> (8 * i)) & 0xFF);
    }
}

std::uint64_t get(const std::string& bytes, std::size_t at, std::size_t width) {
    std::uint64_t v = 0;
    for (std::size_t i = width; i-- > 0;) {
        v = (v << 8) | static_cast<unsigned char>(bytes[at + i]);
    }
    return v;
}

void setChunk(std::string& bytes, std::size_t at, std::string_view id, std::size_t size) {
    bytes.replace(at, 4, id);
    set(bytes, at + 4, 4, size);
}

bool hasChunk(const std::string& bytes, std::size_t at, std::string_view id, std::size_t size) {
    return bytes.compare(at, 4, id) == 0 && get(bytes, at + 4, 4) == size;
}

// Names `frames` frames in a take's header, as RF64 when the file is past the
// limit (EBU Tech 3306) or `rf64` says so.
void setSizes(std::string& h, std::int64_t frames, int channels, std::uint64_t riffLimit, bool rf64 = false) {
    const std::uint64_t dataBytes = static_cast<std::uint64_t>(frames) * static_cast<std::uint64_t>(channels) * 4u;
    const std::uint64_t riffBytes = kHeaderBytes - 8 + dataBytes;
    if (rf64 || riffBytes > std::min(riffLimit, kRiffLimit)) {
        h.replace(0, 4, "RF64");
        setChunk(h, kDs64At, "ds64", kDs64Bytes);
        set(h, kDs64At + 8, 8, riffBytes);
        set(h, kDs64At + 16, 8, dataBytes);
        set(h, kDs64At + 24, 8, static_cast<std::uint64_t>(frames));
        set(h, kDs64At + 32, 4, 0);  // no table: no other chunk is this large
        set(h, 4, 4, kSizeInDs64);
        set(h, kFactAt + 8, 4, kSizeInDs64);
        set(h, kDataAt + 4, 4, kSizeInDs64);
        return;
    }
    set(h, 4, 4, riffBytes);
    set(h, kFactAt + 8, 4, static_cast<std::uint64_t>(frames));
    set(h, kDataAt + 4, 4, dataBytes);
}

WallTime localTime() {
    const std::time_t now = std::time(nullptr);
    std::tm t{};
#if defined(_WIN32)
    localtime_s(&t, &now);
#else
    localtime_r(&now, &t);
#endif
    return WallTime{t.tm_year + 1900, t.tm_mon + 1, t.tm_mday, t.tm_hour, t.tm_min, t.tm_sec};
}

void setDigits(std::string& bytes, std::size_t at, std::size_t width, int value) {
    for (std::size_t i = width; i-- > 0; value /= 10) {
        bytes[at + i] = static_cast<char>('0' + value % 10);
    }
}

// The header of a take of no frames.
std::string newHeader(int channels, std::int64_t sampleRate, const WallTime& made) {
    std::string h(kHeaderBytes, '\0');
    h.replace(0, 4, "RIFF");
    h.replace(8, 4, "WAVE");
    setChunk(h, kDs64At, "JUNK", kDs64Bytes);  // the place of ds64

    setChunk(h, kBextAt, "bext", kBextBytes);
    constexpr std::size_t kBody = kBextAt + 8;
    h.replace(kBody + 256, 5, "SIANN");  // Originator
    h.replace(kBody + 320, 18, "0000-00-0000:00:00");
    setDigits(h, kBody + 320, 4, made.year);
    setDigits(h, kBody + 325, 2, made.month);
    setDigits(h, kBody + 328, 2, made.day);
    setDigits(h, kBody + 330, 2, made.hour);
    setDigits(h, kBody + 333, 2, made.minute);
    setDigits(h, kBody + 336, 2, made.second);
    set(h, kBody + 346, 2, 1);  // Version

    setChunk(h, kFmtAt, "fmt ", 16);
    set(h, kFmtAt + 8, 2, 3);  // WAVE_FORMAT_IEEE_FLOAT
    set(h, kFmtAt + 10, 2, static_cast<std::uint64_t>(channels));
    set(h, kFmtAt + 12, 4, static_cast<std::uint64_t>(sampleRate));
    set(h, kFmtAt + 16, 4, static_cast<std::uint64_t>(sampleRate * channels * 4));
    set(h, kFmtAt + 20, 2, static_cast<std::uint64_t>(channels * 4));
    set(h, kFmtAt + 22, 2, 32);
    setChunk(h, kFactAt, "fact", 4);
    setChunk(h, kDataAt, "data", 0);
    setSizes(h, 0, channels, kRiffLimit);
    return h;
}

// fmt, fact and data where a take has them, as 32-bit float.
bool hasAudioChunks(const std::string& h, std::size_t fmtAt, std::size_t factAt, std::size_t dataAt) {
    return hasChunk(h, fmtAt, "fmt ", 16) && get(h, fmtAt + 8, 2) == 3 && hasChunk(h, factAt, "fact", 4) &&
           h.compare(dataAt, 4, "data") == 0;
}

bool isTakeHeader(const std::string& h) {
    return h.size() == kHeaderBytes && (h.compare(0, 4, "RIFF") == 0 || h.compare(0, 4, "RF64") == 0) &&
           h.compare(8, 4, "WAVE") == 0 &&
           (hasChunk(h, kDs64At, "JUNK", kDs64Bytes) || hasChunk(h, kDs64At, "ds64", kDs64Bytes)) &&
           hasChunk(h, kBextAt, "bext", kBextBytes) && hasAudioChunks(h, kFmtAt, kFactAt, kDataAt);
}

bool isM2Header(const std::string& h) {
    return h.size() >= kM2HeaderBytes && h.compare(0, 4, "RIFF") == 0 && h.compare(8, 4, "WAVE") == 0 &&
           hasAudioChunks(h, kM2FmtAt, kM2FactAt, kM2DataAt);
}

}  // namespace

struct WavStreamWriter::Impl {
    std::FILE* file = nullptr;
    SyncHandle syncHandle;
    int channels = 0;
    std::uint64_t riffLimit = kRiffLimit;
    std::string header;  // as last written
    std::int64_t frames = 0;
    std::vector<float> interleaved;

    void writeHeader() {
        setSizes(header, frames, channels, riffLimit);
        seekFile(file, 0, SEEK_SET);
        std::fwrite(header.data(), 1, header.size(), file);
        seekFile(file, 0, SEEK_END);
    }
};

WavStreamWriter::WavStreamWriter(const std::filesystem::path& path, int channels, std::int64_t sampleRate,
                                 Options options)
    : impl_(std::make_unique<Impl>()) {
    if (channels <= 0 || sampleRate <= 0) {
        throw MediaError("invalid_buffer", "a recording needs channels and a sample rate");
    }
    impl_->channels = channels;
    impl_->riffLimit = options.riffLimit;
    impl_->header = newHeader(channels, sampleRate, options.clock ? options.clock() : localTime());
    impl_->file = openFile(path, true);
    if (impl_->file == nullptr) {
        throw MediaError("unsupported_media", "cannot create " + path.string());
    }
    try {
        if (!impl_->syncHandle.open(path, impl_->file)) {
            throw MediaError("unsupported_media", "cannot open " + path.string() + " a second time to flush it");
        }
        checkpoint();
    } catch (...) {
        std::fclose(impl_->file);  // no destructor runs for a constructor that throws
        throw;
    }
}

WavStreamWriter::~WavStreamWriter() {
    if (impl_ && impl_->file != nullptr) {
        try {
            close();
        } catch (...) {
        }
    }
}

void WavStreamWriter::setTimeReference(std::int64_t samples) {
    set(impl_->header, kTimeReferenceAt, 8, static_cast<std::uint64_t>(std::max<std::int64_t>(samples, 0)));
    writeHeader();
}

void WavStreamWriter::append(const host::AudioBufferView& source, int frames) {
    if (impl_->file == nullptr || frames <= 0) {
        return;
    }
    const auto channels = static_cast<std::size_t>(impl_->channels);
    impl_->interleaved.resize(static_cast<std::size_t>(frames) * channels);
    for (int i = 0; i < frames; ++i) {
        for (std::size_t c = 0; c < channels; ++c) {
            impl_->interleaved[static_cast<std::size_t>(i) * channels + c] =
                static_cast<int>(c) < source.channelCount ? source.channel(static_cast<int>(c))[i] : 0.0f;
        }
    }
    std::fwrite(impl_->interleaved.data(), sizeof(float), impl_->interleaved.size(), impl_->file);
    impl_->frames += frames;
}

std::int64_t WavStreamWriter::writeHeader() {
    if (impl_->file == nullptr) {
        return impl_->frames;
    }
    impl_->writeHeader();
    // ferror also reports a write that failed in an earlier append().
    if (std::fflush(impl_->file) != 0 || std::ferror(impl_->file) != 0) {
        throw MediaError("write_failed", "the recording could not be written");
    }
    return impl_->frames;
}

void WavStreamWriter::sync() {
    if (!impl_->syncHandle.flush()) {
        throw MediaError("write_failed", "the recording could not be flushed to stable storage");
    }
}

void WavStreamWriter::checkpoint() {
    if (impl_->file == nullptr) {
        return;
    }
    writeHeader();
    sync();
}

void WavStreamWriter::close() {
    if (impl_->file == nullptr) {
        return;
    }
    // Closed whatever the last checkpoint does; its failure is still reported.
    struct Closer {
        Impl& impl;
        ~Closer() {
            impl.syncHandle.close();
            std::fclose(impl.file);
            impl.file = nullptr;
        }
    } closer{*impl_};
    checkpoint();
}

std::int64_t WavStreamWriter::frames() const noexcept {
    return impl_->frames;
}

RepairResult repairWav(const std::filesystem::path& path, std::uint64_t riffLimit) {
    std::FILE* file = openFile(path, false);
    if (file == nullptr) {
        throw MediaError("decode_failed", "cannot open " + path.string());
    }
    std::string h(kHeaderBytes, '\0');
    h.resize(std::fread(h.data(), 1, h.size(), file));
    std::fclose(file);
    const bool m2 = isM2Header(h);
    if (!m2 && !isTakeHeader(h)) {
        throw MediaError("decode_failed", "not a SIANN recording: " + path.string());
    }
    if (m2) {
        h.resize(kM2HeaderBytes);
    }
    const auto channels = static_cast<int>(get(h, (m2 ? kM2FmtAt : kFmtAt) + 10, 2));
    if (channels <= 0) {
        throw MediaError("decode_failed", "the recording header has no channels");
    }
    // The file's size says what was written; the header may lag behind it.
    const auto headerBytes = static_cast<std::int64_t>(h.size());
    const auto size = static_cast<std::int64_t>(std::filesystem::file_size(path));
    const std::int64_t frameBytes = static_cast<std::int64_t>(channels) * 4;
    const std::int64_t dataBytes = size - headerBytes;
    RepairResult result;
    result.frames = dataBytes / frameBytes;
    result.droppedBytes = dataBytes % frameBytes;
    const std::int64_t kept = result.frames * frameBytes;
    if (m2) {
        const std::int64_t riffBytes = headerBytes - 8 + kept;
        if (static_cast<std::uint64_t>(riffBytes) > kRiffLimit) {
            // M2's writer refused to pass 4 GiB, and its header has no room for ds64.
            throw MediaError("decode_failed", "a recording in the M2 layout cannot hold 4 GiB: " + path.string());
        }
        set(h, 4, 4, static_cast<std::uint64_t>(riffBytes));
        set(h, kM2FactAt + 8, 4, static_cast<std::uint64_t>(result.frames));
        set(h, kM2DataAt + 4, 4, static_cast<std::uint64_t>(kept));
    } else {
        setSizes(h, result.frames, channels, riffLimit, h.compare(0, 4, "RF64") == 0);
    }
    if (result.droppedBytes != 0) {
        std::filesystem::resize_file(path, static_cast<std::uintmax_t>(headerBytes + kept));
    }
    file = openFile(path, false);
    if (file == nullptr) {
        throw MediaError("decode_failed", "cannot reopen " + path.string());
    }
    std::fwrite(h.data(), 1, h.size(), file);
    syncFile(file);
    std::fclose(file);
    result.headerRewritten = true;
    return result;
}

}  // namespace siann::media
