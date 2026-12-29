#include "siann/engine_app/engine.hpp"

#include <atomic>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstdlib>
#include <ctime>
#include <exception>
#include <filesystem>
#include <functional>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "device.hpp"
#include "launch_error.hpp"
#include "main_thread.hpp"
#include "siann/engine_app/engine_host.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/host/fake_audio_device.hpp"
#include "siann/host/fake_callback_clock.hpp"
#include "siann/host/fake_midi_device.hpp"
#include "siann/media/wav_stream_writer.hpp"
#include "siann/model/document.hpp"
#include "siann/protocol/about.hpp"
#include "siann/protocol/ix_transport.hpp"
#include "siann/protocol/protocol_server.hpp"
#include "siann/realtime/recorder.hpp"
#include "siann/session/journal.hpp"
#include "siann/session/session.hpp"

#if defined(_WIN32)
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <stdlib.h>
#include <windows.h>
#else
#include <unistd.h>
#endif

namespace siann::engine_app {

namespace fs = std::filesystem;
using json::Object;
using json::Value;

namespace {

constexpr const char* kFakeDevice = "fake";

// --test-device-list (m5c-ui-status-first-run; spec, "Process model"): a JSON array
// of {id, name, type, inputChannels, outputChannels, isDefault, isDefaultInput,
// separateInputOutput}, id a non-empty string, the counts non-negative integers
// or null. Throws std::runtime_error saying what is wrong.
std::vector<protocol::DeviceDescription> readDeviceList(const fs::path& file) {
    const Value parsed = json::parse(io::readFile(file));
    if (parsed.kind() != Value::Kind::array) {
        throw std::runtime_error("must be a JSON array of devices");
    }
    std::vector<protocol::DeviceDescription> listed;
    for (const Value& item : parsed.asArray()) {
        const Value* id = item.kind() == Value::Kind::object ? item.find("id") : nullptr;
        if (id == nullptr || id->kind() != Value::Kind::string || id->asString().empty()) {
            throw std::runtime_error("has a device without an id");
        }
        protocol::DeviceDescription one;
        one.id = id->asString();
        const auto text = [&](const char* key, const std::string& otherwise) {
            const Value* member = item.find(key);
            if (member == nullptr || member->kind() == Value::Kind::null) return otherwise;
            if (member->kind() != Value::Kind::string) throw std::runtime_error(std::string("has a ") + key + " that is not a string");
            return member->asString();
        };
        const auto flag = [&](const char* key) {
            const Value* member = item.find(key);
            if (member == nullptr || member->kind() == Value::Kind::null) return false;
            if (member->kind() != Value::Kind::boolean) throw std::runtime_error(std::string("has a ") + key + " that is not a bool");
            return member->asBool();
        };
        const auto count = [&](const char* key) -> std::optional<int> {
            const Value* member = item.find(key);
            if (member == nullptr || member->kind() == Value::Kind::null) return std::nullopt;
            if (member->kind() != Value::Kind::number || !(member->asNumber() >= 0 && member->asNumber() <= 1'024) ||
                member->asNumber() != static_cast<double>(static_cast<int>(member->asNumber()))) {
                throw std::runtime_error(std::string("has a ") + key + " that is not an integer from 0 to 1024");
            }
            return static_cast<int>(member->asNumber());
        };
        one.name = text("name", one.id);
        one.type = text("type", "");
        one.inputChannels = count("inputChannels");
        one.outputChannels = count("outputChannels");
        one.isDefault = flag("isDefault");
        one.isDefaultInput = flag("isDefaultInput");
        one.separateInputOutput = flag("separateInputOutput");
        listed.push_back(std::move(one));
    }
    return listed;
}

// The list of --test-device-list as the engine serves it. All of it runs on the main
// thread: engine.devices, engine.select_device and the tick, which polls the file's
// size and write time and, when either changed and the file reads, takes the new
// list and reports it as a device list notification (the watch's onChange).
class TestDeviceList {
public:
    TestDeviceList(fs::path file, std::vector<protocol::DeviceDescription> initial)
        : file_(std::move(file)), listed_(std::move(initial)), stamp_(stampOf(file_)) {}

    const std::vector<protocol::DeviceDescription>& listed() const { return listed_; }

    void watch(std::function<void()> onChange) { onChange_ = std::move(onChange); }

    void poll() {
        const Stamp now = stampOf(file_);
        if (now == stamp_) {
            return;
        }
        try {
            listed_ = readDeviceList(file_);
        } catch (const std::exception&) {
            return;  // half written: read again at the next tick
        }
        stamp_ = now;
        if (onChange_) {
            onChange_();
        }
    }

private:
    struct Stamp {
        std::uintmax_t size = 0;
        fs::file_time_type written{};
        bool operator==(const Stamp&) const = default;
    };

    static Stamp stampOf(const fs::path& file) {
        std::error_code sizeError;
        std::error_code timeError;
        Stamp stamp{fs::file_size(file, sizeError), fs::last_write_time(file, timeError)};
        return sizeError || timeError ? Stamp{} : stamp;
    }

    fs::path file_;
    std::vector<protocol::DeviceDescription> listed_;
    Stamp stamp_;
    std::function<void()> onChange_;
};

// The host's watch of the test list: notifies while it lives.
class TestDeviceListWatch final : public DeviceListWatch {
public:
    TestDeviceListWatch(std::shared_ptr<TestDeviceList> list, std::function<void()> onChange) : list_(std::move(list)) {
        list_->watch(std::move(onChange));
    }
    ~TestDeviceListWatch() override { list_->watch(nullptr); }

private:
    std::shared_ptr<TestDeviceList> list_;
};

struct Options {
    fs::path session;
    std::string host = "127.0.0.1";
    std::uint16_t port = 0;
    bool mcpTrusted = false;
    std::uintptr_t ownerWindow = 0;
    std::optional<std::string> device;
    bool fakeMidi = false;  // --midi-device fake; system otherwise
    std::optional<std::int64_t> fakeCallbackNanos;
    std::optional<int> fakeOpenFailures;
    std::optional<int> fakeOutputs;  // --fake-outputs (m5c-engine-io); 2 without it
    std::optional<DeviceBackoff> deviceBackoff;
    std::vector<std::string> pluginDirs;  // UTF-8, absolute
    fs::path pluginRegistry;
    // Test-only: serve with no stop flag (spec, "Process model"; m5-shell-hardening).
    bool testWedge = false;
    // Test-only (m6b-overflow-continue; spec, "Recording"): each capture ring's
    // frames, and how long the writer of the first take sleeps, once.
    std::optional<std::int64_t> recordRingFrames;
    std::optional<std::int64_t> testWriterStallMillis;
    // --test-hold-commit: ended recordings are prepared only once this file exists.
    std::optional<fs::path> testHoldCommit;
    // --test-midi-script (m6b-midi-record): what the fake MIDI input plays from its
    // open, each message that many nanoseconds after it.
    std::optional<fs::path> testMidiScript;
    std::vector<host::MidiInputEvent> midiScript;  // hostTimeNanos: from the open
    // --test-device-list (m5c-ui-status-first-run): engine.devices lists the file's
    // devices in place of the build's, and each opens the fake device.
    std::optional<fs::path> testDeviceListFile;
    std::shared_ptr<TestDeviceList> testDeviceList;
    // LAN mode (m7-lan-mode; docs/schemas/protocol-lan-v0.md, Opt-in).
    bool lan = false;
    std::optional<fs::path> lanState;
    std::optional<std::string> lanHost;
    std::optional<std::uint16_t> lanPort;
    std::optional<fs::path> uiDir;
    bool lanForgetClients = false;
};

// A port option: an integer from 0 to 65535.
std::uint16_t parsePort(const std::string& option, const std::string& text) {
    std::size_t used = 0;
    unsigned long parsed = 0;
    try {
        parsed = std::stoul(text, &used);
    } catch (const std::exception&) {
        used = 0;
    }
    if (used == 0 || used != text.size() || parsed > 65535 || text.front() == '-' || text.front() == '+') {
        throw LaunchError("usage", option + " must be an integer from 0 to 65535");
    }
    return static_cast<std::uint16_t>(parsed);
}

// A path's components as the platform's file systems compare names: ASCII case
// folded on Windows and macOS (as model::pluginPathRefusal compares them), as
// written elsewhere. Empty names (a trailing separator) are left out.
std::vector<fs::path::string_type> comparableParts(const fs::path& path) {
    std::vector<fs::path::string_type> out;
    for (const fs::path& part : path) {
        fs::path::string_type name = part.native();
        if (name.empty()) {
            continue;
        }
#if defined(_WIN32) || defined(__APPLE__)
        for (auto& c : name) {
            if (c >= 'A' && c <= 'Z') {
                c = static_cast<fs::path::value_type>(c - 'A' + 'a');
            }
#if defined(_WIN32)
            if (c == L'/') {
                c = L'\\';
            }
#endif
        }
#endif
        out.push_back(std::move(name));
    }
    return out;
}

// `inner` resolved, when it is neither `outer` nor inside it; nullopt when it
// is, and when that cannot be ruled out: the check fails closed. Both paths are
// resolved first (links followed, "..", case where the file system folds it),
// so a path that only looks different is caught:
//   - a link in `inner` that has no target resolves to nothing now and to
//     anywhere later: refused;
//   - ".." after a name that does not exist: refused. weakly_canonical resolves
//     links only up to the first missing name and folds the rest by text, so
//     "missing/../link/x" would be checked as one path and used as another;
//   - the resolved components of `outer` are a prefix of `inner`'s;
//   - an existing parent of `inner` is the same directory as `outer`
//     (fs::equivalent: another name the comparison of names cannot see).
// Any file system error refuses. The caller uses the returned path, so the
// path that was checked is the path that is used.
std::optional<fs::path> resolvedOutside(const fs::path& inner, const fs::path& outer) {
    std::error_code ec;
    const fs::path innerAbsolute = fs::absolute(inner, ec);
    if (ec || innerAbsolute.empty()) {
        return std::nullopt;
    }
    const fs::path outerAbsolute = fs::absolute(outer, ec);
    if (ec || outerAbsolute.empty()) {
        return std::nullopt;
    }
    // Each prefix of the path as written (fs::absolute folds ".." by text on
    // Windows): one that is there as a link (or a junction) and leads nowhere
    // cannot be resolved.
    fs::path prefix;
    bool missing = false;
    for (const fs::path& part : inner) {
        if (missing) {
            if (part == "..") {
                return std::nullopt;
            }
            continue;
        }
        prefix /= part;
        const fs::file_status own = fs::symlink_status(prefix, ec);
        if (own.type() == fs::file_type::not_found) {
            missing = true;  // nothing from here on exists yet
            if (part == "..") {
                return std::nullopt;
            }
            continue;
        }
        if (ec) {
            return std::nullopt;
        }
        const bool reached = fs::exists(prefix, ec);
        if (ec || !reached) {
            return std::nullopt;
        }
    }
    const fs::path a = fs::weakly_canonical(innerAbsolute, ec);
    if (ec || a.empty()) {
        return std::nullopt;
    }
    const fs::path b = fs::weakly_canonical(outerAbsolute, ec);
    if (ec || b.empty()) {
        return std::nullopt;
    }
    const auto innerParts = comparableParts(a.lexically_normal());
    const auto outerParts = comparableParts(b.lexically_normal());
    if (outerParts.empty() || (innerParts.size() >= outerParts.size() &&
                               std::equal(outerParts.begin(), outerParts.end(), innerParts.begin()))) {
        return std::nullopt;
    }
    const bool outerExists = fs::exists(b, ec);
    if (ec) {
        return std::nullopt;
    }
    if (outerExists) {
        for (fs::path parent = a;; parent = parent.parent_path()) {
            const bool exists = fs::exists(parent, ec);
            if (ec) {
                return std::nullopt;
            }
            if (exists) {
                const bool same = fs::equivalent(parent, b, ec);
                if (ec || same) {
                    return std::nullopt;
                }
            }
            if (!parent.has_relative_path() || parent == parent.parent_path()) {
                break;
            }
        }
    }
    return a;
}

constexpr const char* kLanStateInBundle =
    "--lan-state must not be inside the session bundle (both paths are resolved first; one that cannot be "
    "resolved is refused)";

// --test-midi-script: a JSON list of {nanos, bytes}, nanos a non-negative integer
// (or its decimal string) in non-decreasing order, bytes one to three of 0..255.
std::vector<host::MidiInputEvent> readMidiScript(const fs::path& file) {
    const auto refuse = [](const std::string& why) {
        throw LaunchError("usage", "--test-midi-script " + why);
    };
    Value parsed;
    try {
        parsed = json::parse(io::readFile(file));
    } catch (const std::exception& error) {
        refuse(std::string("cannot be read as JSON: ") + error.what());
    }
    if (parsed.kind() != Value::Kind::array) {
        refuse("must be a list of {nanos, bytes}");
    }
    std::vector<host::MidiInputEvent> events;
    std::int64_t last = 0;
    for (const Value& item : parsed.asArray()) {
        const Value* nanos = item.find("nanos");
        const Value* bytes = item.find("bytes");
        if (nanos == nullptr || bytes == nullptr || bytes->kind() != Value::Kind::array ||
            bytes->asArray().empty() || bytes->asArray().size() > 3) {
            refuse("must be a list of {nanos, bytes} with one to three bytes");
        }
        host::MidiInputEvent event;
        if (nanos->kind() == Value::Kind::string) {
            const std::string& text = nanos->asString();
            const auto [end, error] = std::from_chars(text.data(), text.data() + text.size(), event.hostTimeNanos);
            if (error != std::errc() || end != text.data() + text.size()) {
                refuse("has a nanos that is not an integer");
            }
        } else if (nanos->kind() == Value::Kind::number && nanos->asNumber() >= 0 && nanos->asNumber() <= 9e15 &&
                   nanos->asNumber() == static_cast<double>(static_cast<std::int64_t>(nanos->asNumber()))) {
            event.hostTimeNanos = static_cast<std::int64_t>(nanos->asNumber());
        } else {
            refuse("has a nanos that is not an integer");
        }
        if (event.hostTimeNanos < last) {
            refuse("must have non-negative nanos in non-decreasing order");
        }
        last = event.hostTimeNanos;
        for (const Value& byte : bytes->asArray()) {
            if (byte.kind() != Value::Kind::number || !(byte.asNumber() >= 0 && byte.asNumber() <= 255) ||
                byte.asNumber() != static_cast<double>(static_cast<int>(byte.asNumber()))) {
                refuse("has a byte that is not an integer from 0 to 255");
            }
            event.bytes[event.length++] = static_cast<std::uint8_t>(byte.asNumber());
        }
        events.push_back(event);
    }
    return events;
}

// The fake MIDI input of --test-midi-script: from its open, a thread delivers each
// message of the script at its time on the steady clock the graph driver reads.
class ScriptedMidiDevice final : public host::MidiDevice {
public:
    explicit ScriptedMidiDevice(std::shared_ptr<const std::vector<host::MidiInputEvent>> script)
        : script_(std::move(script)) {}
    ~ScriptedMidiDevice() override { close(); }

    void open(const std::string&, std::function<void(const host::MidiInputEvent&)> onInput) override {
        close();
        stopping_ = false;
        thread_ = std::thread([this, onInput = std::move(onInput)] {
            const auto opened = std::chrono::steady_clock::now();
            const std::int64_t base =
                std::chrono::duration_cast<std::chrono::nanoseconds>(opened.time_since_epoch()).count();
            std::unique_lock lock(mutex_);
            for (const host::MidiInputEvent& scripted : *script_) {
                if (changed_.wait_until(lock, opened + std::chrono::nanoseconds(scripted.hostTimeNanos),
                                        [this] { return stopping_; })) {
                    return;
                }
                host::MidiInputEvent event = scripted;
                event.hostTimeNanos = base + scripted.hostTimeNanos;
                onInput(event);
            }
        });
    }
    void close() override {
        {
            std::lock_guard lock(mutex_);
            stopping_ = true;
        }
        changed_.notify_all();
        if (thread_.joinable()) {
            thread_.join();
        }
    }
    void setOnLost(std::function<void()>) override {}  // never lost

private:
    std::shared_ptr<const std::vector<host::MidiInputEvent>> script_;
    std::mutex mutex_;
    std::condition_variable changed_;
    bool stopping_ = false;
    std::thread thread_;
};

class ScriptedMidiDevices final : public host::MidiDevices {
public:
    explicit ScriptedMidiDevices(std::vector<host::MidiInputEvent> script)
        : script_(std::make_shared<const std::vector<host::MidiInputEvent>>(std::move(script))) {}
    std::vector<host::MidiDeviceInfo> list() override { return {{"fake", "Fake MIDI input"}}; }
    std::unique_ptr<host::MidiDevice> create(const std::string& id) override {
        if (id != "fake") {
            throw host::DeviceError("not_found", "no MIDI input " + id);
        }
        return std::make_unique<ScriptedMidiDevice>(script_);
    }

private:
    std::shared_ptr<const std::vector<host::MidiInputEvent>> script_;
};

// The take worker of --test-hold-commit: its thread waits for the file before it
// prepares a recording's takes. Outlives the host, whose shutdown cancels what
// still waits here.
class HeldTakeWorker {
public:
    HeldTakeWorker() = default;
    HeldTakeWorker(const HeldTakeWorker&) = delete;
    HeldTakeWorker& operator=(const HeldTakeWorker&) = delete;
    ~HeldTakeWorker() {
        stopping_ = true;
        join();
    }
    void post(const fs::path& until, std::function<void()> work) {
        join();  // one recording commits at a time: the last work is over
        thread_ = std::thread([this, until, work = std::move(work)] {
            std::error_code ec;
            while (!stopping_ && !fs::exists(until, ec)) {
                std::this_thread::sleep_for(std::chrono::milliseconds(2));
            }
            work();
        });
    }

private:
    void join() {
        if (thread_.joinable()) {
            thread_.join();
        }
    }
    std::atomic<bool> stopping_{false};
    std::thread thread_;
};

// The take writer of --test-writer-stall-millis: the first write sleeps, as a disk
// that does not answer for that long.
class StallingWriter final : public realtime::TakeWriter {
public:
    StallingWriter(const fs::path& file, int channels, std::int64_t sampleRate, std::chrono::milliseconds stall)
        : writer_(file, channels, sampleRate), stall_(stall) {}
    void append(const host::AudioBufferView& source, int frames) override {
        std::this_thread::sleep_for(std::exchange(stall_, std::chrono::milliseconds(0)));
        writer_.append(source, frames);
    }
    std::int64_t checkpoint() override { return writer_.writeHeader(); }
    void flush() override { writer_.sync(); }
    void close() override { writer_.close(); }
    std::int64_t frames() const noexcept override { return writer_.frames(); }

private:
    media::WavStreamWriter writer_;
    std::chrono::milliseconds stall_;
};

std::string environmentValue(const char* name) {
#if defined(_MSC_VER)
    char* value = nullptr;
    std::size_t size = 0;
    if (_dupenv_s(&value, &size, name) != 0 || value == nullptr) {
        return {};
    }
    std::string result(value);
    std::free(value);
    return result;
#else
    const char* value = std::getenv(name);
    return value == nullptr ? std::string() : std::string(value);
#endif
}

fs::path pathFromUtf8(const std::string& text) {
    return fs::path(std::u8string(text.begin(), text.end()));
}

// As siann-cli: positive, and at most host::kMaxFakeCallbackNanos.
std::int64_t parseCallbackNanos(const std::string& text) {
    std::int64_t parsed = 0;
    const char* end = text.data() + text.size();
    const auto [next, error] = std::from_chars(text.data(), end, parsed);
    if (error != std::errc() || next != end || parsed <= 0 || parsed > host::kMaxFakeCallbackNanos) {
        throw LaunchError("usage", "--fake-callback-nanos must be an integer from 1 to " +
                                       std::to_string(host::kMaxFakeCallbackNanos));
    }
    return parsed;
}

std::int64_t parseBounded(const std::string& option, const std::string& text, std::int64_t most) {
    std::int64_t parsed = 0;
    const char* end = text.data() + text.size();
    const auto [next, error] = std::from_chars(text.data(), end, parsed);
    if (error != std::errc() || next != end || parsed < 1 || parsed > most) {
        throw LaunchError("usage", option + " must be an integer from 1 to " + std::to_string(most));
    }
    return parsed;
}

int parseOpenFailures(const std::string& text) {
    int parsed = 0;
    const char* end = text.data() + text.size();
    const auto [next, error] = std::from_chars(text.data(), end, parsed);
    if (error != std::errc() || next != end || parsed < 0) {
        throw LaunchError("usage", "--fake-open-failures must be a non-negative integer");
    }
    return parsed;
}

// <initialMs>:<maxMs>:<resetAfterMs>, each at most a day, the maximum not below the
// initial delay. Zero is allowed, as the shell's SIANN_SHELL_BACKOFF_MS allows it.
DeviceBackoff parseBackoff(const std::string& text) {
    constexpr std::int64_t kMaxMs = 86'400'000;
    std::int64_t parts[3] = {};
    const char* cursor = text.data();
    const char* end = text.data() + text.size();
    bool valid = true;
    for (int i = 0; valid && i < 3; ++i) {
        const auto [next, error] = std::from_chars(cursor, end, parts[i]);
        valid = error == std::errc() && parts[i] >= 0 && parts[i] <= kMaxMs &&
                (i < 2 ? next != end && *next == ':' : next == end);
        cursor = next + 1;
    }
    if (!valid || parts[1] < parts[0]) {
        throw LaunchError("usage", "--device-backoff must be <initialMs>:<maxMs>:<resetAfterMs>, in milliseconds");
    }
    return {std::chrono::milliseconds(parts[0]), std::chrono::milliseconds(parts[1]),
            std::chrono::milliseconds(parts[2])};
}

Options parseOptions(const std::vector<std::string>& args) {
    Options options;
    bool haveSession = false;
    for (std::size_t i = 0; i < args.size(); ++i) {
        const std::string& arg = args[i];
        const auto value = [&]() -> const std::string& {
            if (i + 1 >= args.size()) {
                throw LaunchError("usage", arg + " needs a value");
            }
            return args[++i];
        };
        if (arg == "--session") {
            options.session = pathFromUtf8(value());
            haveSession = true;
        } else if (arg == "--host") {
            options.host = value();
        } else if (arg == "--port") {
            const std::string& text = value();  // parsed as before (Protocol v0 item 17)
            std::size_t used = 0;
            unsigned long parsed = 0;
            try {
                parsed = std::stoul(text, &used);
            } catch (const std::exception&) {
                used = 0;
            }
            if (used == 0 || used != text.size() || parsed > 65'535) {
                throw LaunchError("usage", "--port must be an integer from 0 to 65535");
            }
            options.port = static_cast<std::uint16_t>(parsed);
        } else if (arg == "--mcp-trusted") {
            options.mcpTrusted = true;
        } else if (arg == "--owner-window") {
            const std::string& text = value();
            std::size_t used = 0;
            unsigned long long parsed = 0;
            try {
                parsed = std::stoull(text, &used);
            } catch (const std::exception&) {
                used = 0;
            }
            if (used == 0 || used != text.size()) {
                throw LaunchError("usage", "--owner-window must be a native window handle, in decimal");
            }
            options.ownerWindow = static_cast<std::uintptr_t>(parsed);
        } else if (arg == "--device") {
            options.device = value();
        } else if (arg == "--midi-device") {
            const std::string& kind = value();
            if (kind != kFakeDevice && kind != "system") {
                throw LaunchError("usage", "--midi-device must be fake or system");
            }
            options.fakeMidi = kind == kFakeDevice;
        } else if (arg == "--fake-callback-nanos") {
            options.fakeCallbackNanos = parseCallbackNanos(value());
        } else if (arg == "--fake-open-failures") {
            options.fakeOpenFailures = parseOpenFailures(value());
        } else if (arg == "--fake-outputs") {
            options.fakeOutputs = static_cast<int>(parseBounded("--fake-outputs", value(), kMaxOutputChannels));
        } else if (arg == "--device-backoff") {
            options.deviceBackoff = parseBackoff(value());
        } else if (arg == "--plugin-dir") {
            options.pluginDirs.push_back(value());
        } else if (arg == "--plugin-registry") {
            options.pluginRegistry = pathFromUtf8(value());
        } else if (arg == "--test-wedge") {
            options.testWedge = true;
        } else if (arg == "--record-ring-frames") {
            options.recordRingFrames = parseBounded("--record-ring-frames", value(), std::int64_t{1} << 20);
        } else if (arg == "--test-writer-stall-millis") {
            options.testWriterStallMillis = parseBounded("--test-writer-stall-millis", value(), 60'000);
        } else if (arg == "--test-hold-commit") {
            options.testHoldCommit = pathFromUtf8(value());
        } else if (arg == "--test-midi-script") {
            options.testMidiScript = pathFromUtf8(value());
        } else if (arg == "--test-device-list") {
            options.testDeviceListFile = pathFromUtf8(value());
        } else if (arg == "--lan") {
            options.lan = true;
        } else if (arg == "--lan-state") {
            options.lanState = pathFromUtf8(value());
        } else if (arg == "--lan-host") {
            options.lanHost = value();
        } else if (arg == "--lan-port") {
            options.lanPort = parsePort("--lan-port", value());
        } else if (arg == "--ui-dir") {
            options.uiDir = pathFromUtf8(value());
        } else if (arg == "--lan-forget-clients") {
            options.lanForgetClients = true;
        } else {
            throw LaunchError("usage", "unknown option " + arg +
                                           "; usage: siann-engine --session <bundle> [--host 127.0.0.1] [--port 0] "
                                           "[--mcp-trusted] [--owner-window <handle>] "
                                           "[--device <id>] [--device-backoff <initialMs>:<maxMs>:<resetAfterMs>] "
                                           "[--midi-device <fake|system>] "
                                           "[--fake-callback-nanos N] [--fake-open-failures N] "
                                           "[--fake-outputs N] "
                                           "[--plugin-dir <dir>]... [--plugin-registry <file>] [--test-wedge] "
                                           "[--record-ring-frames N] [--test-writer-stall-millis M] "
                                           "[--test-hold-commit <file>] [--test-midi-script <file>] "
                                           "[--test-device-list <file>] "
                                           "[--lan --lan-state <dir> [--lan-host 0.0.0.0] [--lan-port 0] "
                                           "[--ui-dir <dir>] [--lan-forget-clients]]");
        }
    }
    if (!haveSession || options.session.empty()) {
        throw LaunchError("usage", "--session <bundle> is required");
    }
    // --host names the loopback listener only; the LAN listener has its own flags
    // (docs/schemas/protocol-lan-v0.md, Opt-in).
    if (!protocol::isLoopbackAddress(options.host)) {
        throw LaunchError("host_not_loopback",
                          "--host " + options.host + " is not a loopback address; use --lan and --lan-host to serve the network");
    }
    if (!options.lan) {
        const char* lanOnly = options.lanState           ? "--lan-state"
                              : options.lanHost          ? "--lan-host"
                              : options.lanPort          ? "--lan-port"
                              : options.uiDir            ? "--ui-dir"
                              : options.lanForgetClients ? "--lan-forget-clients"
                                                         : nullptr;
        if (lanOnly != nullptr) {
            throw LaunchError("usage", std::string(lanOnly) + " needs --lan");
        }
    } else {
        if (!options.lanState || options.lanState->empty()) {
            throw LaunchError("usage", "--lan needs --lan-state <dir>");
        }
        // From here on the state directory is the resolved path, not the flag's text.
        options.lanState = resolvedOutside(*options.lanState, options.session);
        if (!options.lanState) {
            throw LaunchError("usage", kLanStateInBundle);
        }
    }
    if (options.fakeCallbackNanos && options.device != kFakeDevice) {
        throw LaunchError("usage", "--fake-callback-nanos needs --device fake");
    }
    if (options.fakeOpenFailures && options.device != kFakeDevice) {
        throw LaunchError("usage", "--fake-open-failures needs --device fake");
    }
    if (options.fakeOutputs && options.device != kFakeDevice) {
        throw LaunchError("usage", "--fake-outputs needs --device fake");
    }
    // A plugin directory holds code the engine may run: never a share, never the
    // session's own bundle (Protocol v0 item 21).
    for (std::string& dir : options.pluginDirs) {
        if (const auto refused = model::pluginPathRefusal(dir, options.session)) {
            throw LaunchError("usage", "--plugin-dir " + dir + " is refused (" + *refused + ")");
        }
        std::error_code ec;
        const fs::path absolute = fs::absolute(pathFromUtf8(dir), ec);
        if (!ec) {
            const std::u8string text = absolute.lexically_normal().u8string();
            dir.assign(text.begin(), text.end());
        }
    }
    // Only a shell under test (which passes SIANN_SHELL_TEST=1 on) may wedge an
    // engine, make its recordings overflow or hold their commits.
    const char* testOnly = options.testWedge              ? "--test-wedge"
                           : options.recordRingFrames      ? "--record-ring-frames"
                           : options.testWriterStallMillis ? "--test-writer-stall-millis"
                           : options.testHoldCommit        ? "--test-hold-commit"
                           : options.testMidiScript        ? "--test-midi-script"
                           : options.testDeviceListFile    ? "--test-device-list"
                                                           : nullptr;
    if (testOnly != nullptr && environmentValue("SIANN_SHELL_TEST") != "1") {
        throw LaunchError("usage", std::string(testOnly) + " needs SIANN_SHELL_TEST=1 in the environment");
    }
    if (options.testMidiScript) {
        if (!options.fakeMidi) {
            throw LaunchError("usage", "--test-midi-script needs --midi-device fake");
        }
        options.midiScript = readMidiScript(*options.testMidiScript);
    }
    if (options.testDeviceListFile) {
        if (options.device != kFakeDevice) {
            throw LaunchError("usage", "--test-device-list needs --device fake");
        }
        std::vector<protocol::DeviceDescription> listed;
        try {
            listed = readDeviceList(*options.testDeviceListFile);
        } catch (const std::exception& error) {
            throw LaunchError("usage", std::string("--test-device-list ") + error.what());
        }
        options.testDeviceList = std::make_shared<TestDeviceList>(*options.testDeviceListFile, std::move(listed));
    }
    return options;
}

// --device fake: a paced software device with loopback, reporting one buffer of
// input and output latency, as siann-cli's. Anything else is the build's real
// device; a build or machine without one leaves deviceError for the host to report.
// engine.devices lists fake and the build's hardware devices; engine.select_device
// makes either kind the same way (Protocol v0 item 22).
EngineHostOptions hostOptions(const Options& options, std::ostream& err) {
    EngineHostOptions chosen;
    chosen.deviceId = options.device.value_or("");
    chosen.backoff = options.deviceBackoff.value_or(DeviceBackoff{});
    chosen.ownerWindow = options.ownerWindow;
    chosen.pluginDirs = options.pluginDirs;
    chosen.pluginRegistryFile = options.pluginRegistry;
    chosen.diagnostic = [&err](const std::string& line) {
        err << "siann-engine: " << line << "\n";
        err.flush();
    };
    if (options.recordRingFrames) {
        chosen.playback.capture.recorder.ringFrames = static_cast<std::size_t>(*options.recordRingFrames);
    }
    if (options.testWriterStallMillis) {
        chosen.playback.capture.recorder.writerFactory =
            [stall = std::chrono::milliseconds(*options.testWriterStallMillis),
             made = std::make_shared<std::atomic<bool>>(false)](
                const fs::path& file, int channels, std::int64_t sampleRate) -> std::unique_ptr<realtime::TakeWriter> {
            const bool first = !made->exchange(true);
            return std::make_unique<StallingWriter>(file, channels, sampleRate,
                                                    first ? stall : std::chrono::milliseconds(0));
        };
    }
    host::FakeAudioDevice::Options fake;
    fake.paced = true;
    fake.loopback = true;
    // One opened buffer each way, whatever size a selection opens it at, and a rate or
    // size its details do not list is refused (Protocol v0 item 44).
    fake.latencyFollowsBuffer = true;
    fake.enforceDetails = true;
    // Its two outputs (item 22), or the --fake-outputs count, whatever the host asks
    // (m5c-engine-io: up to kMaxOutputChannels). The inputs stay two: with more
    // outputs they loop the first two back.
    const int fakeOutputs = options.fakeOutputs.value_or(2);
    fake.maxOutputChannels = fakeOutputs;
    fake.driverBufferFrames = chosen.bufferFrames;
    // One budget for every fake handle: a selection makes a new one, and the device
    // stays held for N opens in all, whichever handle tries.
    fake.sharedRefusals = std::make_shared<std::atomic<int>>(options.fakeOpenFailures.value_or(0));
    // What engine.devices says of it while it is open (Protocol v0 item 39).
    host::AudioDeviceDetails fakeDetails;
    fakeDetails.sampleRates = {44'100, 48'000, 96'000};
    fakeDetails.bufferSizes = {64, 128, 256, 512, 1'024};
    fakeDetails.inputChannelNames = {"Fake In 1", "Fake In 2"};
    for (int c = 1; c <= fakeOutputs; ++c) {
        fakeDetails.outputChannelNames.push_back("Fake Out " + std::to_string(c));
    }
    fake.details = std::move(fakeDetails);
    // m6b-midi-input: one fake input, which plays nothing without --test-midi-script
    // and the script from its open with it (m6b-midi-record), or the system's.
    if (options.testMidiScript) {
        chosen.midiDevices = std::make_shared<ScriptedMidiDevices>(options.midiScript);
    } else {
        chosen.midiDevices = options.fakeMidi ? std::make_shared<host::FakeMidiDevices>() : hardwareMidiDevices();
    }
    chosen.watchDeviceList = watchHardwareDevices;
    chosen.controlPanels = hardwareControlPanels();
    chosen.listDevices = [fakeOutputs] {
        // The fake device loops its two outputs back to two inputs (m5b-engine-record),
        // so engine.select_device {id: "fake", inputId: "fake"} records on CI.
        std::vector<protocol::DeviceDescription> listed{{kFakeDevice, kFakeDevice, kFakeDevice, false, false}};
        listed.front().inputChannels = 2;
        listed.front().outputChannels = fakeOutputs;
        for (protocol::DeviceDescription& one : listHardwareDevices()) {
            listed.push_back(std::move(one));
        }
        return listed;
    };
    chosen.deviceFactory = [fake](const std::string& id) -> std::unique_ptr<host::AudioDevice> {
        if (id == kFakeDevice) {
            return std::make_unique<host::FakeAudioDevice>(fake);
        }
        return hardwareDevice();
    };
    if (options.testDeviceList) {
        // The test list in place of the build's: every entry is the fake device.
        const std::shared_ptr<TestDeviceList> list = options.testDeviceList;
        chosen.listDevices = [list] { return list->listed(); };
        chosen.watchDeviceList = [list](std::function<void()> onChange) -> std::unique_ptr<DeviceListWatch> {
            return std::make_unique<TestDeviceListWatch>(list, std::move(onChange));
        };
        chosen.deviceFactory = [fake](const std::string&) -> std::unique_ptr<host::AudioDevice> {
            return std::make_unique<host::FakeAudioDevice>(fake);
        };
    }
    if (options.device == kFakeDevice) {
        chosen.device = std::make_unique<host::FakeAudioDevice>(fake);
        if (options.fakeCallbackNanos) {
            host::setFakeCallbackNanos(*options.fakeCallbackNanos);
            chosen.playback.callbackClock = &host::fakeCallbackClock;
        }
        return chosen;
    }
    try {
        chosen.device = hardwareDevice();
    } catch (const host::DeviceError& error) {
        chosen.deviceError = protocol::DeviceProblem{error.code(), error.what()};
    }
    return chosen;
}

std::string nowUtc() {
    const std::time_t t = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
    std::tm tm{};
#if defined(_WIN32)
    gmtime_s(&tm, &t);
#else
    gmtime_r(&t, &tm);
#endif
    char buffer[32];
    std::strftime(buffer, sizeof(buffer), "%Y-%m-%dT%H:%M:%SZ", &tm);
    return buffer;
}

// Opens the bundle, or creates an empty session named after it when the
// directory does not exist (spec, "Process model": session at launch).
session::Session openOrCreate(const fs::path& bundle) {
    std::error_code ec;
    const fs::file_status status = fs::status(bundle, ec);
    if (fs::exists(status)) {
        if (!fs::is_directory(status)) {
            throw LaunchError("invalid_session", "--session names a file, not a session bundle directory");
        }
        return session::Session::open(bundle);
    }
    if (bundle.has_parent_path()) {
        fs::create_directories(bundle.parent_path());
    }
    const std::u8string stem = bundle.stem().u8string();
    return session::Session::create(bundle, model::Document::create(std::string(stem.begin(), stem.end()), 48'000, 120'000),
                                    "siann-engine", nowUtc());
}

long processId() {
#if defined(_WIN32)
    return static_cast<long>(GetCurrentProcessId());
#else
    return static_cast<long>(getpid());
#endif
}

// Canonical JSON throws on bytes that are not UTF-8 (an exception message with
// a Windows path in the ANSI code page); each such byte becomes U+FFFD.
std::string validUtf8(const std::string& text) {
    std::string out;
    std::size_t pos = 0;
    while (pos < text.size()) {
        const auto byte = [&](std::size_t i) { return static_cast<unsigned char>(text[pos + i]); };
        const unsigned char first = byte(0);
        std::size_t length = 0;
        unsigned char low = 0x80;
        unsigned char high = 0xBF;
        if (first < 0x80) {
            length = 1;
        } else if (first >= 0xC2 && first <= 0xDF) {
            length = 2;
        } else if (first >= 0xE0 && first <= 0xEF) {
            length = 3;
            low = first == 0xE0 ? 0xA0 : 0x80;
            high = first == 0xED ? 0x9F : 0xBF;
        } else if (first >= 0xF0 && first <= 0xF4) {
            length = 4;
            low = first == 0xF0 ? 0x90 : 0x80;
            high = first == 0xF4 ? 0x8F : 0xBF;
        }
        bool valid = length > 0 && pos + length <= text.size();
        if (valid && length > 1) {
            valid = byte(1) >= low && byte(1) <= high;
            for (std::size_t i = 2; valid && i < length; ++i) {
                valid = byte(i) >= 0x80 && byte(i) <= 0xBF;
            }
        }
        if (valid) {
            out.append(text, pos, length);
            pos += length;
        } else {
            out += "\xEF\xBF\xBD";
            ++pos;
        }
    }
    return out;
}

void writeError(std::ostream& err, const std::string& code, const std::string& message) {
    err << jcs::canonicalize(Value(Object{{"ok", Value(false)},
                                          {"error", Value(Object{{"code", Value(validUtf8(code))},
                                                                 {"message", Value(validUtf8(message))}})}}))
        << "\n";
    err.flush();
}

}  // namespace

void disableCrashDialogs() {
#if defined(_WIN32)
    SetErrorMode(GetErrorMode() | SEM_FAILCRITICALERRORS | SEM_NOGPFAULTERRORBOX);
    _set_abort_behavior(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
#if !defined(_DLL)
    // A statically linked CRT (the desktop-release preset, which the installer
    // ships) keeps the flags above to itself. A plugin linked against the shared
    // CRT aborts through the Universal CRT, ucrtbase.dll (ucrtbased.dll for a
    // Debug plugin), so clear them there too. The module stays loaded, flags and
    // all, for the plugins that load it later. A plugin with its own static CRT
    // keeps flags no host reaches; SetErrorMode above still keeps WER's box away.
    for (const wchar_t* name : {L"ucrtbase.dll", L"ucrtbased.dll"}) {
        HMODULE crt = LoadLibraryExW(name, nullptr, LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (crt == nullptr) continue;  // ucrtbased.dll: only where the Windows SDK is
        using SetAbortBehavior = unsigned int(__cdecl*)(unsigned int, unsigned int);
        const auto set = reinterpret_cast<SetAbortBehavior>(GetProcAddress(crt, "_set_abort_behavior"));
        if (set != nullptr) set(0, _WRITE_ABORT_MSG | _CALL_REPORTFAULT);
    }
#endif
#endif
}

int runEngine(const std::vector<std::string>& args, std::ostream& out, std::ostream& err,
              const std::atomic<bool>* stop) {
    try {
        const Options options = parseOptions(args);
        MainThread mainThread;
        // Stable while served; session.open replaces it (Protocol v0 item 22).
        auto served = std::make_unique<session::Session>(openOrCreate(options.session));

        EngineHostOptions chosen = hostOptions(options, err);
        HeldTakeWorker heldTakes;
        if (options.testHoldCommit) {
            chosen.takeWorker = [&heldTakes, until = *options.testHoldCommit](std::function<void()> work) {
                heldTakes.post(until, std::move(work));
            };
        }
        EngineHost host(*served, std::move(chosen));

        // No pump thread: this thread is the command and control thread.
        protocol::ServerOptions serverOptions;
        serverOptions.host = options.host;
        serverOptions.port = options.port;
        serverOptions.pumpThread = false;
        serverOptions.actor = "siann-engine";
        serverOptions.mcpScope = options.mcpTrusted ? protocol::McpScope::trusted : protocol::McpScope::propose;
        serverOptions.transportPort = &host;
        serverOptions.pluginPort = &host;
        serverOptions.gesturePort = &host;
        serverOptions.recordPort = &host;
        serverOptions.automationPort = &host;  // m6a-write-passes
        serverOptions.bouncePort = &host;      // m6c-bounce
        serverOptions.auditionPort = host.auditionPort();
        // The new bundle is opened (and locked) first, so a refusal changes nothing;
        // the old one is released once the host plays the new one.
        serverOptions.openSession = [&served, &host](const fs::path& path) -> session::Session& {
            auto next = std::make_unique<session::Session>(session::Session::open(path));
            host.rebind(*next);
            served = std::move(next);
            return *served;
        };
        // session.create (Protocol v0 item 27): the same hand-over, with a new empty
        // bundle at the device's rate (the server checked the path and chose the rate).
        serverOptions.createSession = [&served, &host](const fs::path& path, const std::string& rootName,
                                                       std::int64_t sampleRate) -> session::Session& {
            auto next = std::make_unique<session::Session>(session::Session::create(
                path, model::Document::create(rootName, sampleRate, 120'000), "siann-engine", nowUtc()));
            host.rebind(*next);
            served = std::move(next);
            return *served;
        };
        protocol::IxTransport transport;
        // LAN mode: the second, TLS listener (docs/schemas/protocol-lan-v0.md).
        protocol::IxTransport lanTransport;
        if (options.lan) {
            // Again now that the bundle exists and its real name is known: what
            // the launch check could only compare by name it compares as a
            // directory here, before anything is written to the state.
            std::optional<fs::path> state = resolvedOutside(*options.lanState, served->bundlePath());
            if (!state) {
                throw LaunchError("usage", kLanStateInBundle);
            }
            // And once more on the directory itself: made here, then resolved
            // whole (fs::canonical, every name exists now) and compared, before
            // the server writes the key or a client into it.
            protocol::prepareLanStateDir(*state);
            std::error_code ec;
            const fs::path made = fs::canonical(*state, ec);
            state = ec ? std::nullopt : resolvedOutside(made, served->bundlePath());
            if (!state) {
                throw LaunchError("usage", kLanStateInBundle);
            }
            protocol::LanOptions lan;
            lan.transport = &lanTransport;
            lan.stateDir = *state;
            lan.host = options.lanHost.value_or("0.0.0.0");
            lan.port = options.lanPort.value_or(0);
            lan.uiDir = options.uiDir;
            lan.forgetClients = options.lanForgetClients;
            serverOptions.lan = std::move(lan);
        }
        protocol::ProtocolServer server(transport, *served, serverOptions);
        host.attachPublisher(server.realtime(), server.events());
        server.start();

        // The launcher handshake: exactly one line, and nothing else on out.
        Object readyFields{{"schema", Value(std::string(kReadySchema))},
                           {"port", Value(static_cast<double>(server.port()))},
                           {"token", Value(server.token())},
                           {"mcpToken", Value(server.mcpToken())},
                           {"sessionId", Value(server.sessionId())},
                           {"pid", Value(static_cast<double>(processId()))},
                           {"about", protocol::aboutJson()}};
        // With --lan, one more member (protocol-lan-v0.md, Opt-in).
        if (const std::optional<protocol::LanReady> lan = server.lanReady()) {
            json::Array origins;
            for (const std::string& origin : lan->origins) {
                origins.push_back(Value(origin));
            }
            Object fields{{"port", Value(static_cast<double>(lan->port))},
                          {"origins", Value(std::move(origins))},
                          {"fingerprint", Value(lan->fingerprint)}};
            if (lan->pairingCode && lan->pairingExpiresInMs) {
                fields.emplace_back("pairingCode", Value(*lan->pairingCode));
                fields.emplace_back("pairingExpiresInMs", Value(static_cast<double>(*lan->pairingExpiresInMs)));
            }
            readyFields.emplace_back("lan", Value(std::move(fields)));
        }
        out << jcs::canonicalize(Value(std::move(readyFields))) << "\n";
        out.flush();

        // --test-wedge: no stop flag, so neither stdin EOF nor SIGTERM ends it.
        mainThread.serve(options.testWedge ? nullptr : stop, [&server, &host, &err, &options] {
            try {
                server.pump();
                if (options.testDeviceList) {
                    options.testDeviceList->poll();  // a rewritten list is a notification
                }
                host.tick();
            } catch (const std::exception& error) {
                // Methods answer their own exceptions; this keeps the engine up
                // if sending or caching throws (bad_alloc, say).
                err << "siann-engine: tick failed: " << validUtf8(error.what()) << "\n";
                err.flush();
            }
        });
        // No client after this, then the device, on the thread that opened it.
        server.stop();
        host.shutdown();
        return 0;
    } catch (const LaunchError& error) {
        writeError(err, error.code(), error.what());
    } catch (const protocol::LanLaunchError& error) {
        writeError(err, error.code(), error.what());
    } catch (const session::SessionError& error) {
        writeError(err, error.code(), error.what());
    } catch (const std::exception& error) {
        writeError(err, "internal_error", error.what());
    } catch (...) {
        writeError(err, "internal_error", "unknown exception");
    }
    return 1;
}

}  // namespace siann::engine_app
