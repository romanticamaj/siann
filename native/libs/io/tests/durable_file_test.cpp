#include <catch2/catch_test_macros.hpp>

#include <filesystem>
#include <fstream>
#include <iterator>
#include <random>
#include <string>

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#endif

#include "siann/io/durable_file.hpp"

namespace fs = std::filesystem;
using siann::io::IoError;
using siann::io::appendDurable;
using siann::io::createDirectoriesDurable;
using siann::io::readFile;
using siann::io::replaceFile;
using siann::io::writeFileAtomic;

namespace {

// A fresh directory under the system temp directory, removed at scope exit.
class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-io-test-" + std::to_string(rd()) + "-" + std::to_string(rd()));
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

}  // namespace

TEST_CASE("appendDurable creates and appends", "[io]") {
    TempDir dir;
    const fs::path file = dir.path() / "journal.ndjson";
    appendDurable(file, "one\n");
    appendDurable(file, "two\n");
    CHECK(readFile(file) == "one\ntwo\n");
}

TEST_CASE("writeFileAtomic replaces content and leaves no temp file", "[io]") {
    TempDir dir;
    const fs::path file = dir.path() / "session.json";
    writeFileAtomic(file, "first");
    writeFileAtomic(file, "second, longer content");
    CHECK(readFile(file) == "second, longer content");
    CHECK_FALSE(fs::exists(dir.path() / "session.json.tmp"));
}

TEST_CASE("Binary content round-trips unchanged", "[io]") {
    TempDir dir;
    const fs::path file = dir.path() / "blob";
    std::string bytes;
    for (int i = 0; i < 256; ++i) {
        bytes.push_back(static_cast<char>(i));
    }
    bytes += "\r\n\n\r";
    writeFileAtomic(file, bytes);
    CHECK(readFile(file) == bytes);
}

TEST_CASE("Paths with non-ASCII characters work", "[io]") {
    TempDir dir;
    const fs::path file = dir.path() / fs::path(u8"聲 song.siann") / "session.json";
    createDirectoriesDurable(file.parent_path());
    writeFileAtomic(file, "ok");
    appendDurable(file.parent_path() / "journal.ndjson", "x\n");
    CHECK(readFile(file) == "ok");
}

TEST_CASE("Reading a missing file throws IoError", "[io]") {
    TempDir dir;
    CHECK_THROWS_AS(readFile(dir.path() / "missing"), IoError);
}

// POSIX opens a directory as an ifstream and reads it as empty; Windows refuses to open
// it. Both must be an IoError, not an empty file.
TEST_CASE("Reading a directory throws IoError", "[io]") {
    TempDir dir;
    const fs::path folder = dir.path() / "folder";
    fs::create_directory(folder);
    CHECK_THROWS_AS(readFile(folder), IoError);
}

TEST_CASE("createDirectoriesDurable creates nested directories", "[io]") {
    TempDir dir;
    const fs::path nested = dir.path() / "a" / "b" / "c";
    createDirectoriesDurable(nested);
    CHECK(fs::is_directory(nested));
    CHECK_NOTHROW(createDirectoriesDurable(nested));
}

// m6b-writer-stall: an atomic replace without a flush to stable storage, for
// files that only signal (record --ready-file).
TEST_CASE("replaceFile replaces content and leaves no temp file", "[io][replace]") {
    TempDir dir;
    const fs::path file = dir.path() / "ready.json";
    replaceFile(file, "first, and longer");
    CHECK(readFile(file) == "first, and longer");
    replaceFile(file, "second");
    CHECK(readFile(file) == "second");
    CHECK_FALSE(fs::exists(dir.path() / "ready.json.tmp"));
    CHECK_THROWS_AS(replaceFile(dir.path() / "missing" / "ready.json", "x"), IoError);
}

TEST_CASE("replaceFile works while a reader holds the target open", "[io][replace]") {
    TempDir dir;
    const fs::path file = dir.path() / "ready.json";
    replaceFile(file, "old");
#if defined(_WIN32)
    // As the CLI tests' reader opens it: a reader must share delete.
    const HANDLE reader = CreateFileW(file.c_str(), GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE,
                                      nullptr, OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr);
    REQUIRE(reader != INVALID_HANDLE_VALUE);
    CHECK_NOTHROW(replaceFile(file, "new"));
    char bytes[8] = {};
    DWORD got = 0;
    CHECK(ReadFile(reader, bytes, sizeof(bytes), &got, nullptr));
    CloseHandle(reader);
    CHECK(std::string(bytes, got) == "old");  // the reader keeps the file it opened
#else
    std::ifstream reader(file, std::ios::binary);
    REQUIRE(reader);
    CHECK_NOTHROW(replaceFile(file, "new"));
    CHECK(std::string(std::istreambuf_iterator<char>(reader), {}) == "old");
#endif
    CHECK(readFile(file) == "new");
    CHECK_FALSE(fs::exists(dir.path() / "ready.json.tmp"));
}
