#include "siann/io/durable_file.hpp"

#include <algorithm>
#include <cstddef>
#include <cstring>
#include <fstream>
#include <sstream>
#include <system_error>
#include <vector>

#if defined(_WIN32)
#ifndef WIN32_LEAN_AND_MEAN
#define WIN32_LEAN_AND_MEAN
#endif
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <cerrno>
#include <fcntl.h>
#include <unistd.h>
#endif

namespace siann::io {

namespace fs = std::filesystem;

IoError::IoError(const fs::path& path, const std::string& message)
    : std::runtime_error(message + ": " + path.string()), path_(path) {}

namespace {

#if defined(_WIN32)

std::string lastErrorText() {
    return "Windows error " + std::to_string(GetLastError());
}

class Handle {
public:
    explicit Handle(HANDLE h) : h_(h) {}
    ~Handle() {
        if (h_ != INVALID_HANDLE_VALUE) {
            CloseHandle(h_);
        }
    }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
    HANDLE get() const noexcept { return h_; }

private:
    HANDLE h_;
};

void writeAll(HANDLE h, std::string_view data, const fs::path& path) {
    std::size_t offset = 0;
    while (offset < data.size()) {
        const DWORD chunk = static_cast<DWORD>(std::min<std::size_t>(data.size() - offset, 1u << 30));
        DWORD written = 0;
        if (!WriteFile(h, data.data() + offset, chunk, &written, nullptr)) {
            throw IoError(path, "write failed (" + lastErrorText() + ")");
        }
        offset += written;
    }
}

void writeFile(const fs::path& path, std::string_view data, DWORD access, DWORD disposition, bool flush) {
    Handle h(CreateFileW(path.c_str(), access, FILE_SHARE_READ, nullptr, disposition, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (h.get() == INVALID_HANDLE_VALUE) {
        throw IoError(path, "open failed (" + lastErrorText() + ")");
    }
    writeAll(h.get(), data, path);
    if (flush && !FlushFileBuffers(h.get())) {
        throw IoError(path, "flush failed (" + lastErrorText() + ")");
    }
}

#else

std::string lastErrorText() {
    return std::strerror(errno);
}

class Fd {
public:
    explicit Fd(int fd) : fd_(fd) {}
    ~Fd() {
        if (fd_ >= 0) {
            ::close(fd_);
        }
    }
    Fd(const Fd&) = delete;
    Fd& operator=(const Fd&) = delete;
    int get() const noexcept { return fd_; }

private:
    int fd_;
};

void writeAll(int fd, std::string_view data, const fs::path& path) {
    std::size_t offset = 0;
    while (offset < data.size()) {
        const ssize_t written = ::write(fd, data.data() + offset, data.size() - offset);
        if (written < 0) {
            if (errno == EINTR) {
                continue;
            }
            throw IoError(path, "write failed (" + lastErrorText() + ")");
        }
        offset += static_cast<std::size_t>(written);
    }
}

void syncFd(int fd, const fs::path& path) {
#if defined(__APPLE__)
    // fsync on macOS does not flush the drive cache; F_FULLFSYNC does.
    if (::fcntl(fd, F_FULLFSYNC) == 0) {
        return;
    }
#endif
    if (::fsync(fd) != 0) {
        throw IoError(path, "fsync failed (" + lastErrorText() + ")");
    }
}

#endif

}  // namespace

std::string readFile(const fs::path& path) {
    // POSIX opens a directory as an ifstream and reads it as empty.
    std::error_code ec;
    if (fs::is_directory(path, ec)) {
        throw IoError(path, "is a directory, not a file");
    }
    std::ifstream in(path, std::ios::binary);
    if (!in) {
        throw IoError(path, "cannot open for reading");
    }
    std::ostringstream buffer;
    buffer << in.rdbuf();
    if (in.bad()) {
        throw IoError(path, "read failed");
    }
    return buffer.str();
}

void flushDirectory(const fs::path& directory) {
#if defined(_WIN32)
    (void)directory;
#else
    Fd fd(::open(directory.c_str(), O_RDONLY | O_DIRECTORY));
    if (fd.get() < 0) {
        throw IoError(directory, "cannot open directory (" + lastErrorText() + ")");
    }
    syncFd(fd.get(), directory);
#endif
}

void appendDurable(const fs::path& path, std::string_view data) {
    const bool existed = fs::exists(path);
#if defined(_WIN32)
    writeFile(path, data, FILE_APPEND_DATA, OPEN_ALWAYS, true);
#else
    Fd fd(::open(path.c_str(), O_WRONLY | O_APPEND | O_CREAT, 0644));
    if (fd.get() < 0) {
        throw IoError(path, "open failed (" + lastErrorText() + ")");
    }
    writeAll(fd.get(), data, path);
    syncFd(fd.get(), path);
#endif
    if (!existed) {
        flushDirectory(path.parent_path());
    }
}

namespace {

#if defined(_WIN32)

// Renames `from` over `to` with POSIX semantics, which also works while a reader
// that shares delete holds `to` open (MoveFileExW answers access denied then).
// False where the file system does not support it.
bool renameOver(const fs::path& from, const fs::path& to) {
    const Handle h(CreateFileW(from.c_str(), DELETE, FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE, nullptr,
                               OPEN_EXISTING, FILE_ATTRIBUTE_NORMAL, nullptr));
    if (h.get() == INVALID_HANDLE_VALUE) {
        return false;
    }
    const std::wstring target = fs::absolute(to).wstring();
    const std::size_t nameBytes = target.size() * sizeof(wchar_t);
    std::vector<std::byte> buffer(sizeof(FILE_RENAME_INFO) + nameBytes);
    auto* info = reinterpret_cast<FILE_RENAME_INFO*>(buffer.data());
    info->Flags = FILE_RENAME_FLAG_REPLACE_IF_EXISTS | FILE_RENAME_FLAG_POSIX_SEMANTICS;
    info->FileNameLength = static_cast<DWORD>(nameBytes);
    std::memcpy(info->FileName, target.data(), nameBytes);
    return SetFileInformationByHandle(h.get(), FileRenameInfoEx, info, static_cast<DWORD>(buffer.size())) != 0;
}

#endif

// Temporary file and rename; `durable` also flushes both to stable storage.
void replaceAtomically(const fs::path& path, std::string_view data, bool durable) {
    fs::path temp = path;
    temp += std::string(kTempSuffix);
#if defined(_WIN32)
    writeFile(temp, data, GENERIC_WRITE, CREATE_ALWAYS, durable);
    if (!durable && renameOver(temp, path)) {
        return;
    }
    const DWORD flags = MOVEFILE_REPLACE_EXISTING | (durable ? MOVEFILE_WRITE_THROUGH : 0u);
    if (!MoveFileExW(temp.c_str(), path.c_str(), flags)) {
        throw IoError(path, "replace failed (" + lastErrorText() + ")");
    }
#else
    {
        Fd fd(::open(temp.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0644));
        if (fd.get() < 0) {
            throw IoError(temp, "open failed (" + lastErrorText() + ")");
        }
        writeAll(fd.get(), data, temp);
        if (durable) {
            syncFd(fd.get(), temp);
        }
    }
    if (::rename(temp.c_str(), path.c_str()) != 0) {
        throw IoError(path, "rename failed (" + lastErrorText() + ")");
    }
    if (durable) {
        flushDirectory(path.parent_path());
    }
#endif
}

}  // namespace

void writeFileAtomic(const fs::path& path, std::string_view data) {
    replaceAtomically(path, data, true);
}

void replaceFile(const fs::path& path, std::string_view data) {
    replaceAtomically(path, data, false);
}

void createDirectoriesDurable(const fs::path& directory) {
    if (fs::exists(directory)) {
        return;
    }
    const fs::path parent = directory.parent_path();
    if (!parent.empty() && parent != directory) {
        createDirectoriesDurable(parent);
    }
    std::error_code ec;
    fs::create_directory(directory, ec);
    if (ec) {
        throw IoError(directory, "cannot create directory (" + ec.message() + ")");
    }
    if (!parent.empty()) {
        flushDirectory(parent);
    }
}

}  // namespace siann::io
