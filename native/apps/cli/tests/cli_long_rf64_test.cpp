// A real take past 4 GiB (architecture spec, "Recording"; m6b-rf64). Tagged
// [.][long]: hidden, run by the long-tests workflow with siann_cli_tests "[long]".
// The Recorder is fed by hand, without pacing, so the time is the disk's and the
// copying's. The take is a bundle's, and siann-cli recover commits it: its hash and
// its peaks in one streamed pass (m6b-commit-off-thread). Needs about 4.4 GiB free where temporary files go.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>
#include <string_view>
#include <vector>

#include "siann/command/command.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/media/peaks.hpp"
#include "siann/media/wav_file_reader.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/model/document.hpp"
#include "siann/realtime/recorder.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"
#include "siann/session/takes.hpp"
#include "support/cli_support.hpp"

using namespace siann;
using siann::cli::test::runJson;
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

TEST_CASE("A take past 4 GiB becomes RF64, repairs, streams its last frames and is committed", "[.][long][record][rf64]") {
    TempDir dir;
    const std::string bundle = dir.str("Long.siann");
    const std::string takeId = "take_long";
    fs::path file;
    {
        session::Session s = session::Session::create(siann::cli::test::u8path(bundle),
                                                      model::Document::create("Long", 48'000), "test", "t0");
        s.commit({command::Command::fromJson(
                     json::parse(R"({"op":"track.add","trackId":"trk_1","name":"Vox","channels":2})"))},
                 "test", "t1");
        session::TakeManifest manifest;
        manifest.takeId = takeId;
        manifest.trackId = "trk_1";
        manifest.channels = kChannels;
        manifest.recordOffset = kOffset;
        file = session::beginTake(s, manifest);
        session::markTakeStart(s.bundlePath(), takeId, kStart);
    }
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

    // The hash the commit must find, read here in this test's own pieces.
    hash::Sha256 sha;
    {
        std::ifstream in(file, std::ios::binary);
        std::vector<char> piece(1 << 16);
        while (in.read(piece.data(), static_cast<std::streamsize>(piece.size())), in.gcount() > 0) {
            sha.update(std::string_view(piece.data(), static_cast<std::size_t>(in.gcount())));
        }
    }
    const std::string hex = hash::toHex(sha.finish());

    const siann::cli::test::CliResult recovered = runJson({"recover", bundle, takeId});
    INFO(jcs::canonicalize(recovered.json));
    REQUIRE(recovered.exitCode == 0);
    CHECK_FALSE(fs::exists(file));
    const fs::path bundlePath = siann::cli::test::u8path(bundle);
    const fs::path committed = bundlePath / "media" / (hex + ".wav");
    REQUIRE(fs::exists(committed));
    CHECK(fs::exists(media::peaksPath(bundlePath, hex)));
    {
        const session::Session s = session::Session::open(bundlePath);
        const model::Clip* clip = s.history().head().document.clip("clp_" + takeId);
        REQUIRE(clip != nullptr);
        CHECK(clip->length == kTakeFrames);
        CHECK(clip->position == time::Position::audio(kStart - kOffset));
    }

    media::WavFileReader reader(committed);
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
