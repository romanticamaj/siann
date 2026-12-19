#include <catch2/catch_test_macros.hpp>

#include <atomic>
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
    for (int i = 52; i < 56; ++i) {
        bytes[static_cast<std::size_t>(i)] = 0;
    }
    std::ofstream(file, std::ios::binary | std::ios::trunc).write(bytes.data(), static_cast<std::streamsize>(bytes.size()));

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
