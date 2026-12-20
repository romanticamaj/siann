// A real take past 4 GiB (architecture spec, "Recording"; m6b-rf64). Tagged
// [.][long]: hidden, run by the long-tests workflow with siann_cli_tests "[long]".
// The Recorder is fed by hand, without pacing, so the time is the disk's and the
// copying's. Needs about 4.4 GiB free where temporary files go.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "siann/media/wav_file_reader.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/realtime/recorder.hpp"
#include "support/cli_support.hpp"

using namespace siann;
using siann::cli::test::TempDir;
namespace fs = std::filesystem;

namespace {

constexpr int kChannels = 8;  // the more channels, the fewer frames to 4 GiB
constexpr int kBlock = 4'096;
constexpr std::int64_t kFrameBytes = kChannels * 4;
// The first block boundary past the limit, and 64 MiB more.
constexpr std::int64_t kBlocks = ((std::int64_t{1} << 32) + (std::int64_t{1} << 26)) / (kBlock * kFrameBytes) + 1;
constexpr std::int64_t kTakeFrames = kBlocks * kBlock;
constexpr std::int64_t kStart = 48'000;
constexpr std::int64_t kOffset = 300;

// FakeAudioDevice's counter input: (frame mod 2^24) * 2^-24 on every channel.
float counter(std::int64_t frame) {
    return static_cast<float>(frame % (std::int64_t{1} << 24)) / static_cast<float>(std::int64_t{1} << 24);
}

struct Planar {
    std::vector<std::vector<float>> data{kChannels, std::vector<float>(kBlock)};
    std::vector<float*> pointers;
    Planar() {
        for (auto& c : data) {
            pointers.push_back(c.data());
        }
    }
    host::AudioBufferView view() { return host::AudioBufferView{pointers.data(), kChannels, kBlock}; }
};

}  // namespace

TEST_CASE("A take past 4 GiB becomes RF64, repairs and streams its last frames", "[.][long][record][rf64]") {
    TempDir dir;
    const fs::path file = siann::cli::test::u8path(dir.str("take.wav"));
    realtime::Recorder::Options options;
    options.writerThread = false;
    options.flushThread = false;
    realtime::Recorder recorder(kChannels, options);
    recorder.start(file, 48'000, {}, {}, 0, {}, kOffset);
    {
        Planar block;
        for (std::int64_t b = 0; b < kBlocks; ++b) {
            for (int i = 0; i < kBlock; ++i) {
                block.data[0][static_cast<std::size_t>(i)] = counter(b * kBlock + i);
            }
            for (std::size_t c = 1; c < kChannels; ++c) {
                std::copy(block.data[0].begin(), block.data[0].end(), block.data[c].begin());
            }
            recorder.capture(block.view(), kStart + b * kBlock, true);
            recorder.drain();
            if (recorder.captureEnded()) {
                break;  // a full disk: the checks below say so
            }
        }
    }
    const realtime::Recorder::Result result = recorder.stop();
    REQUIRE(realtime::endedByName(result.endedBy) == "stop");
    REQUIRE(result.frames == kTakeFrames);
    REQUIRE(fs::file_size(file) == static_cast<std::uintmax_t>(702 + kTakeFrames * kFrameBytes));
    {
        std::ifstream in(file, std::ios::binary);
        std::string head(16, '\0');
        in.read(head.data(), 16);
        CHECK(head.substr(0, 4) == "RF64");
        CHECK(head.substr(12, 4) == "ds64");
    }

    // Torn as a kill tears it.
    std::ofstream(file, std::ios::binary | std::ios::app).write("torn!", 5);
    const media::RepairResult repaired = media::repairWav(file);
    CHECK(repaired.frames == kTakeFrames);
    CHECK(repaired.droppedBytes == 5);

    media::WavFileReader reader(file);
    CHECK(reader.info().channels == kChannels);
    REQUIRE(reader.info().frames == kTakeFrames);
    Planar out;
    for (const std::int64_t at : {std::int64_t{0}, kTakeFrames / 2, kTakeFrames - kBlock}) {
        CAPTURE(at);
        REQUIRE(reader.read(at, out.view()) == kBlock);
        std::int64_t wrong = -1;
        for (int i = 0; i < kBlock && wrong < 0; ++i) {
            for (std::size_t c = 0; c < kChannels; ++c) {
                if (out.data[c][static_cast<std::size_t>(i)] != counter(at + i)) {
                    wrong = at + i;
                }
            }
        }
        CHECK(wrong == -1);
    }
}
