#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <random>
#include <string>
#include <thread>
#include <vector>

#include "siann/media/audio.hpp"
#include "siann/media/wav_stream_writer.hpp"

namespace fs = std::filesystem;
using siann::host::AudioBufferView;
using siann::media::MediaError;
using siann::media::WavStreamWriter;
using siann::media::repairWav;

namespace {

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-wavwriter-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

std::string readAll(const fs::path& file) {
    std::ifstream in(file, std::ios::binary);
    return std::string(std::istreambuf_iterator<char>(in), {});
}

void writeBytes(const fs::path& file, const std::string& bytes) {
    std::ofstream(file, std::ios::binary | std::ios::trunc).write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
}

// Writes `frames` stereo frames whose values encode their position.
void writeFrames(WavStreamWriter& writer, int first, int frames) {
    std::vector<float> l(static_cast<std::size_t>(frames)), r(static_cast<std::size_t>(frames));
    for (int i = 0; i < frames; ++i) {
        l[static_cast<std::size_t>(i)] = static_cast<float>(first + i) / 100'000.0f;
        r[static_cast<std::size_t>(i)] = -static_cast<float>(first + i) / 100'000.0f;
    }
    float* p[2] = {l.data(), r.data()};
    writer.append(AudioBufferView{p, 2, frames}, frames);
}

}  // namespace

TEST_CASE("Streamed recording round-trips through the WAV decoder", "[media][record]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    {
        WavStreamWriter writer(file, 2, 48'000);
        writeFrames(writer, 0, 1'000);
        writer.checkpoint();
        writeFrames(writer, 1'000, 500);
        writer.close();
        CHECK(writer.frames() == 1'500);
    }
    const auto decoded = siann::media::decodeWav(readAll(file));
    REQUIRE(decoded.info.frames == 1'500);
    CHECK(decoded.info.channels == 2);
    CHECK(decoded.info.sampleRate == 48'000);
    for (int i = 0; i < 1'500; ++i) {
        REQUIRE(decoded.samples[static_cast<std::size_t>(i * 2)] == static_cast<float>(i) / 100'000.0f);
    }
}

TEST_CASE("A checkpoint leaves a readable file even if nothing else is written", "[media][record]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    WavStreamWriter writer(file, 2, 48'000);
    writeFrames(writer, 0, 300);
    writer.checkpoint();
    // Read while the writer is still open, as recovery would after a crash.
    const auto decoded = siann::media::decodeWav(readAll(file));
    CHECK(decoded.info.frames == 300);
    writer.close();
}

TEST_CASE("Repair keeps every complete frame and drops a torn one", "[media][record]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    {
        WavStreamWriter writer(file, 2, 48'000);
        writeFrames(writer, 0, 1'000);
        writer.close();
    }
    // Simulate a crash: the header still says 0 frames and the last frame is torn.
    std::string bytes = readAll(file);
    bytes.resize(bytes.size() - 5);
    for (int i = 4; i < 8; ++i) {
        bytes[static_cast<std::size_t>(i)] = 0;
    }
    for (int i = 698; i < 702; ++i) {  // the data size
        bytes[static_cast<std::size_t>(i)] = 0;
    }
    writeBytes(file, bytes);

    const auto result = repairWav(file);
    CHECK(result.frames == 999);
    CHECK(result.droppedBytes == 3);
    const auto decoded = siann::media::decodeWav(readAll(file));
    REQUIRE(decoded.info.frames == 999);
    CHECK(decoded.samples[998 * 2] == 998.0f / 100'000.0f);
}

TEST_CASE("Repair rejects files it did not write", "[media][record]") {
    TempDir dir;
    const fs::path file = dir.path() / "other.wav";
    std::ofstream(file, std::ios::binary) << "RIFF0000WAVEnot ours at all, sorry, nothing to see here......";
    CHECK_THROWS_AS(repairWav(file), MediaError);
}

// m6b-writer-stall: the header rewrite and the flush to stable storage are
// separate, so the flush can run on another thread.
TEST_CASE("writeHeader names the appended frames for a reader without a sync", "[media][record][flush]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    WavStreamWriter writer(file, 2, 48'000);
    writeFrames(writer, 0, 300);
    CHECK(writer.writeHeader() == 300);
    CHECK(siann::media::decodeWav(readAll(file)).info.frames == 300);  // through a second handle
    writeFrames(writer, 300, 50);
    CHECK(writer.writeHeader() == 350);
    const auto decoded = siann::media::decodeWav(readAll(file));
    REQUIRE(decoded.info.frames == 350);
    CHECK(decoded.samples[349 * 2] == 349.0f / 100'000.0f);
    writer.close();
}

TEST_CASE("sync from another thread while the writer appends keeps every frame", "[media][record][flush]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    const fs::path crashed = dir.path() / "crashed.wav";
    constexpr int kChunks = 200;
    constexpr int kChunkFrames = 256;
    {
        WavStreamWriter writer(file, 2, 48'000);
        std::atomic<int> syncs{0};
        std::atomic<bool> done{false};
        std::atomic<bool> failed{false};
        std::thread flusher([&] {
            do {
                try {
                    writer.sync();
                } catch (...) {
                    failed.store(true);
                }
                syncs.fetch_add(1);
            } while (!done.load());
        });
        for (int i = 0; i < kChunks; ++i) {
            writeFrames(writer, i * kChunkFrames, kChunkFrames);
            if (i % 10 == 0) {
                writer.writeHeader();
            }
        }
        writer.writeHeader();
        done.store(true);
        flusher.join();
        CHECK(syncs.load() > 0);
        CHECK_FALSE(failed.load());
        // What a crash now would leave: the bytes on disk, the writer never closed.
        const std::string bytes = readAll(file);
        std::ofstream(crashed, std::ios::binary).write(bytes.data(), static_cast<std::streamsize>(bytes.size()));
        writer.close();
    }
    const auto result = repairWav(crashed);
    CHECK(result.frames == kChunks * kChunkFrames);
    CHECK(result.droppedBytes == 0);
    const auto decoded = siann::media::decodeWav(readAll(crashed));
    REQUIRE(decoded.info.frames == kChunks * kChunkFrames);
    for (int i = 0; i < kChunks * kChunkFrames; ++i) {
        REQUIRE(decoded.samples[static_cast<std::size_t>(i * 2)] == static_cast<float>(i) / 100'000.0f);
    }
}

// m6b-rf64: takes are BWF, and RF64 once their sizes pass the limit of a 32-bit
// field. fixtures/wav comes from scripts/create-wav-take-fixtures.js.
namespace {

constexpr std::size_t kHeader = 702;
constexpr std::size_t kBextAt = 48;
constexpr std::size_t kBextEnd = 658;
constexpr std::int64_t kFrameBytes = 8;  // stereo float
constexpr std::uint64_t kMiB = 1u << 20;

std::string fixture(const std::string& name) {
    const std::string bytes = readAll(fs::path(SIANN_FIXTURES_DIR) / "wav" / name);
    REQUIRE_FALSE(bytes.empty());
    return bytes;
}

// The fixtures' clock and, unless said otherwise, a limit of 1 MiB.
WavStreamWriter::Options takeOptions(std::uint64_t limit = kMiB) {
    WavStreamWriter::Options options;
    options.riffLimit = limit;
    options.clock = [] { return siann::media::WallTime{2026, 12, 20, 10, 11, 12}; };
    return options;
}

std::uint64_t le(const std::string& bytes, std::size_t at, std::size_t width) {
    std::uint64_t v = 0;
    for (std::size_t i = width; i-- > 0;) {
        v = (v << 8) | static_cast<unsigned char>(bytes.at(at + i));
    }
    return v;
}

// A finished take of `frames` frames, as bytes.
std::string takeBytes(const TempDir& dir, int frames, std::uint64_t limit) {
    const fs::path file = dir.path() / "made.wav";
    WavStreamWriter writer(file, 2, 48'000, takeOptions(limit));
    writer.setTimeReference(12'345);
    writeFrames(writer, 0, frames);
    writer.close();
    return readAll(file);
}

void zero(std::string& bytes, std::size_t at, std::size_t width) {
    std::fill_n(bytes.begin() + static_cast<std::ptrdiff_t>(at), width, '\0');
}

void checkFrames(const std::string& bytes, std::int64_t frames) {
    const auto decoded = siann::media::decodeWav(bytes);
    REQUIRE(decoded.info.frames == frames);
    CHECK(decoded.info.channels == 2);
    CHECK(decoded.info.sampleRate == 48'000);
    bool same = true;
    for (std::int64_t i = 0; i < frames; ++i) {
        const float v = static_cast<float>(i) / 100'000.0f;
        same = same && decoded.samples[static_cast<std::size_t>(i * 2)] == v &&
               decoded.samples[static_cast<std::size_t>(i * 2 + 1)] == -v;
    }
    CHECK(same);
}

}  // namespace

TEST_CASE("A take's header is the fixture's: RIFF below the limit, RF64 past it", "[media][record][rf64]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    WavStreamWriter writer(file, 2, 48'000, takeOptions());
    writer.setTimeReference(12'345);
    writeFrames(writer, 0, 100'000);
    writer.writeHeader();
    const std::string riff = readAll(file);
    REQUIRE(riff.size() == kHeader + 100'000 * 8);
    CHECK(riff.substr(0, kHeader) == fixture("take-header-riff.bin"));
    checkFrames(riff, 100'000);

    // Past the limit and not rewritten yet: the last valid RIFF header stands.
    writeFrames(writer, 100'000, 100'000);
    CHECK(readAll(file).substr(0, kHeader) == riff.substr(0, kHeader));

    writer.writeHeader();
    const std::string rf64 = readAll(file);
    REQUIRE(rf64.size() == kHeader + 200'000 * 8);
    CHECK(rf64.substr(0, kHeader) == fixture("take-header-rf64.bin"));
    checkFrames(rf64, 200'000);

    // Still appended to as RF64.
    writeFrames(writer, 200'000, 10);
    writer.close();
    checkFrames(readAll(file), 200'010);
}

TEST_CASE("The switch is at the byte: a RIFF size equal to the limit still fits", "[media][record][rf64]") {
    TempDir dir;
    const std::uint64_t limit = kHeader - 8 + 100 * 8;
    const std::string fits = takeBytes(dir, 100, limit);
    CHECK(fits.substr(0, 4) == "RIFF");
    CHECK(le(fits, 4, 4) == limit);
    const std::string past = takeBytes(dir, 101, limit);
    CHECK(past.substr(0, 4) == "RF64");
    CHECK(le(past, 20, 8) == limit + 8);
}

TEST_CASE("The bext time reference is in the file before the first frame", "[media][record][rf64]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    WavStreamWriter writer(file, 2, 48'000, takeOptions());
    CHECK(le(readAll(file), 56 + 338, 8) == 0);
    constexpr std::int64_t kFar = (std::int64_t{7} << 32) + 5;  // both 32-bit halves
    writer.setTimeReference(kFar);
    const std::string bytes = readAll(file);
    CHECK(bytes.size() == kHeader);
    CHECK(le(bytes, 56 + 338, 4) == 5);
    CHECK(le(bytes, 56 + 342, 4) == 7);
    CHECK(bytes.substr(56 + 256, 6) == std::string("SIANN\0", 6));
    writeFrames(writer, 0, 10);
    writer.setTimeReference(-1);  // the field is unsigned: 0 when negative
    writer.close();
    CHECK(le(readAll(file), 56 + 338, 8) == 0);
    checkFrames(readAll(file), 10);
}

TEST_CASE("Without a clock the origination date and time are the local ones", "[media][record][rf64]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    WavStreamWriter(file, 2, 48'000).close();
    const std::string stamp = readAll(file).substr(56 + 320, 18);
    INFO(stamp);
    const std::string shape = "dddd-dd-dddd:dd:dd";
    bool matches = true;
    for (std::size_t i = 0; i < shape.size(); ++i) {
        matches = matches && (shape[i] == 'd' ? stamp[i] >= '0' && stamp[i] <= '9' : stamp[i] == shape[i]);
    }
    CHECK(matches);
    CHECK(stamp.substr(0, 4) >= "2026");
}

// Each cut leaves 3 bytes of a torn frame, or ends on a frame.
TEST_CASE("Repair fixes the sizes of a take cut below the limit and keeps bext", "[media][record][rf64]") {
    TempDir dir;
    const std::string whole = takeBytes(dir, 1'000, kMiB);
    const fs::path file = dir.path() / "cut.wav";
    for (const std::size_t torn : {std::size_t{0}, std::size_t{3}}) {
        for (const bool zeroed : {false, true}) {
            CAPTURE(torn, zeroed);
            std::string cut = whole.substr(0, kHeader + 700 * 8 + torn);
            if (zeroed) {  // killed before the first checkpoint
                zero(cut, 4, 4);
                zero(cut, 690, 4);
                zero(cut, 698, 4);
            }
            writeBytes(file, cut);
            const auto result = repairWav(file);
            CHECK(result.frames == 700);
            CHECK(result.droppedBytes == static_cast<std::int64_t>(torn));
            CHECK(result.headerRewritten);
            const std::string fixed = readAll(file);
            CHECK(fixed.size() == kHeader + 700 * 8);
            CHECK(fixed == takeBytes(dir, 700, kMiB));
            checkFrames(fixed, 700);
        }
    }
}

TEST_CASE("Repair keeps an RF64 take RF64 and takes its frames from the file", "[media][record][rf64]") {
    TempDir dir;
    const std::string whole = fixture("take-small-rf64.wav");
    const fs::path file = dir.path() / "cut.wav";
    for (const std::size_t torn : {std::size_t{0}, std::size_t{5}}) {
        CAPTURE(torn);
        writeBytes(file, whole.substr(0, kHeader + 400 * 8 + torn));
        const auto result = repairWav(file);  // the default limit: far above this file
        CHECK(result.frames == 400);
        CHECK(result.droppedBytes == static_cast<std::int64_t>(torn));
        const std::string fixed = readAll(file);
        CHECK(fixed.substr(0, 4) == "RF64");
        CHECK(fixed.substr(12, 4) == "ds64");
        CHECK(le(fixed, 20, 8) == kHeader - 8 + 400 * 8);
        CHECK(le(fixed, 28, 8) == 400 * 8);
        CHECK(le(fixed, 36, 8) == 400);
        for (const std::size_t at : {std::size_t{4}, std::size_t{690}, std::size_t{698}}) {
            CHECK(le(fixed, at, 4) == 0xFFFF'FFFFu);
        }
        CHECK(fixed.substr(kBextAt, kBextEnd - kBextAt) == whole.substr(kBextAt, kBextEnd - kBextAt));
        checkFrames(fixed, 400);
    }
    // A finished file comes out as it went in.
    writeBytes(file, whole);
    CHECK(repairWav(file).frames == 480);
    CHECK(readAll(file) == whole);
}

TEST_CASE("Repair writes ds64 for a take killed past the limit before its header switched", "[media][record][rf64]") {
    TempDir dir;
    const fs::path file = dir.path() / "take.wav";
    const fs::path killed = dir.path() / "killed.wav";
    {
        WavStreamWriter writer(file, 2, 48'000, takeOptions());
        writer.setTimeReference(12'345);
        writeFrames(writer, 0, 100'000);
        writer.checkpoint();
        writeFrames(writer, 100'000, 100'001);
        writer.sync();
        writer.close();
    }
    // What the kill leaves: the RIFF header of the last checkpoint, and the
    // audio past the limit with its last frame torn.
    std::string bytes = readAll(file);
    bytes.replace(0, kHeader, fixture("take-header-riff.bin"));
    bytes.resize(bytes.size() - 1);
    writeBytes(killed, bytes);
    const auto result = repairWav(killed, kMiB);
    CHECK(result.frames == 200'000);
    CHECK(result.droppedBytes == kFrameBytes - 1);
    const std::string fixed = readAll(killed);
    CHECK(fixed.substr(0, kHeader) == fixture("take-header-rf64.bin"));
    checkFrames(fixed, 200'000);
}

TEST_CASE("Repair fixes a take in the layout of M2 and leaves it in that layout", "[media][record][rf64]") {
    TempDir dir;
    const std::string whole = fixture("take-m2-layout.wav");
    const fs::path file = dir.path() / "m2.wav";
    for (const std::size_t torn : {std::size_t{0}, std::size_t{2}}) {
        CAPTURE(torn);
        std::string cut = whole.substr(0, 56 + 333 * 8 + torn);
        zero(cut, 4, 4);
        zero(cut, 44, 4);
        zero(cut, 52, 4);
        writeBytes(file, cut);
        const auto result = repairWav(file);
        CHECK(result.frames == 333);
        CHECK(result.droppedBytes == static_cast<std::int64_t>(torn));
        const std::string fixed = readAll(file);
        CHECK(fixed.size() == 56 + 333 * 8);
        CHECK(fixed.substr(12, 4) == "fmt ");
        CHECK(le(fixed, 4, 4) == fixed.size() - 8);
        CHECK(le(fixed, 44, 4) == 333);
        CHECK(le(fixed, 52, 4) == 333 * 8);
        checkFrames(fixed, 333);
    }
    writeBytes(file, whole);
    CHECK(repairWav(file).frames == 480);
    CHECK(readAll(file) == whole);
}

TEST_CASE("Repair refuses a take cut inside its header and leaves it alone", "[media][record][rf64]") {
    TempDir dir;
    const fs::path file = dir.path() / "cut.wav";
    const auto refused = [&](const std::string& bytes) {
        writeBytes(file, bytes);
        try {
            repairWav(file);
        } catch (const MediaError& error) {
            CHECK(readAll(file) == bytes);
            return error.code() == "decode_failed";
        }
        return false;
    };
    for (const std::size_t at : {0u, 11u, 20u, 60u, 660u, 701u}) {
        CAPTURE(at);
        CHECK(refused(fixture("take-small-rf64.wav").substr(0, at)));
        CHECK(refused(fixture("take-header-riff.bin").substr(0, at)));
    }
    CHECK(refused(fixture("take-m2-layout.wav").substr(0, 55)));
    // The whole header and no audio is a take of no frames.
    writeBytes(file, fixture("take-header-riff.bin"));
    CHECK(repairWav(file).frames == 0);
}
