// The siann-engine executable and its launcher handshake (m0-electron-shell;
// spec, Protocol v0 item 17). The tests run the real executable as a child
// with piped stdin, stdout and stderr, as the Electron shell does: they read
// the ready line, talk to the server it names over loopback, close stdin and
// wait on the process exit. No sleeps: waits are on the process, the pipes
// and socket replies, each bounded.
//
// A SIANN_WITH_JUCE build also hosts plugins (m0-plugin-hosting): the same tests
// run against an engine serving from the JUCE message loop, and the editor tests
// below open siann_test_plugin in it.
//
// The engine runs the graph driver on a device (m4-engine-device). These tests pass
// --device fake unless the device is what they test, so nothing here depends on a
// runner's audio hardware. Waits on the transport read frames or status replies, each
// bounded by a count.

#include <catch2/catch_test_macros.hpp>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cctype>
#include <cstdlib>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <future>
#include <map>
#include <optional>
#include <random>
#include <set>
#include <string>
#include <thread>
#include <tuple>
#include <utility>
#include <vector>

#include <ixwebsocket/IXHttpClient.h>
#include <ixwebsocket/IXNetSystem.h>

#include "live_rig.hpp"
#include "siann/command/history.hpp"
#include "siann/engine_app/engine.hpp"
#include "siann/hash/jcs.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/host/clap_plugin_host.hpp"
#include "siann/io/durable_file.hpp"
#include "siann/protocol/about.hpp"
#include "siann/protocol/realtime_channel.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/session.hpp"
#include "siann/session/takes.hpp"
#if defined(SIANN_ENGINE_WITH_JUCE)
#include "siann/host/juce_audio_device.hpp"
#endif
#include "siann/media/audio.hpp"
#include "support/peaks_fixtures.hpp"
#include "support/piped_process.hpp"
#include "support/tls_client.hpp"  // the protocol tests' TLS client (m7-lan-mode)
#include "support/ws_clients.hpp"

#if defined(SIANN_ENGINE_WITH_JUCE)
#include <catch2/catch_approx.hpp>

#include <cmath>

#include "hosting_checks.hpp"
#include "siann/host/juce_plugin_host.hpp"
#endif

#if defined(_WIN32) && defined(SIANN_ENGINE_WITH_JUCE)
#include <windows.h>
#endif

#ifndef SIANN_ENGINE_EXE
#define SIANN_ENGINE_EXE "siann-engine"  // set by CMake; the fallback keeps a plain syntax check building
#endif
#ifndef SIANN_HOSTILE_PLUGIN_CLAP
#define SIANN_HOSTILE_PLUGIN_CLAP "siann_hostile_plugin.clap"  // set by CMake, as SIANN_ENGINE_EXE
#endif

using namespace siann;
using engine_app::test::PipedProcess;
using json::Object;
using json::Value;
using protocol::MeterFrame;
using protocol::testing::McpClient;
using protocol::testing::RealtimeClient;
using protocol::testing::WsClient;

namespace {

namespace fs = std::filesystem;

class TempDir {
public:
    TempDir() {
        std::random_device rd;
        path_ = fs::temp_directory_path() / ("siann-engine-" + std::to_string(rd()) + "-" + std::to_string(rd()));
        fs::create_directories(path_);
    }
    ~TempDir() {
        std::error_code ec;
        fs::remove_all(path_, ec);
    }
    TempDir(const TempDir&) = delete;
    TempDir& operator=(const TempDir&) = delete;
    const fs::path& path() const { return path_; }

private:
    fs::path path_;
};

// Sets an environment variable of this process, and so of the engines it starts,
// for the length of a scope; an empty value is no value for the engine.
class ScopedEnv {
public:
    ScopedEnv(const char* name, const char* value) : name_(name) { set(value); }
    ~ScopedEnv() { set(""); }
    ScopedEnv(const ScopedEnv&) = delete;
    ScopedEnv& operator=(const ScopedEnv&) = delete;

private:
    void set(const char* value) {
#if defined(_WIN32)
        _putenv_s(name_, value);
#else
        setenv(name_, value, 1);
#endif
    }

    const char* name_;
};

std::string utf8(const fs::path& path) {
    const std::u8string text = path.u8string();
    return std::string(text.begin(), text.end());
}

const Value& at(const Value& object, const char* key) {
    const Value* member = object.find(key);
    INFO("missing member " << key);
    REQUIRE(member != nullptr);
    return *member;
}

bool lowerHex64(const std::string& text) {
    if (text.size() != 64) {
        return false;
    }
    for (const char c : text) {
        if (!(std::isdigit(static_cast<unsigned char>(c)) || (c >= 'a' && c <= 'f'))) {
            return false;
        }
    }
    return true;
}

// A launch with no device: a core-only build has none without --device; a JUCE
// build gets one it cannot open, so no test depends on the runner's hardware.
std::vector<std::string> noDeviceArgs(const fs::path& bundle) {
#if defined(SIANN_ENGINE_WITH_JUCE)
    return {"--session", utf8(bundle), "--port", "0", "--device", "No Such Type/No Such Device"};
#else
    return {"--session", utf8(bundle), "--port", "0"};
#endif
}

// Without --device: the build's default device, or none.
std::vector<std::string> bareArgs(const fs::path& bundle) {
    return {"--session", utf8(bundle), "--port", "0"};
}

// The test plugins and their build directories, which every launch passes as
// --plugin-dir (m5-plugin-registry): they are registered, and load once approved.
std::vector<std::pair<std::string, std::string>> testPlugins() {
    std::vector<std::pair<std::string, std::string>> plugins{{"clap", SIANN_TEST_PLUGIN_CLAP},
                                                             {"clap", SIANN_HOSTILE_PLUGIN_CLAP}};
#if defined(SIANN_ENGINE_WITH_JUCE) && defined(SIANN_TEST_PLUGIN_VST3)
    plugins.emplace_back("vst3", SIANN_TEST_PLUGIN_VST3);
#endif
    return plugins;
}

std::vector<std::string> pluginDirArgs() {
    std::vector<std::string> args;
    for (const auto& [format, path] : testPlugins()) {
        (void)format;
        args.push_back("--plugin-dir");
        args.push_back(utf8(fs::path(path).parent_path()));
    }
    return args;
}

std::vector<std::string> launchArgs(const fs::path& bundle, bool trusted = false) {
    std::vector<std::string> args{"--session", utf8(bundle), "--port", "0", "--device", "fake"};
    if (trusted) {
        args.push_back("--mcp-trusted");
    }
    const std::vector<std::string> dirs = pluginDirArgs();
    args.insert(args.end(), dirs.begin(), dirs.end());
    return args;
}

Value approveParams(const std::string& format, const std::string& path, bool approved = true) {
    return Value(Object{{"format", Value(format)}, {"path", Value(path)}, {"approved", Value(approved)}});
}

// Sets an environment variable for the length of a scope (the child engine
// inherits it); empty is unset for the test plugin.
class ScopedEnvironment {
public:
    ScopedEnvironment(const char* name, const std::string& value) : name_(name) { set(value.c_str()); }
    ~ScopedEnvironment() { set(""); }
    ScopedEnvironment(const ScopedEnvironment&) = delete;
    ScopedEnvironment& operator=(const ScopedEnvironment&) = delete;

private:
    void set(const char* value) {
#if defined(_WIN32)
        _putenv_s(name_, value);
#else
        setenv(name_, value, 1);
#endif
    }

    const char* name_;
};

// The ready line, parsed with the strict parser.
Value readyLine(PipedProcess& child) {
    const std::optional<std::string> line = child.firstLine();
    INFO("stderr: " << (line ? std::string() : child.stderrText()));
    REQUIRE(line.has_value());
    return json::parse(*line);
}

std::string authFrame(const std::string& token) {
    return jcs::canonicalize(Value(Object{{"type", Value("auth")}, {"token", Value(token)}}));
}

// Closes stdin (the launcher stopping the engine) and waits for the exit.
int stopEngine(PipedProcess& child) {
    child.closeStdin();
    return child.wait();
}

std::vector<std::string> withArgs(std::vector<std::string> args, const std::vector<std::string>& more) {
    args.insert(args.end(), more.begin(), more.end());
    return args;
}

// The last line of stderr: JUCE and hosted plugins may print before it.
Value errorLine(PipedProcess& child) {
    const std::string err = child.stderrText();
    INFO("stderr: " << err);
    const std::string trimmed = err.substr(0, err.find_last_not_of("\r\n") + 1);
    return json::parse(trimmed.substr(trimmed.rfind('\n') + 1));
}

std::string errorCode(PipedProcess& child) {
    return at(at(errorLine(child), "error"), "code").asString();
}

// A closed bundle with two tracks of WAV media.
void writeBundle(const fs::path& bundle, const fs::path& scratch) {
    session::Session s =
        session::Session::create(bundle, model::Document::create("Song", 48'000), "test", "2026-11-07T00:00:00Z");
    const fs::path wav = scratch / "tone.wav";
    io::writeFileAtomic(wav, media::encodeWavFloat32(live_rig::distinct(2, 480'000)));
    session::importMedia(s, wav, "med_st", "test", "2026-11-07T00:00:00Z");
    for (const std::string& json : {live_rig::addTrack("trk_a"), live_rig::addTrack("trk_b"),
                                    live_rig::place("clp_a", "trk_a", "med_st", 0, 0, 480'000),
                                    live_rig::place("clp_b", "trk_b", "med_st", 1'000, 0, 400'000)}) {
        s.commit({live_rig::cmd(json)}, "test", "2026-11-07T00:00:00Z");
    }
}

// A client of a running engine: the command socket and the realtime socket.
class EngineClient {
public:
    explicit EngineClient(const Value& ready)
        : port_(static_cast<std::uint16_t>(at(ready, "port").asNumber())), ws_(port_), realtime_(port_) {
        REQUIRE(ws_.start());
        const std::string token = at(ready, "token").asString();
        REQUIRE(at(ws_.call(authFrame(token)), "ok").asBool());
        sessionId_ = at(ready, "sessionId").asString();
        REQUIRE(realtime_.start(token));
    }

    Value call(const std::string& method, Value params = Value(Object{})) {
        return ws_.call(jcs::canonicalize(Value(Object{{"requestId", Value(prefix_ + std::to_string(++next_))},
                                                       {"sessionId", Value(sessionId_)},
                                                       {"method", Value(method)},
                                                       {"params", std::move(params)}})));
    }

    // A request whose reply may never come (the engine can end first).
    void send(const std::string& method, Value params = Value(Object{})) {
        ws_.send(jcs::canonicalize(Value(Object{{"requestId", Value(prefix_ + std::to_string(++next_))},
                                                {"sessionId", Value(sessionId_)},
                                                {"method", Value(method)},
                                                {"params", std::move(params)}})));
    }

    // Requests name this session from here on (after session.open).
    void useSession(std::string sessionId) { sessionId_ = std::move(sessionId); }

    // True once the engine closed the command socket (within the client's timeout).
    bool waitClosed() { return ws_.waitClosed(); }

    Value ok(const std::string& method, Value params = Value(Object{})) {
        const Value response = call(method, std::move(params));
        INFO(method << ": " << jcs::canonicalize(response));
        REQUIRE(at(response, "ok").asBool());
        return at(response, "result");
    }

    std::string errorOf(const std::string& method, Value params = Value(Object{})) {
        const Value response = call(method, std::move(params));
        INFO(method << ": " << jcs::canonicalize(response));
        REQUIRE_FALSE(at(response, "ok").asBool());
        return at(at(response, "error"), "code").asString();
    }

    MeterFrame frame() {
        const std::optional<MeterFrame> next = realtime_.next();
        REQUIRE(next.has_value());
        return *next;
    }

    // The newest loudness frame read past so far (m5b-engine-load-loudness).
    std::optional<protocol::LoudnessFrame> loudness() { return realtime_.lastLoudness(); }

    // The first of the next frames that `wanted` accepts; at most kFrameBound read.
    template <class Predicate>
    MeterFrame frameWhere(Predicate wanted) {
        for (int i = 0; i < kFrameBound; ++i) {
            MeterFrame candidate = frame();
            if (wanted(candidate)) {
                return candidate;
            }
        }
        FAIL("no such frame in " << kFrameBound << " frames");
        return {};
    }

    // engine.status once it shows a device; at most kFrameBound replies read, each a
    // tick apart.
    Value waitForDevice() {
        for (int i = 0; i < kFrameBound; ++i) {
            Value status = ok("engine.status");
            if (at(status, "device").kind() == Value::Kind::object) {
                return status;
            }
        }
        FAIL("no device after " << kFrameBound << " status replies");
        return Value();
    }

    // Two consecutive frames, playing, the second further on.
    void waitAdvancing() {
        MeterFrame last = frameWhere([](const MeterFrame& f) { return f.playing; });
        for (int i = 0; i < kFrameBound; ++i) {
            const MeterFrame current = frame();
            if (current.playing && last.playing && current.playheadSamples > last.playheadSamples) {
                return;
            }
            last = current;
        }
        FAIL("the playhead did not advance in " << kFrameBound << " frames");
    }

private:
    static constexpr int kFrameBound = 3'000;

    std::uint16_t port_;
    WsClient ws_;
    RealtimeClient realtime_;
    std::string sessionId_;
    // Request ids are unique across clients: the server's idempotency cache is shared.
    std::string prefix_ = "req_" + std::to_string(++clients_) + "_";
    int next_ = 0;
    static inline int clients_ = 0;
};

std::uint64_t decimalOf(const Value& status, const char* key) {
    return std::stoull(at(status, key).asString());
}

#if defined(SIANN_ENGINE_WITH_JUCE)

bool displayAvailable() {
#if defined(__linux__)
    return std::getenv("DISPLAY") != nullptr;
#else
    return true;
#endif
}

#if defined(_WIN32)

// The Electron window's part: a top-level window in another process, on a thread
// that pumps, because an owner and its windows share an input queue.
class OwnerWindow {
public:
    OwnerWindow() {
        std::promise<HWND> created;
        auto window = created.get_future();
        thread_ = std::thread([this, &created] {
            threadId_.store(GetCurrentThreadId());
            HWND hwnd = CreateWindowExW(0, L"STATIC", L"SIANN test owner", WS_OVERLAPPEDWINDOW, 0, 0, 100, 100, nullptr,
                                        nullptr, GetModuleHandleW(nullptr), nullptr);
            created.set_value(hwnd);
            MSG message;
            while (GetMessageW(&message, nullptr, 0, 0) > 0) {
                DispatchMessageW(&message);
            }
            DestroyWindow(hwnd);
        });
        hwnd_ = window.get();
    }
    ~OwnerWindow() {
        PostThreadMessageW(threadId_.load(), WM_QUIT, 0, 0);
        thread_.join();
    }
    OwnerWindow(const OwnerWindow&) = delete;
    OwnerWindow& operator=(const OwnerWindow&) = delete;

    HWND hwnd() const { return hwnd_; }
    std::string handleArgument() const { return std::to_string(reinterpret_cast<std::uintptr_t>(hwnd_)); }

private:
    std::thread thread_;
    std::atomic<DWORD> threadId_{0};
    HWND hwnd_ = nullptr;
};

struct OwnedWindowSearch {
    DWORD process = 0;
    HWND owner = nullptr;
    HWND found = nullptr;
};

BOOL CALLBACK findOwnedWindow(HWND window, LPARAM parameter) {
    auto& search = *reinterpret_cast<OwnedWindowSearch*>(parameter);
    DWORD process = 0;
    GetWindowThreadProcessId(window, &process);
    if (process == search.process && GetWindow(window, GW_OWNER) == search.owner) {
        search.found = window;
        return FALSE;
    }
    return TRUE;
}

// The window of `process` that `owner` owns; nullptr when there is none.
HWND ownedWindow(long process, HWND owner) {
    OwnedWindowSearch search{static_cast<DWORD>(process), owner, nullptr};
    EnumWindows(findOwnedWindow, reinterpret_cast<LPARAM>(&search));
    return search.found;
}

#endif  // _WIN32
#endif  // SIANN_ENGINE_WITH_JUCE

}  // namespace

TEST_CASE("siann-engine prints one ready line and serves the token handshake", "[engine][launch]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const std::optional<std::string> line = child.firstLine();
    INFO("stderr: " << (line ? std::string() : child.stderrText()));
    REQUIRE(line.has_value());
    const Value ready = json::parse(*line);

    CHECK(at(ready, "schema").asString() == engine_app::kReadySchema);
    const auto port = static_cast<std::uint16_t>(at(ready, "port").asNumber());
    CHECK(port != 0);
    const std::string token = at(ready, "token").asString();
    const std::string mcpToken = at(ready, "mcpToken").asString();
    CHECK(lowerHex64(token));
    CHECK(lowerHex64(mcpToken));
    CHECK(token != mcpToken);
    const std::string sessionId = at(ready, "sessionId").asString();
    CHECK(sessionId.rfind("ses_", 0) == 0);
    CHECK(static_cast<long>(at(ready, "pid").asNumber()) == child.pid());
    CHECK(at(at(ready, "about"), "name").asString() == protocol::buildInfo().name);

    {
        WsClient ws(port);
        REQUIRE(ws.start());
        const Value reply = ws.call(authFrame(token));
        CHECK(at(reply, "type").asString() == "auth");
        CHECK(at(reply, "ok").asBool());
        CHECK(at(reply, "sessionId").asString() == sessionId);
    }
    {
        // The MCP token is not the UI credential.
        WsClient wrong(port);
        REQUIRE(wrong.start());
        const Value reply = wrong.call(authFrame(mcpToken));
        CHECK_FALSE(at(reply, "ok").asBool());
        CHECK(at(at(reply, "error"), "code").asString() == "invalid_token");
        CHECK(wrong.waitClosed());
    }

    CHECK(stopEngine(child) == 0);
    CHECK(child.stdoutText() == *line + "\n");
}

TEST_CASE("a missing bundle directory is created as a new session", "[engine][launch]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "New Song.siann";
    REQUIRE_FALSE(fs::exists(bundle));

    std::string revision;
    std::string documentHash;
    {
        PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
        const Value ready = readyLine(child);
        CHECK(fs::is_directory(bundle));
        WsClient ws(static_cast<std::uint16_t>(at(ready, "port").asNumber()));
        REQUIRE(ws.start());
        const Value reply = ws.call(authFrame(at(ready, "token").asString()));
        REQUIRE(at(reply, "ok").asBool());
        revision = at(reply, "revision").asString();
        documentHash = at(reply, "documentHash").asString();
        CHECK(stopEngine(child) == 0);
    }

    // The bundle on disk is that new session: its head is the served one, and
    // it holds one revision (the created document, named after the bundle).
    {
        const session::Session opened = session::Session::open(bundle);
        CHECK(opened.history().head().envelope.id == revision);
        CHECK(hash::formatHash(opened.history().head().envelope.documentHash) == documentHash);
        CHECK(opened.history().head().document.root().name == "New Song");
    }

    // A second launch opens it instead of creating another.
    PipedProcess again(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(again);
    WsClient ws(static_cast<std::uint16_t>(at(ready, "port").asNumber()));
    REQUIRE(ws.start());
    const Value reply = ws.call(authFrame(at(ready, "token").asString()));
    REQUIRE(at(reply, "ok").asBool());
    CHECK(at(reply, "revision").asString() == revision);
    CHECK(at(reply, "documentHash").asString() == documentHash);
    CHECK(stopEngine(again) == 0);
}

TEST_CASE("the --mcp-trusted flag sets the MCP scope", "[engine][launch][mcp]") {
    ix::initNetSystem();
    TempDir dir;
    for (const bool trusted : {true, false}) {
        INFO("trusted: " << trusted);
        PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann", trusted));
        const Value ready = readyLine(child);
        McpClient mcp(static_cast<std::uint16_t>(at(ready, "port").asNumber()), at(ready, "mcpToken").asString());
        mcp.initialize();
        const Value capabilities = mcp.ok("describe_capabilities");
        CHECK(at(capabilities, "scope").asString() == (trusted ? "trusted" : "propose"));
        CHECK(stopEngine(child) == 0);
    }
}

TEST_CASE("a bad --session exits 1 with a JSON error on stderr and nothing on stdout", "[engine][launch]") {
    TempDir dir;
    const fs::path file = dir.path() / "Song.siann";
    {
        std::ofstream(file) << "not a bundle";
    }
    const std::vector<std::vector<std::string>> launches{
        {"--session", utf8(file), "--port", "0"},  // an existing file
        {"--port", "0"},                            // no --session
        {"--session", utf8(dir.path() / "Other.siann"), "--port", "seventy"},
        {"--session", utf8(dir.path() / "Other.siann"), "--frobnicate"},
        {"--session", utf8(dir.path() / "Other.siann"), "--owner-window", "the big one"},
        {"--session", utf8(dir.path() / "Other.siann"), "--owner-window"},
        {"--session", utf8(dir.path() / "Other.siann"), "--open-editor"},
        // M4 removed the flag: plugin.open_editor opens editors now.
        {"--session", utf8(dir.path() / "Other.siann"), "--open-editor", "x.vst3"},
    };
    for (const auto& args : launches) {
        INFO("args: " << args.back());
        PipedProcess child(SIANN_ENGINE_EXE, args);
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        const Value error = errorLine(child);
        CHECK_FALSE(at(error, "ok").asBool());
        CHECK_FALSE(at(at(error, "error"), "code").asString().empty());
        CHECK(at(at(error, "error"), "message").kind() == json::Value::Kind::string);
    }
    // Nothing was created for the rejected launches.
    CHECK_FALSE(fs::exists(dir.path() / "Other.siann"));
}

// m7-lan-mode (docs/schemas/protocol-lan-v0.md, Opt-in): the LAN flags, the
// launch errors and the ready line's lan member. The certificate is made at
// run time in the test's temporary directory; the TLS client pins its
// fingerprint and adds nothing to a trust store.
TEST_CASE("a --host address that is not loopback is host_not_loopback, with and without --lan",
          "[engine][launch][lan]") {
    TempDir dir;
    const std::string bundle = utf8(dir.path() / "Song.siann");
    const std::string state = utf8(dir.path() / "lan");
    for (const char* host : {"0.0.0.0", "192.168.1.20", "::", "example.com"}) {
        for (const bool lan : {false, true}) {
            INFO(host << (lan ? " with --lan" : ""));
            std::vector<std::string> args{"--session", bundle, "--port", "0", "--host", host};
            if (lan) {
                args = withArgs(args, {"--lan", "--lan-state", state});
            }
            PipedProcess child(SIANN_ENGINE_EXE, args);
            CHECK(child.wait() == 1);
            CHECK(child.stdoutText().empty());
            CHECK(errorCode(child) == "host_not_loopback");
        }
    }
    CHECK_FALSE(fs::exists(dir.path() / "Song.siann"));
    CHECK_FALSE(fs::exists(dir.path() / "lan"));
}

TEST_CASE("the LAN flags without --lan, --lan without --lan-state and a state inside the bundle are usage errors",
          "[engine][launch][lan]") {
    TempDir dir;
    const std::string bundle = utf8(dir.path() / "Song.siann");
    const std::string state = utf8(dir.path() / "lan");
    const std::vector<std::vector<std::string>> launches{
        {"--lan"},
        {"--lan", "--lan-state", utf8(dir.path() / "Song.siann" / "lan")},
        {"--lan-state", state},
        {"--lan-host", "0.0.0.0"},
        {"--lan-port", "8443"},
        {"--ui-dir", utf8(dir.path())},
        {"--lan-forget-clients"},
        {"--lan", "--lan-state", state, "--lan-port", "seventy"},
        {"--lan", "--lan-state", state, "--lan-port", "70000"},
        {"--lan", "--lan-state"},
    };
    for (const auto& extra : launches) {
        INFO("args: " << extra.front() << " ... " << extra.back());
        PipedProcess child(SIANN_ENGINE_EXE, withArgs({"--session", bundle, "--port", "0"}, extra));
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        CHECK(errorCode(child) == "usage");
    }
    CHECK_FALSE(fs::exists(dir.path() / "lan"));
}

namespace {

// A directory link at `link` to `target`: a symbolic link, or on Windows, where
// that needs a privilege, a junction. false when the OS makes neither.
bool makeDirectoryLink(const fs::path& target, const fs::path& link) {
    std::error_code ec;
    fs::create_directory_symlink(target, link, ec);
    if (!ec) {
        return true;
    }
#if defined(_WIN32)
    const std::wstring command = L"mklink /J \"" + link.wstring() + L"\" \"" + target.wstring() + L"\" >NUL 2>&1";
    if (_wsystem(command.c_str()) == 0) {
        return fs::symlink_status(link, ec).type() != fs::file_type::not_found;
    }
#endif
    return false;
}

// Launches with --lan-state `state` and expects the usage error; an engine that
// started instead ends at its stdin's EOF, so a missing refusal fails, not hangs.
void expectLanStateRefused(const fs::path& bundle, const fs::path& state) {
    INFO("--lan-state " << utf8(state));
    PipedProcess child(SIANN_ENGINE_EXE, {"--session", utf8(bundle), "--port", "0", "--lan", "--lan-state",
                                          utf8(state), "--lan-host", "127.0.0.1"});
    child.closeStdin();
    CHECK(child.wait() == 1);
    CHECK(child.stdoutText().empty());
    CHECK(errorCode(child) == "usage");
}

bool holdsLanState(const fs::path& dir) {
    std::error_code ec;
    return fs::exists(dir / "cert.pem", ec) || fs::exists(dir / "key.pem", ec) || fs::exists(dir / "clients.json", ec);
}

}  // namespace

// The --lan-state check resolves both paths (security review of m7-lan-mode):
// a name that differs only in case, and a link into the bundle, are the bundle.
TEST_CASE("a --lan-state that names the bundle in another case is a usage error", "[engine][launch][lan]") {
#if defined(_WIN32) || defined(__APPLE__)
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    SECTION("before the bundle exists") {
        expectLanStateRefused(bundle, dir.path() / "SONG.SIANN" / "lan");
        expectLanStateRefused(bundle, dir.path() / "song.siann");
        CHECK_FALSE(fs::exists(bundle));
    }
    SECTION("on an existing bundle") {
        {
            PipedProcess first(SIANN_ENGINE_EXE, launchArgs(bundle));
            REQUIRE(first.firstLine().has_value());
        }
        expectLanStateRefused(bundle, dir.path() / "SONG.SIANN" / "lan");
        expectLanStateRefused(bundle, dir.path() / "song.SIANN" / "media" / ".." / "lan");
        CHECK_FALSE(fs::exists(bundle / "lan"));
        CHECK_FALSE(holdsLanState(bundle));
    }
#else
    SKIP("names that differ in case are different directories on this file system");
#endif
}

TEST_CASE("a --lan-state with .. after a missing name is a usage error, and one outside the bundle is used resolved",
          "[engine][launch][lan]") {
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    expectLanStateRefused(bundle, dir.path() / "missing" / ".." / "state");
    expectLanStateRefused(bundle, dir.path() / "missing" / ".." / "Song.siann" / "lan");
    CHECK_FALSE(fs::exists(dir.path() / "missing"));
    CHECK_FALSE(fs::exists(dir.path() / "state"));

    // ".." through names that exist is resolved, and the state lands there.
    fs::create_directories(dir.path() / "there");
    PipedProcess child(SIANN_ENGINE_EXE,
                       withArgs(launchArgs(bundle), {"--lan", "--lan-state", utf8(dir.path() / "there" / ".." / "state"),
                                                     "--lan-host", "127.0.0.1"}));
    REQUIRE(child.firstLine().has_value());
    CHECK(holdsLanState(dir.path() / "state"));
    CHECK_FALSE(holdsLanState(bundle));
}

TEST_CASE("a --lan-state reached through a link into the bundle is a usage error", "[engine][launch][lan]") {
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    {
        PipedProcess first(SIANN_ENGINE_EXE, launchArgs(bundle));
        REQUIRE(first.firstLine().has_value());
    }
    fs::create_directories(bundle / "inner");
    const fs::path toBundle = dir.path() / "to-bundle";
    const fs::path toInner = dir.path() / "to-inner";
    if (!makeDirectoryLink(bundle, toBundle) || !makeDirectoryLink(bundle / "inner", toInner)) {
        // Test matrix 3: no symbolic link and no junction on this machine.
        SKIP("the OS refused to create a directory link");
    }
    expectLanStateRefused(bundle, toBundle);
    expectLanStateRefused(bundle, toBundle / "lan");
    expectLanStateRefused(bundle, toInner);
    expectLanStateRefused(bundle, toInner / "lan" / "state");
    // ".." after a name that does not exist: nothing resolves the link behind
    // it, so the path that would be checked is not the path that would be used.
    expectLanStateRefused(bundle, dir.path() / "missing" / ".." / "to-inner" / "x");
    expectLanStateRefused(bundle, dir.path() / "missing" / "deeper" / ".." / ".." / "to-bundle" / "x");
    CHECK_FALSE(fs::exists(bundle / "inner" / "x"));
    CHECK_FALSE(fs::exists(bundle / "x"));
    CHECK_FALSE(fs::exists(dir.path() / "missing"));
    CHECK_FALSE(fs::exists(bundle / "lan"));
    CHECK_FALSE(fs::exists(bundle / "inner" / "lan"));
    CHECK_FALSE(holdsLanState(bundle));
    CHECK_FALSE(holdsLanState(bundle / "inner"));

    // A link whose target is gone cannot be resolved: refused, not followed later.
    std::error_code ec;
    fs::remove_all(bundle / "inner", ec);
    expectLanStateRefused(bundle, toInner / "lan");
    CHECK_FALSE(fs::exists(bundle / "inner"));

    // The links go before the directory does, so nothing is removed through one.
    fs::remove(toBundle, ec);
    fs::remove(toInner, ec);
}

TEST_CASE("without --lan the ready line has exactly its members of today", "[engine][launch][lan]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    std::set<std::string> members;
    for (const auto& member : ready.asObject()) {
        members.insert(member.first);
    }
    CHECK(members == std::set<std::string>{"about", "mcpToken", "pid", "port", "schema", "sessionId", "token"});
    {
        WsClient ws(static_cast<std::uint16_t>(at(ready, "port").asNumber()));
        REQUIRE(ws.start());
        const Value capabilities = ws.call(authFrame(at(ready, "token").asString()));
        REQUIRE(at(capabilities, "ok").asBool());
        CHECK(capabilities.find("lan") == nullptr);
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("with --lan the ready line gains lan, and the bootstrap code only while no client holds approve",
          "[engine][launch][lan]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path state = dir.path() / "lan-state";
    const std::vector<std::string> lanArgs{"--lan", "--lan-state", utf8(state), "--lan-host", "127.0.0.1"};
    std::string fingerprint;
    {
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), lanArgs));
        const Value ready = readyLine(child);
        const Value& lan = at(ready, "lan");
        const auto lanPort = static_cast<std::uint16_t>(at(lan, "port").asNumber());
        CHECK(lanPort != 0);
        CHECK(lanPort != static_cast<std::uint16_t>(at(ready, "port").asNumber()));
        fingerprint = at(lan, "fingerprint").asString();
        CHECK(fingerprint.rfind("sha256:", 0) == 0);
        const auto& origins = at(lan, "origins").asArray();
        REQUIRE_FALSE(origins.empty());
        for (const Value& origin : origins) {
            INFO(origin.asString());
            CHECK(origin.asString().rfind("https://", 0) == 0);
            CHECK(origin.asString().find("127.0.0.1") == std::string::npos);
        }
        const std::string code = at(lan, "pairingCode").asString();
        CHECK(code.size() == 9);
        CHECK(at(lan, "pairingExpiresInMs").asNumber() > 290000);
        CHECK(at(lan, "pairingExpiresInMs").asNumber() <= 300000);

        // The listener presents that certificate and pairs with that code.
        const std::string origin = origins[0].asString();
        const std::string host = origin.substr(std::string("https://").size());
        protocol::testing::TlsClient tls;
        REQUIRE(tls.connect(lanPort));
        CHECK(tls.peerFingerprint() == fingerprint);
        const auto paired = tls.http("POST", "/v0/pair", host, {"Content-Type: application/json"},
                                     jcs::canonicalize(Value(Object{{"code", Value(code)}})));
        REQUIRE(paired.has_value());
        INFO(paired->body);
        CHECK(paired->status == 200);
        CHECK(at(json::parse(paired->body), "scope").asString() == "approve");
        CHECK(paired->head.find("content-security-policy:") != std::string::npos);
        CHECK(stopEngine(child) == 0);
    }
    // A client holds approve now: no bootstrap code, the same certificate.
    PipedProcess again(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), lanArgs));
    const Value ready = readyLine(again);
    const Value& lan = at(ready, "lan");
    CHECK(at(lan, "fingerprint").asString() == fingerprint);
    CHECK(lan.find("pairingCode") == nullptr);
    CHECK(lan.find("pairingExpiresInMs") == nullptr);
    CHECK(stopEngine(again) == 0);
}

TEST_CASE("a client on the fake device plays, sees an advancing playhead in binary frames, locates and stops",
          "[engine][transport]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const std::optional<std::string> line = child.firstLine();
    REQUIRE(line.has_value());
    const Value ready = json::parse(*line);
    {
        EngineClient client(ready);

        // The session's graph is live on the device; nothing plays yet.
        const Value idle = client.ok("engine.status");
        CHECK(at(at(idle, "device"), "id").asString() == "fake");
        CHECK(at(at(idle, "device"), "sampleRate").asNumber() == 48'000);
        CHECK(at(at(idle, "device"), "bufferFrames").asNumber() == 256);
        CHECK_FALSE(at(idle, "playing").asBool());
        CHECK(client.frameWhere([](const MeterFrame&) { return true; }).playheadSamples == 0);

        const Value played = client.ok("transport.play");
        CHECK(at(played, "playing").asBool());
        client.waitAdvancing();
        // The graph has the session's tracks: both meter, and they carry sound.
        const MeterFrame metered = client.frameWhere([](const MeterFrame& f) {
            return f.playing && f.entries.size() == 3 && f.entries[0].peak[0] > 0.0f;
        });
        CHECK(metered.epoch != 0);
        // The loudness frame travels beside the meter frame over the wire.
        client.frameWhere([&client](const MeterFrame&) {
            const auto loudness = client.loudness();
            return loudness && loudness->momentary > -70.0f;
        });
        CHECK(at(at(client.ok("engine.status"), "load"), "average").asNumber() >= 0.0);

        const Value located = client.ok("transport.locate", Value(Object{{"frames", Value("96000")}}));
        CHECK(at(located, "position").asString() == "96000");
        client.frameWhere([](const MeterFrame& f) { return f.playheadSamples >= 96'000; });
        client.waitAdvancing();

        const Value stopped = client.ok("transport.stop");
        CHECK_FALSE(at(stopped, "playing").asBool());
        MeterFrame last = client.frameWhere([](const MeterFrame& f) { return !f.playing; });
        const MeterFrame frozen = client.frameWhere([&last](const MeterFrame& f) {
            const bool same = f.playheadSamples == last.playheadSamples;
            last = f;
            return same;
        });
        CHECK_FALSE(frozen.playing);
        CHECK(frozen.playheadSamples >= 96'000);

        const Value status = client.ok("engine.status");
        CHECK(at(status, "device").kind() == Value::Kind::object);
        CHECK_FALSE(at(status, "playing").asBool());
        CHECK(at(status, "xruns").kind() == Value::Kind::string);
        CHECK(at(status, "maxCallbackMicros").kind() == Value::Kind::number);
        CHECK(at(status, "unmeasuredCallbacks").asString() == "0");
    }
    CHECK(stopEngine(child) == 0);
    CHECK(child.stdoutText() == *line + "\n");
}

TEST_CASE("a known deadline miss reaches a client", "[engine][transport]") {
    ix::initNetSystem();
    TempDir dir;
    SECTION("every callback over its 5.3 ms period") {
        PipedProcess child(SIANN_ENGINE_EXE,
                           withArgs(launchArgs(dir.path() / "Miss.siann"), {"--fake-callback-nanos", "20000000"}));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        client.ok("transport.play");
        client.waitAdvancing();
        const Value first = client.ok("engine.status");
        CHECK(decimalOf(first, "xruns") > 0);
        CHECK(at(first, "maxCallbackMicros").asNumber() == 20'000.0);
        CHECK(at(first, "unmeasuredCallbacks").asString() == "0");
        // A count that keeps growing, not a flag.
        bool grew = false;
        for (int i = 0; i < 3'000 && !grew; ++i) {
            grew = decimalOf(client.ok("engine.status"), "xruns") > decimalOf(first, "xruns");
        }
        CHECK(grew);
        CHECK(stopEngine(child) == 0);
    }
    SECTION("every callback within its period") {
        PipedProcess child(SIANN_ENGINE_EXE,
                           withArgs(launchArgs(dir.path() / "Fine.siann"), {"--fake-callback-nanos", "1000000"}));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        client.ok("transport.play");
        client.waitAdvancing();  // callbacks have run
        const Value status = client.ok("engine.status");
        CHECK(at(status, "xruns").asString() == "0");
        CHECK(at(status, "maxCallbackMicros").asNumber() == 1'000.0);
        CHECK(stopEngine(child) == 0);
    }
}

// Not named after the flag: a test name starting with -- reads as an option to
// the test runner under ctest.
TEST_CASE("a fake callback time needs the fake device and sane bounds", "[engine][transport]") {
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const std::vector<std::vector<std::string>> launches{
        {"--session", utf8(bundle), "--fake-callback-nanos", "20000000"},
        {"--session", utf8(bundle), "--device", "ASIO/Any", "--fake-callback-nanos", "20000000"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-callback-nanos", "0"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-callback-nanos", "-1"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-callback-nanos", "soon"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-callback-nanos", "1000000000001"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-callback-nanos"},
        {"--session", utf8(bundle), "--device"},
        {"--session", utf8(bundle), "--fake-open-failures", "2"},
        {"--session", utf8(bundle), "--device", "ASIO/Any", "--fake-open-failures", "2"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-open-failures", "-1"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-open-failures", "many"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-open-failures"},
        {"--session", utf8(bundle), "--fake-outputs", "4"},  // m5c-engine-io
        {"--session", utf8(bundle), "--device", "ASIO/Any", "--fake-outputs", "4"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-outputs", "0"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-outputs", "-2"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-outputs", "33"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-outputs", "2147483648"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-outputs", "four"},
        {"--session", utf8(bundle), "--device", "fake", "--fake-outputs"},
        {"--session", utf8(bundle), "--device-backoff", "250:10000"},
        {"--session", utf8(bundle), "--device-backoff", "250:10000:30000:1"},
        {"--session", utf8(bundle), "--device-backoff", "soon:10000:30000"},
        {"--session", utf8(bundle), "--device-backoff", "250:-1:30000"},
        {"--session", utf8(bundle), "--device-backoff", "500:250:30000"},
        {"--session", utf8(bundle), "--device-backoff", "1:2:99999999999"},
        {"--session", utf8(bundle), "--device-backoff"},
        {"--session", utf8(bundle), "--device", "fake", "--test-wedge"},
        {"--session", utf8(bundle), "--midi-device", "real"},  // m6b-midi-input
        {"--session", utf8(bundle), "--midi-device"},
    };
    const ScopedEnv notUnderTest("SIANN_SHELL_TEST", "");
    for (const auto& args : launches) {
        INFO("args: " << args.back());
        PipedProcess child(SIANN_ENGINE_EXE, args);
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        CHECK(errorCode(child) == "usage");
    }
    CHECK_FALSE(fs::exists(bundle));
}

TEST_CASE("without a device the engine still starts and serves", "[engine][transport]") {
    ix::initNetSystem();
    TempDir dir;
#if defined(SIANN_ENGINE_WITH_JUCE)
    const std::vector<std::string> args =
        withArgs(bareArgs(dir.path() / "Song.siann"), {"--device", "No Such Type/No Such Device"});
#elif defined(SIANN_ENGINE_WITH_HEADLESS)
    const std::vector<std::string> args =
        withArgs(bareArgs(dir.path() / "Song.siann"), {"--device", "ALSA/siann_no_such_pcm"});
#else
    const std::vector<std::string> args = bareArgs(dir.path() / "Song.siann");
#endif
    PipedProcess child(SIANN_ENGINE_EXE, args);
    const std::optional<std::string> line = child.firstLine();
    REQUIRE(line.has_value());
    const Value ready = json::parse(*line);
    {
        EngineClient client(ready);
        CHECK(at(client.ok("session.inspect"), "revisions").asNumber() == 1);

        const Value status = client.ok("engine.status");
        CHECK(at(status, "device").kind() == Value::Kind::null);
        const std::string code = at(at(status, "deviceError"), "code").asString();
#if defined(SIANN_ENGINE_WITH_JUCE) || defined(SIANN_ENGINE_WITH_HEADLESS)
        CHECK((code == "no_device" || code == "device_open_failed"));
#else
        CHECK(code == "no_audio_backend");
#endif
        CHECK_FALSE(at(at(status, "deviceError"), "message").asString().empty());
        CHECK_FALSE(at(status, "playing").asBool());

        CHECK(client.errorOf("transport.play") == "no_device");
        CHECK(client.errorOf("transport.stop") == "no_device");
        CHECK(client.errorOf("transport.locate", Value(Object{{"frames", Value("0")}})) == "no_device");
    }
    CHECK(stopEngine(child) == 0);
    CHECK(child.stdoutText() == *line + "\n");  // the diagnostic went to stderr
    CHECK(child.stderrText().find("no audio device") != std::string::npos);
}

TEST_CASE("a restarted engine reopens the device", "[engine][transport]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    {
        PipedProcess crashed(SIANN_ENGINE_EXE, launchArgs(bundle));
        const Value ready = readyLine(crashed);
        EngineClient client(ready);
        client.ok("transport.play");
        client.waitAdvancing();
        crashed.kill();  // the shell then relaunches it, under its backoff
    }

    PipedProcess restarted(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(restarted);
    {
        EngineClient client(ready);
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "id").asString() == "fake");
        CHECK_FALSE(at(status, "playing").asBool());  // a restart never starts playing
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(restarted) == 0);
}

// The case the retry exists for: the crash left the device held for a moment.
TEST_CASE("a relaunched engine that finds the device held keeps trying until it opens", "[engine][transport]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    {
        PipedProcess crashed(SIANN_ENGINE_EXE, launchArgs(bundle));
        const Value ready = readyLine(crashed);
        EngineClient client(ready);
        client.ok("transport.play");
        client.waitAdvancing();
        crashed.kill();
    }

    PipedProcess restarted(SIANN_ENGINE_EXE,
                           withArgs(launchArgs(bundle), {"--fake-open-failures", "3", "--device-backoff", "1:4:1000"}));
    const Value ready = readyLine(restarted);
    {
        EngineClient client(ready);
        const Value status = client.waitForDevice();
        CHECK(at(at(status, "device"), "id").asString() == "fake");
        CHECK_FALSE(at(status, "playing").asBool());
        CHECK(status.find("deviceError") == nullptr);
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(restarted) == 0);
    const std::string log = restarted.stderrText();
    INFO("stderr: " << log);
    CHECK(log.find("device_open_failed") != std::string::npos);
    CHECK(log.find("running") != std::string::npos);
}

// One bad file must not fail the launch: the shell would restart the engine until it
// gave up, and the session could not be opened (spec, "Process model").
TEST_CASE("a corrupt media file does not fail the launch", "[engine][transport]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    fs::path file;
    for (const fs::directory_entry& entry : fs::recursive_directory_iterator(bundle / "media")) {
        if (entry.is_regular_file()) {
            file = entry.path();
        }
    }
    REQUIRE_FALSE(file.empty());
    const std::string whole = io::readFile(file);

    const auto served = [&](const std::string& code) {
        PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
        const Value ready = readyLine(child);
        {
            EngineClient client(ready);
            CHECK(at(client.ok("session.inspect"), "revisions").asNumber() > 1);
            const Value status = client.ok("engine.status");
            CHECK(at(status, "device").kind() == Value::Kind::null);
            CHECK(at(at(status, "deviceError"), "code").asString() == code);
            CHECK(client.errorOf("transport.play") == "no_device");
        }
        CHECK(stopEngine(child) == 0);
    };

    SECTION("a header that is not one") {
        std::string bytes = whole;
        bytes.replace(0, 4, "JUNK");
        io::writeFileAtomic(file, bytes);
        served("unsupported_media");
    }
    SECTION("cut off inside the header") {
        io::writeFileAtomic(file, whole.substr(0, 20));
        served("decode_failed");
    }
    SECTION("cut off inside the audio") {
        io::writeFileAtomic(file, whole.substr(0, whole.size() / 2));
        served("media_mismatch");  // the reader sees fewer frames than the entity says
    }
}

// ---- devices, session.open, the bundle lock and the media retry (Protocol v0 item 22) --

namespace {

Value idParams(const std::string& id) {
    return Value(Object{{"id", Value(id)}});
}

std::string documentHashOf(const fs::path& bundle) {
    const session::Session s = session::Session::open(bundle);  // closed again at once
    return hash::formatHash(s.history().head().envelope.documentHash);
}

}  // namespace

TEST_CASE("engine.devices lists fake on every build, and what siann-cli devices prints with JUCE",
          "[engine][launch][devices]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value listed = client.ok("engine.devices");
        const auto& devices = at(listed, "devices").asArray();
        REQUIRE_FALSE(devices.empty());
        const Value& fake = devices[0];
        CHECK(at(fake, "id").asString() == "fake");
        CHECK(at(fake, "type").asString() == "fake");
        CHECK(at(fake, "name").asString() == "fake");
        CHECK_FALSE(at(fake, "isDefault").asBool());
        CHECK(at(fake, "current").asBool());  // launched with --device fake
        // Protocol v0 item 39: the open device's details; no input is open.
        CHECK_FALSE(at(fake, "isDefaultInput").asBool());
        CHECK(jcs::canonicalize(at(fake, "sampleRates")) == "[44100,48000,96000]");
        CHECK(jcs::canonicalize(at(fake, "bufferSizes")) == "[64,128,256,512,1024]");
        CHECK(jcs::canonicalize(at(fake, "outputChannelNames")) == R"(["Fake Out 1","Fake Out 2"])");
        CHECK(at(fake, "inputChannelNames").isNull());
        CHECK_FALSE(at(fake, "hasControlPanel").asBool());
        const Value capabilities = client.ok("engine.capabilities");
        CHECK(at(at(capabilities, "features"), "deviceInfo").asBool());
#if defined(SIANN_ENGINE_WITH_JUCE) && (defined(_WIN32) || defined(__APPLE__))
        CHECK(at(at(capabilities, "features"), "deviceListEvents").asBool());
#else
        CHECK_FALSE(at(at(capabilities, "features"), "deviceListEvents").asBool());
#endif
        // Opened as its own input, it names its two inputs as well.
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        const Value withInput = client.ok("engine.devices");
        CHECK(jcs::canonicalize(at(at(withInput, "devices").asArray()[0], "inputChannelNames")) ==
              R"(["Fake In 1","Fake In 2"])");
        int current = 0;
        std::set<std::string> ids;
        for (const Value& device : devices) {
            current += at(device, "current").asBool() ? 1 : 0;
            ids.insert(at(device, "id").asString());
        }
        CHECK(current == 1);
#if defined(SIANN_ENGINE_WITH_JUCE)
        for (const host::DeviceDescription& one : host::JuceAudioDevice::listOutputDevices()) {
            INFO(one.type << "/" << one.name);
            CHECK(ids.count(one.type + "/" + one.name) == 1);
        }
        CHECK(ids.size() == devices.size());
#elif defined(SIANN_ENGINE_WITH_HEADLESS)
        // m7-headless-host: ALSA's PCMs, "null" among them on every system.
        CHECK(ids.count("ALSA/null") == 1);
        CHECK(ids.size() == devices.size());
#else
        CHECK(devices.size() == 1);
#endif
    }
    CHECK(stopEngine(child) == 0);
}

// m6b-midi-input, Protocol v0 item 42.
TEST_CASE("a launch with --midi-device fake lists the scripted input and select_midi_inputs opens it", "[engine][launch][midi]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), {"--midi-device", "fake"}));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        CHECK(jcs::canonicalize(client.ok("engine.midi_inputs")) ==
              R"({"inputs":[{"id":"fake","name":"Fake MIDI input","open":false,"port":null}]})");
        const auto select = [](json::Array ids) { return Value(Object{{"ids", Value(std::move(ids))}}); };
        CHECK(jcs::canonicalize(client.ok("engine.select_midi_inputs", select({Value("fake")}))) ==
              R"({"inputs":[{"id":"fake","name":"Fake MIDI input","open":true,"port":0}]})");
        CHECK(jcs::canonicalize(at(client.ok("engine.status"), "midiInputs")) ==
              R"([{"id":"fake","midiInboxDrops":"0","midiLateEvents":"0","name":"Fake MIDI input","port":0}])");
        CHECK(client.errorOf("engine.select_midi_inputs", select({Value("nope")})) == "not_found");
        CHECK(at(at(client.ok("engine.midi_inputs"), "inputs").asArray()[0], "open").asBool());
        CHECK(at(at(client.ok("engine.capabilities"), "features"), "midiInput").asBool());
        CHECK_FALSE(
            at(at(client.ok("engine.select_midi_inputs", select({})), "inputs").asArray()[0], "open").asBool());
    }
    CHECK(stopEngine(child) == 0);
}

#if !defined(SIANN_ENGINE_WITH_JUCE)
TEST_CASE("a core build's system has no MIDI input", "[engine][launch][midi]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        CHECK(at(client.ok("engine.midi_inputs"), "inputs").asArray().empty());
    }
    CHECK(stopEngine(child) == 0);
}
#endif

TEST_CASE("an engine launched without a device plays once fake is selected", "[engine][launch][devices]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, noDeviceArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        REQUIRE(at(client.ok("engine.status"), "device").kind() == Value::Kind::null);
        CHECK(client.errorOf("transport.play") == "no_device");

        const Value selected = client.ok("engine.select_device", idParams("fake"));
        CHECK(at(selected, "id").asString() == "fake");
        CHECK(at(selected, "sampleRate").asNumber() == 48'000);
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "id").asString() == "fake");
        CHECK(status.find("deviceError") == nullptr);
        const Value listed = client.ok("engine.devices");
        for (const Value& device : at(listed, "devices").asArray()) {
            CHECK(at(device, "current").asBool() == (at(device, "id").asString() == "fake"));
        }

        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("selecting an unknown device is not_found and the fake device plays on", "[engine][launch][devices]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        client.ok("transport.play");
        client.waitAdvancing();
        CHECK(client.errorOf("engine.select_device", idParams("nope")) == "not_found");
        CHECK(client.errorOf("engine.select_device", Value(Object{})) == "invalid_params");
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "id").asString() == "fake");
        CHECK(at(status, "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(child) == 0);
}

// m5c-engine-device-config (Protocol v0 item 44): the fake device's own rate and size,
// a size it does not list, and its control panel, over the real WebSocket.
TEST_CASE("select_device opens the fake device at a rate and a size, and a size it refuses brings the earlier back",
          "[engine][launch][devices][device_config]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value selected = client.ok(
            "engine.select_device",
            Value(Object{{"id", Value("fake")}, {"bufferFrames", Value(512)}, {"sampleRate", Value(44'100)}}));
        CHECK(at(selected, "bufferFrames").asNumber() == 512);
        CHECK(at(selected, "sampleRate").asNumber() == 44'100);
        CHECK(at(selected, "inputLatencyFrames").asNumber() == 512);  // one opened buffer
        const auto checkEarlier = [&client] {
            const Value status = client.ok("engine.status");
            REQUIRE(at(status, "device").kind() == Value::Kind::object);
            CHECK(at(at(status, "device"), "id").asString() == "fake");
            CHECK(at(at(status, "device"), "bufferFrames").asNumber() == 512);
            CHECK(at(at(status, "device"), "sampleRate").asNumber() == 44'100);
            CHECK(status.find("deviceError") == nullptr);
        };
        checkEarlier();
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();

        // 100 is not in the fake's list (64 to 1024).
        CHECK(client.errorOf("engine.select_device",
                             Value(Object{{"id", Value("fake")}, {"bufferFrames", Value(100)}})) == "device_open_failed");
        checkEarlier();
        CHECK(client.errorOf("engine.select_device",
                             Value(Object{{"id", Value("fake")}, {"bufferFrames", Value(0)}})) == "invalid_params");
        checkEarlier();

        // The fake device has no control panel.
        CHECK(client.errorOf("engine.open_control_panel") == "not_supported");
        const Value capabilities = client.ok("engine.capabilities");
        CHECK(at(at(capabilities, "features"), "deviceConfig").asBool());
#if defined(SIANN_ENGINE_WITH_JUCE) && defined(_WIN32)
        CHECK(at(at(capabilities, "features"), "deviceControlPanel").asBool());
#else
        CHECK_FALSE(at(at(capabilities, "features"), "deviceControlPanel").asBool());
#endif
        CHECK_FALSE(at(at(client.ok("engine.devices"), "devices").asArray()[0], "separateInputOutput").asBool());
    }
    CHECK(stopEngine(child) == 0);
}

// No wall-clock race: the backoff is a minute, so the engine never retries on its own
// while the test looks, and the refusals are the fake device's, whichever handle the
// engine makes for it (the backoff's own timing is engine_host_test's, on a manual clock).
TEST_CASE("a selected fake device that refuses to open shows device_open_failed, then opens when selected again",
          "[engine][launch][devices]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--fake-open-failures", "2", "--device-backoff",
                                                                       "60000:60000:60000"}));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const auto checkDown = [&] {
            const Value down = client.ok("engine.status");
            CHECK(at(down, "device").kind() == Value::Kind::null);
            CHECK(at(at(down, "deviceError"), "code").asString() == "device_open_failed");
            CHECK(client.errorOf("transport.play") == "no_device");
        };
        checkDown();  // the launch's open was refused

        // A newly made handle finds the device still held.
        CHECK(client.errorOf("engine.select_device", idParams("fake")) == "device_open_failed");
        checkDown();

        const Value selected = client.ok("engine.select_device", idParams("fake"));
        CHECK(at(selected, "id").asString() == "fake");
        const Value recovered = client.ok("engine.status");
        CHECK(at(at(recovered, "device"), "id").asString() == "fake");
        CHECK(recovered.find("deviceError") == nullptr);
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("session.open serves another bundle, plays it and releases the first bundle's lock",
          "[engine][launch][session]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path first = dir.path() / "A.siann";
    const fs::path second = dir.path() / "B.siann";
    writeBundle(first, dir.path());
    writeBundle(second, dir.path());
    {
        session::Session b = session::Session::open(second);  // B differs from A by one track
        b.commit({live_rig::cmd(live_rig::addTrack("trk_c"))}, "test", "2026-11-09T00:00:00Z");
    }
    const std::string hashOfA = documentHashOf(first);
    const std::string hashOfB = documentHashOf(second);
    REQUIRE(hashOfA != hashOfB);

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(first));
    const Value ready = readyLine(child);
    const auto pid = static_cast<std::int64_t>(at(ready, "pid").asNumber());
    {
        EngineClient client(ready);
        CHECK(at(client.ok("session.sync"), "documentHash").asString() == hashOfA);
        CHECK_THROWS_AS(session::Session::open(first), session::SessionError);  // the engine holds A

        const Value opened = client.ok("session.open", Value(Object{{"path", Value(utf8(second))}}));
        const std::string sessionId = at(opened, "sessionId").asString();
        CHECK(sessionId != at(ready, "sessionId").asString());
        CHECK(at(opened, "documentHash").asString() == hashOfB);
        CHECK(client.errorOf("session.inspect") == "session_mismatch");  // the old id
        client.useSession(sessionId);
        const Value synced = client.ok("session.sync");
        CHECK(at(synced, "documentHash").asString() == hashOfB);

        // B's lock names the engine; A's is gone, so this process can open A.
        const Value lock = json::parse(io::readFile(second / "lock"));
        CHECK(static_cast<std::int64_t>(at(lock, "pid").asNumber()) == pid);
        CHECK_FALSE(fs::exists(first / "lock"));
        {
            const session::Session reopened = session::Session::open(first);
            CHECK(hash::formatHash(reopened.history().head().envelope.documentHash) == hashOfA);
        }

        // The device stayed: B plays on it.
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "id").asString() == "fake");
        CHECK(status.find("deviceError") == nullptr);
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
        const MeterFrame metered = client.frameWhere([](const MeterFrame& f) {
            return f.playing && f.entries.size() == 4;  // master and B's three tracks
        });
        CHECK(metered.epoch != 0);
    }
    CHECK(stopEngine(child) == 0);
    CHECK_FALSE(fs::exists(second / "lock"));
}

// m5b-engine-project-media (Protocol v0 item 27, Jobs v0 import).
TEST_CASE("session.create rebinds the engine to a new bundle at the device rate and media.import fills its pool",
          "[engine][launch][session][media]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path first = dir.path() / "A.siann";
    const fs::path created = dir.path() / "Fresh.siann";
    writeBundle(first, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(first));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const std::int64_t deviceRate =
            static_cast<std::int64_t>(at(at(client.ok("engine.status"), "device"), "sampleRate").asNumber());
        const Value made = client.ok("session.create", Value(Object{{"path", Value(utf8(created))}}));
        CHECK(at(made, "revision").asString() == "r1");
        client.useSession(at(made, "sessionId").asString());

        // The old bundle's lock is gone; the new one is held by the engine.
        CHECK_FALSE(fs::exists(first / "lock"));
        CHECK(fs::exists(created / "lock"));
        const Value synced = client.ok("session.sync");
        const Value& root = at(at(synced, "chunk"), "root");
        CHECK(at(root, "name").asString() == "Fresh");
        CHECK(static_cast<std::int64_t>(at(root, "sampleRate").asNumber()) == deviceRate);
        CHECK(at(at(synced, "chunk"), "media").asArray().empty());

        // The device stayed and plays the new, empty session.
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "id").asString() == "fake");
        CHECK(status.find("deviceError") == nullptr);
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
        client.ok("transport.stop");

        // A WAV the test wrote, at another rate: imported as a job, a clip-less media.
        const fs::path wav = dir.path() / "Drum Loop.wav";
        media::AudioBuffer loop = live_rig::distinct(2, 44'100);
        loop.info.sampleRate = 44'100;
        io::writeFileAtomic(wav, media::encodeWavFloat32(loop));
        const Value queued = client.ok("media.import",
                                       Value(Object{{"path", Value(utf8(wav))}, {"clientImportId", Value("imp-1")}}));
        const Value jobParams(Object{{"jobId", at(queued, "jobId")}});
        Value status2;
        for (int i = 0; i < 10'000; ++i) {  // polls the job; each poll is a round trip
            status2 = client.ok("job.status", jobParams);
            const std::string state = at(status2, "state").asString();
            if (state == "done" || state == "failed") {
                break;
            }
        }
        INFO(jcs::canonicalize(status2));
        REQUIRE(at(status2, "state").asString() == "done");
        const Value& result = at(status2, "result");
        CHECK(at(result, "mediaId").asString() == "med_1");
        CHECK(at(result, "name").asString() == "Drum Loop.wav");
        CHECK(at(result, "converted").asBool() == (deviceRate != 44'100));

        const Value after = client.ok("session.sync");
        const auto& pool = at(at(after, "chunk"), "media").asArray();
        REQUIRE(pool.size() == 1);
        CHECK(at(pool[0], "id").asString() == "med_1");
        CHECK(at(pool[0], "name").asString() == "Drum Loop.wav");
        CHECK(at(at(after, "chunk"), "clips").asArray().empty());
        CHECK(at(after, "revision").asString() == "r2");
    }
    CHECK(stopEngine(child) == 0);
    CHECK_FALSE(fs::exists(created / "lock"));
    const session::Session reopened = session::Session::open(created);
    CHECK(reopened.history().head().document.media("med_1") != nullptr);
}

TEST_CASE("a second engine on a served bundle exits with session_locked; a third launches once the first ends",
          "[engine][launch][session]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess first(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(first);
    {
        PipedProcess second(SIANN_ENGINE_EXE, launchArgs(bundle));
        CHECK(second.wait() == 1);
        CHECK(second.stdoutText().empty());
        CHECK(errorCode(second) == "session_locked");
    }
    {
        // session.open on a bundle another process holds answers session_locked.
        const fs::path other = dir.path() / "Other.siann";
        writeBundle(other, dir.path());
        const session::Session held = session::Session::open(other);
        EngineClient client(ready);
        const std::string hashBefore = at(client.ok("session.sync"), "documentHash").asString();
        CHECK(client.errorOf("session.open", Value(Object{{"path", Value(utf8(other))}})) == "session_locked");
        CHECK(client.errorOf("session.open", Value(Object{{"path", Value(utf8(bundle))}})) == "session_locked");
        CHECK(at(client.ok("session.sync"), "documentHash").asString() == hashBefore);  // the old session's id serves
    }
    CHECK(stopEngine(first) == 0);

    PipedProcess third(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value thirdReady = readyLine(third);
    CHECK(at(thirdReady, "schema").asString() == "siann.engine.ready.v0");
    CHECK(stopEngine(third) == 0);
}

TEST_CASE("a bundle whose media file was removed plays once a commit removes the clips naming it",
          "[engine][launch][retry]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    for (const fs::directory_entry& entry : fs::recursive_directory_iterator(bundle / "media")) {
        if (entry.is_regular_file()) {
            fs::remove(entry.path());
            break;  // the bundle has one media file, med_st's
        }
    }
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value broken = client.ok("engine.status");
        CHECK(at(broken, "device").kind() == Value::Kind::null);
        CHECK(at(at(broken, "deviceError"), "code").asString() == "media_missing");
        CHECK(client.errorOf("transport.play") == "no_device");

        client.ok("command.execute",
                  Value(Object{{"commands", Value(json::Array{json::parse(R"({"op":"clip.remove","clipId":"clp_a"})"),
                                                              json::parse(R"({"op":"clip.remove","clipId":"clp_b"})")})}}));
        const Value repaired = client.waitForDevice();
        CHECK(at(at(repaired, "device"), "id").asString() == "fake");
        CHECK(repaired.find("deviceError") == nullptr);
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("every build accepts --owner-window, used or not", "[engine][launch]") {
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), {"--owner-window", "4242"}));
    readyLine(child);
    CHECK(stopEngine(child) == 0);
}

// m4-plugin-node: editors open through the protocol (Protocol v0 item 19).
Value trackAddCommand(const std::string& trackId) {
    return Value(Object{{"commands", Value(json::Array{Value(Object{{"op", Value("track.add")},
                                                              {"trackId", Value(trackId)},
                                                              {"name", Value(trackId)},
                                                              {"channels", Value(2)}})})}});
}

Value instantiateParams(const std::string& format, const std::string& path) {
    return Value(Object{{"trackId", Value("trk_1")},
                        {"index", Value(0)},
                        {"descriptor", Value(Object{{"format", Value(format)}, {"path", Value(path)}})}});
}

TEST_CASE("the --open-editor flag is a usage error now", "[engine][launch]") {
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"),
                                                  {"--open-editor", utf8(dir.path() / "missing.vst3")}));
    CHECK(child.wait() == 1);
    CHECK(child.stdoutText().empty());
    CHECK(errorCode(child) == "usage");
}

// m5-shell-hardening: the shell's bounded-quit e2e needs an engine that ignores
// what stops it, and a shipped shell must not be able to ask for one.
TEST_CASE("the test-wedge option is a usage error without SIANN_SHELL_TEST=1", "[engine][launch]") {
    TempDir dir;
    for (const char* value : {"", "0", "true"}) {
        INFO("SIANN_SHELL_TEST=" << value);
        const ScopedEnv env("SIANN_SHELL_TEST", value);
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), {"--test-wedge"}));
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        CHECK(errorCode(child) == "usage");
    }
    CHECK_FALSE(fs::exists(dir.path() / "Song.siann"));
}

TEST_CASE("with SIANN_SHELL_TEST=1 the test-wedge option serves and ignores stdin EOF and SIGTERM",
          "[engine][launch]") {
    ix::initNetSystem();
    TempDir dir;
    const ScopedEnv env("SIANN_SHELL_TEST", "1");
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), {"--test-wedge"}));
    const Value ready = readyLine(child);
    child.closeStdin();
#if !defined(_WIN32)
    // On Windows a SIGTERM from Node is TerminateProcess; on POSIX the engine catches it.
    REQUIRE(::kill(static_cast<pid_t>(child.pid()), SIGTERM) == 0);
#endif
    // An unstopped engine exits within a tick or two of EOF; this one must not exit at all.
    CHECK_FALSE(child.waitFor(std::chrono::milliseconds(1'000)).has_value());
    {
        // Still serving after EOF.
        WsClient ws(static_cast<std::uint16_t>(at(ready, "port").asNumber()));
        REQUIRE(ws.start());
        CHECK(at(ws.call(authFrame(at(ready, "token").asString())), "ok").asBool());
    }
    CHECK_FALSE(child.waitFor(std::chrono::milliseconds(0)).has_value());
    child.kill();
}

TEST_CASE("an editor that cannot open is an error of the method, the engine serves on", "[engine][launch]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        client.ok("command.execute", trackAddCommand("trk_1"));
        const Value missing = client.ok("plugin.instantiate", instantiateParams("vst3", utf8(dir.path() / "missing.vst3")));
        CHECK(at(missing, "state").asString() == "failed");
#if defined(SIANN_ENGINE_WITH_JUCE)
        CHECK(at(at(missing, "error"), "code").asString() == "plugin_not_registered");
#else
        CHECK(at(at(missing, "error"), "code").asString() == "no_plugin_host");
#endif
        CHECK(client.errorOf("plugin.open_editor", Value(Object{{"slotId", Value("slt_9")}})) == "not_found");
        CHECK(client.ok("engine.status").kind() == Value::Kind::object);
    }
    CHECK(stopEngine(child) == 0);
}

// m4-crash-recovery ("Production-level criteria": plugin crash during playback). The
// hostile plugin aborts at its "crash" event; the shell's restart is a relaunch here,
// and the Playwright e2e (app/test/e2e/crash.spec.ts) proves the shell's side.

// The crash parameter's id as the hostile plugin's parameter list reports it, read
// in this process. The e2e hard-codes it; this checks the plugin's documented
// 9000 - 11 * index.
std::string hostileCrashParameterId() {
    host::ClapPluginHost clap;
    const auto probed = clap.scanPath(SIANN_HOSTILE_PLUGIN_CLAP);
    REQUIRE(probed.size() == 1);
    auto instance = clap.instantiate(probed[0], 48'000, 256);
    const auto parameters = instance->control().parameters();
    for (std::size_t i = 0; i < parameters.size(); ++i) {
        if (parameters[i].name == "crash") {
            CHECK(parameters[i].id == std::to_string(9000 - 11 * static_cast<int>(i)));
            CHECK(parameters[i].id == "8890");  // app/test/e2e/crash.spec.ts
            return parameters[i].id;
        }
    }
    FAIL("the hostile plugin has no crash parameter");
    return {};
}

Value hostileInstantiateParams(const std::string& trackId = "trk_a") {
    return Value(Object{{"trackId", Value(trackId)},
                        {"index", Value(0)},
                        {"descriptor", Value(Object{{"format", Value("clap")}, {"path", Value(SIANN_HOSTILE_PLUGIN_CLAP)}})}});
}

const Value* pluginEntry(const Value& status, const std::string& slotId) {
    for (const Value& entry : at(status, "plugins").asArray()) {
        if (at(entry, "slotId").asString() == slotId) {
            return &entry;
        }
    }
    return nullptr;
}

// What a crashed engine leaves: an exit code of the abort, no dialog text.
void checkCrashed(PipedProcess& child) {
    const std::optional<int> code = child.waitFor(std::chrono::seconds(30));
    if (!code) {
        child.kill();
        FAIL("the engine did not end after the crash: a dialog may hold it");
    }
#if defined(_WIN32)
    // abort(), with no "abort() has been called" box and no fast fail: also from the
    // desktop-release engine (static CRT), whose main() turns the flags off in the
    // shared Universal CRT the hostile plugin links (disableCrashDialogs).
    CHECK(*code == 3);
#else
    CHECK(*code != 0);  // SIGABRT
#endif
    const std::string err = child.stderrText();
    INFO("stderr: " << err);
    CHECK(err.find("abort() has been called") == std::string::npos);
    CHECK(err.find("Debug Error") == std::string::npos);
#if defined(_WIN32)
    // The hostile plugin turns off no dialog itself; it reports what the process had
    // when its entry was initialized. PipedProcess starts the engine with the default
    // error mode, so these are the flags the engine's main() set before the plugin
    // loaded (acceptance item 3).
    const std::string marker = "siann_hostile_plugin: crash; at load errorMode 0x";
    const std::size_t found = err.find(marker);
    REQUIRE(found != std::string::npos);
    const std::size_t modeAt = found + marker.size();
    const unsigned long errorMode = std::stoul(err.substr(modeAt, 8), nullptr, 16);
    const std::string abortMarker = " abortBehavior 0x";
    REQUIRE(err.compare(modeAt + 8, abortMarker.size(), abortMarker) == 0);
    const unsigned long abortBehavior = std::stoul(err.substr(modeAt + 8 + abortMarker.size(), 8), nullptr, 16);
    CHECK((errorMode & SEM_FAILCRITICALERRORS) != 0);
    CHECK((errorMode & SEM_NOGPFAULTERRORBOX) != 0);
    // The plugin's flags are the shared Universal CRT's: the engine's own with a
    // shared CRT, set by main() through ucrtbase.dll with a static one.
    CHECK((abortBehavior & _WRITE_ABORT_MSG) == 0);
    CHECK((abortBehavior & _CALL_REPORTFAULT) == 0);
#endif
}

// The relaunch: the last durable revision, stopped, the slot running, and playing
// does not crash again (the trigger was never durable).
void checkRecovered(const fs::path& bundle, const fs::path& registry, const std::string& slotId,
                    const std::string& revision, const std::string& documentHash) {
    // The approval the crashed engine kept: the relaunch loads the slot without one.
    PipedProcess restarted(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-registry", utf8(registry)}));
    const Value ready = readyLine(restarted);
    {
        EngineClient client(ready);
        const Value sync = client.ok("session.sync");
        CHECK(at(sync, "revision").asString() == revision);
        CHECK(at(sync, "documentHash").asString() == documentHash);
        const Value status = client.ok("engine.status");
        CHECK_FALSE(at(status, "playing").asBool());
        const Value* slot = pluginEntry(status, slotId);
        REQUIRE(slot != nullptr);
        CHECK(at(*slot, "state").asString() == "running");
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
        CHECK(at(*pluginEntry(client.ok("engine.status"), slotId), "state").asString() == "running");
    }
    CHECK(stopEngine(restarted) == 0);
}

TEST_CASE("a plugin crash during playback ends the engine, and the relaunch recovers the session",
          "[engine][launch][crash]") {
    ix::initNetSystem();
    const std::string crashId = hostileCrashParameterId();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const fs::path registry = dir.path() / "plugin-registry.json";
    writeBundle(bundle, dir.path());
    std::string slotId;
    std::string revision;
    std::string documentHash;
    {
        PipedProcess crashed(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-registry", utf8(registry)}));
        const Value ready = readyLine(crashed);
        {
            EngineClient client(ready);
            client.ok("plugin.approve", approveParams("clap", SIANN_HOSTILE_PLUGIN_CLAP));
            const Value loaded = client.ok("plugin.instantiate", hostileInstantiateParams());
            REQUIRE(at(loaded, "state").asString() == "done");
            slotId = at(at(loaded, "result"), "slotId").asString();
            const Value inspect = client.ok("session.inspect");
            revision = at(inspect, "revision").asString();
            documentHash = at(inspect, "documentHash").asString();
            client.ok("transport.play");
            client.waitAdvancing();
            client.send("plugin.set_parameter", Value(Object{{"slotId", Value(slotId)},
                                                             {"paramId", Value(crashId)},
                                                             {"value", Value(1)}}));
            CHECK(client.waitClosed());
        }
        checkCrashed(crashed);
    }
    checkRecovered(bundle, registry, slotId, revision, documentHash);
}

TEST_CASE("a crash asked for while stopped lands at the first block played, and the relaunch recovers",
          "[engine][launch][crash]") {
    ix::initNetSystem();
    const std::string crashId = hostileCrashParameterId();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const fs::path registry = dir.path() / "plugin-registry.json";
    writeBundle(bundle, dir.path());
    std::string slotId;
    std::string revision;
    std::string documentHash;
    {
        PipedProcess crashed(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-registry", utf8(registry)}));
        const Value ready = readyLine(crashed);
        {
            EngineClient client(ready);
            client.ok("plugin.approve", approveParams("clap", SIANN_HOSTILE_PLUGIN_CLAP));
            const Value loaded = client.ok("plugin.instantiate", hostileInstantiateParams());
            REQUIRE(at(loaded, "state").asString() == "done");
            slotId = at(at(loaded, "result"), "slotId").asString();
            const Value inspect = client.ok("session.inspect");
            revision = at(inspect, "revision").asString();
            documentHash = at(inspect, "documentHash").asString();
            const Value set = client.ok("plugin.set_parameter", Value(Object{{"slotId", Value(slotId)},
                                                                             {"paramId", Value(crashId)},
                                                                             {"value", Value(1)}}));
            CHECK(at(set, "value").asNumber() == 1);
            // Stopped, no block runs the plugin: the engine serves on. The fake device's
            // callbacks run meanwhile (the change reaches the node), so the status
            // replies, each a tick apart, give them time to.
            for (int i = 0; i < 20; ++i) {
                CHECK_FALSE(at(client.ok("engine.status"), "playing").asBool());
            }
            client.send("transport.play");
            CHECK(client.waitClosed());
        }
        checkCrashed(crashed);
    }
    checkRecovered(bundle, registry, slotId, revision, documentHash);
}

#if defined(SIANN_ENGINE_WITH_JUCE)

// The maintainer's VST3 restarts with the session (follow-ups, "Before M5: the M4
// exit's third-party restart"). The plugin named by SIANN_TEST_VST3 is in slot A
// with one parameter moved, the hostile plugin in slot B; the hostile plugin's crash
// ends the engine, and the relaunch brings slot A back from its state blob. The
// moved parameter is in that blob: a live plugin.set_parameter is not durable
// (Protocol v0 item 20), so a crash would drop it. Unset, the case skips, as the
// hosting tests' third-party cases do.

std::optional<std::string> environmentValue(const char* name) {
#if defined(_MSC_VER)
    char* value = nullptr;
    std::size_t size = 0;
    if (_dupenv_s(&value, &size, name) != 0 || value == nullptr) {
        return std::nullopt;
    }
    std::string result(value);
    std::free(value);
#else
    const char* value = std::getenv(name);
    if (value == nullptr) {
        return std::nullopt;
    }
    std::string result(value);
#endif
    if (result.empty()) {
        return std::nullopt;
    }
    return result;
}

// The state slot A starts from, made in this process: the plugin's own, with its
// first automatable parameter that takes a new value moved to the far end of its
// range (a stepped parameter snaps anything between steps). A fresh instance
// loading the state reads the moved value back, so the blob carries it.
struct MovedState {
    std::string bytes;
    std::string parameterName;
    double movedTo = 0.0;
};

MovedState thirdPartyStateWithOneParameterMoved(const std::string& path) {
    host::MainThreadLoop loop;
    host::JucePluginHost juce;
    const auto descriptors = juce.scanPath(path);
    REQUIRE_FALSE(descriptors.empty());
    auto instance = juce.instantiate(descriptors.front(), 48'000, hosting_test::blockFrames);
    const auto parameters = instance->control().parameters();
    int moved = -1;
    MovedState out;
    for (std::size_t i = 0; i < parameters.size() && moved < 0; ++i) {
        if (!parameters[i].automatable) {
            continue;
        }
        const int index = static_cast<int>(i);
        const double before = instance->control().getParameter(index);
        instance->control().setParameter(index, before < 0.5 ? 1.0 : 0.0);
        if (std::abs(instance->control().getParameter(index) - before) > 1e-3) {
            moved = index;
            out.parameterName = parameters[i].name;
            out.movedTo = instance->control().getParameter(index);
        }
    }
    REQUIRE(moved >= 0);
    hosting_test::runBlocks(*instance);  // a processor that learns values in process() has them
    const std::vector<std::uint8_t> state = instance->control().getState();
    REQUIRE_FALSE(state.empty());
    out.bytes.assign(state.begin(), state.end());

    auto restored = juce.instantiate(descriptors.front(), 48'000, hosting_test::blockFrames);
    INFO("parameter " << out.parameterName);
    REQUIRE(std::abs(restored->control().getParameter(moved) - out.movedTo) > 1e-3);  // not the default
    restored->control().setState(state);
    REQUIRE(restored->control().getParameter(moved) == Catch::Approx(out.movedTo).margin(1e-3));
    return out;
}

TEST_CASE("a third-party plugin beside a crashing one comes back running with its parameter and latency",
          "[engine][launch][crash][thirdparty]") {
    const std::optional<std::string> path = environmentValue("SIANN_TEST_VST3");
    if (!path) {
        SKIP("set SIANN_TEST_VST3 to a .vst3 bundle");
    }
    if (!fs::exists(fs::path(*path))) {
        FAIL("SIANN_TEST_VST3 points at a missing file: " << *path);
    }
    ix::initNetSystem();
    const std::string crashId = hostileCrashParameterId();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const fs::path registry = dir.path() / "plugin-registry.json";
    writeBundle(bundle, dir.path());

    const MovedState moved = thirdPartyStateWithOneParameterMoved(*path);
    INFO("SIANN_TEST_VST3 " << *path << ", parameter " << moved.parameterName << " at " << moved.movedTo);
    const std::string blob = hash::formatHash(hash::sha256(moved.bytes));
    const fs::path blobFile = bundle / "blobs" / blob.substr(7);
    io::createDirectoriesDurable(blobFile.parent_path());
    io::writeFileAtomic(blobFile, moved.bytes);

    std::string slotA;
    std::string slotB;
    std::string revision;
    std::string documentHash;
    double latencyFrames = -1;
    {
        PipedProcess crashed(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-registry", utf8(registry)}));
        const Value ready = readyLine(crashed);
        {
            EngineClient client(ready);
            client.ok("plugin.approve", approveParams("vst3", *path));
            client.ok("plugin.approve", approveParams("clap", SIANN_HOSTILE_PLUGIN_CLAP));
            const Value thirdParty = client.ok(
                "plugin.instantiate",
                Value(Object{{"trackId", Value("trk_a")},
                             {"index", Value(0)},
                             {"descriptor", Value(Object{{"format", Value("vst3")}, {"path", Value(*path)}})},
                             {"stateBlob", Value(blob)}}));
            REQUIRE(at(thirdParty, "state").asString() == "done");
            slotA = at(at(thirdParty, "result"), "slotId").asString();
            CHECK(at(at(thirdParty, "result"), "stateBlob").asString() == blob);
            latencyFrames = at(at(thirdParty, "result"), "latencyFrames").asNumber();

            const Value hostile = client.ok("plugin.instantiate", hostileInstantiateParams("trk_b"));
            REQUIRE(at(hostile, "state").asString() == "done");
            slotB = at(at(hostile, "result"), "slotId").asString();

            const Value inspect = client.ok("session.inspect");
            revision = at(inspect, "revision").asString();
            documentHash = at(inspect, "documentHash").asString();
            const Value status = client.ok("engine.status");
            const Value* entry = pluginEntry(status, slotA);
            REQUIRE(entry != nullptr);
            CHECK(at(*entry, "state").asString() == "running");
            CHECK(at(*entry, "latencyFrames").asNumber() == latencyFrames);

            client.ok("transport.play");
            client.waitAdvancing();
            client.send("plugin.set_parameter", Value(Object{{"slotId", Value(slotB)},
                                                             {"paramId", Value(crashId)},
                                                             {"value", Value(1)}}));
            CHECK(client.waitClosed());
        }
        checkCrashed(crashed);
    }

    // The relaunch: the last durable revision, so slot A names the moved state's blob
    // (the document hash covers it), and the blob is unchanged on disk. No method
    // reads a parameter back yet, so the value is checked through the blob: this
    // process read the moved value back from the bytes the engine loads.
    PipedProcess restarted(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-registry", utf8(registry)}));
    const Value ready = readyLine(restarted);
    {
        EngineClient client(ready);
        const Value sync = client.ok("session.sync");
        CHECK(at(sync, "revision").asString() == revision);
        CHECK(at(sync, "documentHash").asString() == documentHash);
        const Value status = client.ok("engine.status");
        CHECK_FALSE(at(status, "playing").asBool());
        const Value* entry = pluginEntry(status, slotA);
        REQUIRE(entry != nullptr);
        CHECK(at(*entry, "state").asString() == "running");
        CHECK(at(*entry, "format").asString() == "vst3");
        CHECK(at(*entry, "latencyFrames").asNumber() == latencyFrames);
        const Value* hostileEntry = pluginEntry(status, slotB);
        REQUIRE(hostileEntry != nullptr);
        CHECK(at(*hostileEntry, "state").asString() == "running");
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
        const Value playing = client.ok("engine.status");
        CHECK(at(*pluginEntry(playing, slotA), "state").asString() == "running");
        CHECK(at(*pluginEntry(playing, slotA), "latencyFrames").asNumber() == latencyFrames);
    }
    CHECK(stopEngine(restarted) == 0);
    CHECK(io::readFile(blobFile) == moved.bytes);
}

TEST_CASE("the desktop engine opens the default output device, or says why not", "[engine][transport][juce]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, bareArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value status = client.ok("engine.status");
        if (at(status, "device").kind() == Value::Kind::object) {
            CHECK(at(at(status, "device"), "id").asString() == "default");
            CHECK(at(at(status, "device"), "sampleRate").asNumber() > 0);
        } else {
            const std::string code = at(at(status, "deviceError"), "code").asString();
            CHECK((code == "no_device" || code == "device_open_failed"));
        }
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("the desktop engine opens an editor through plugin.open_editor and still serves", "[engine][launch][juce]") {
    if (!displayAvailable()) {
        SKIP("no display: set DISPLAY or run under xvfb-run");
    }
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const std::optional<std::string> line = child.firstLine();
    REQUIRE(line.has_value());
    const Value ready = json::parse(*line);
    CHECK(at(ready, "schema").asString() == engine_app::kReadySchema);
    {
        EngineClient client(ready);
        client.ok("command.execute", trackAddCommand("trk_1"));
        client.ok("plugin.approve", approveParams("vst3", SIANN_TEST_PLUGIN_VST3));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("vst3", SIANN_TEST_PLUGIN_VST3));
        REQUIRE(at(loaded, "state").asString() == "done");
        const std::string slotId = at(at(loaded, "result"), "slotId").asString();
        CHECK(at(at(at(loaded, "result"), "capabilities"), "editor").asBool());
        const Value opened = client.ok("plugin.open_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK(at(opened, "editorOpen").asBool());
        CHECK(at(opened, "nativeHandle").asString() != "0");
        const Value closed = client.ok("plugin.close_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK_FALSE(at(closed, "editorOpen").asBool());
    }
    CHECK(stopEngine(child) == 0);
    // The plugin prints a line to stdout when it loads: the handshake stays the
    // first and only stdout line, the plugin's output goes to stderr.
    CHECK(child.stdoutText() == *line + "\n");
    CHECK(child.stderrText().find("siann_test_plugin: loaded") != std::string::npos);
}

// m5-clap-editor-window (Protocol v0 item 19): the desktop engine hands
// ClapPluginHost a window factory, so a CLAP slot's editor opens and closes
// through the protocol like a VST3's.
namespace {

// Opens and closes the editor of a CLAP plugin the engine has registered.
void openAndCloseClapEditor(const std::vector<std::string>& extraArgs, const std::string& path) {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), extraArgs));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        client.ok("command.execute", trackAddCommand("trk_1"));
        client.ok("plugin.approve", approveParams("clap", path));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("clap", path));
        REQUIRE(at(loaded, "state").asString() == "done");
        const std::string slotId = at(at(loaded, "result"), "slotId").asString();
        CHECK(at(at(at(loaded, "result"), "capabilities"), "editor").asBool());
        const Value opened = client.ok("plugin.open_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK(at(opened, "editorOpen").asBool());
        CHECK(at(opened, "nativeHandle").asString() != "0");
        const Value again = client.ok("plugin.open_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK(at(again, "nativeHandle").asString() == at(opened, "nativeHandle").asString());
        const Value closed = client.ok("plugin.close_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK_FALSE(at(closed, "editorOpen").asBool());
        CHECK(at(closed, "nativeHandle").asString() == "0");
        CHECK(client.ok("engine.status").kind() == Value::Kind::object);
    }
    CHECK(stopEngine(child) == 0);
}

}  // namespace

TEST_CASE("the desktop engine opens a CLAP editor through plugin.open_editor and still serves",
          "[engine][launch][juce]") {
    if (!displayAvailable()) {
        SKIP("no display: set DISPLAY or run under xvfb-run");
    }
    openAndCloseClapEditor({}, SIANN_TEST_PLUGIN_CLAP);
}

// The maintainer's CLAP (Surge XT's .clap, runbook): the same, through the method.
TEST_CASE("the maintainer's CLAP opens its editor through plugin.open_editor", "[engine][launch][juce][thirdparty]") {
    const std::optional<std::string> path = environmentValue("SIANN_TEST_CLAP");
    if (!path) {
        SKIP("set SIANN_TEST_CLAP to a .clap");
    }
    if (!fs::exists(fs::path(*path))) {
        FAIL("SIANN_TEST_CLAP points at a missing file: " << *path);
    }
    if (!displayAvailable()) {
        SKIP("no display: set DISPLAY or run under xvfb-run");
    }
    INFO("SIANN_TEST_CLAP " << *path);
    openAndCloseClapEditor({"--plugin-dir", utf8(fs::path(*path).parent_path())}, *path);
}

// m4-juce-formats: what an agent learns about the JUCE formats (Protocol v0 items
// 14, 18 and 19). The flags are the six PluginHost names; siann_test_plugin's
// values come from its CMake declaration (NEEDS_MIDI_OUTPUT, an editor, one input
// bus) and from what JUCE's hosting passes on (parameters per block, latency
// reported when it changes).
TEST_CASE("the desktop engine lists its JUCE formats and a VST3's capability flags", "[engine][launch][juce]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value capabilities = client.ok("engine.capabilities");
        const Value& plugins = at(at(capabilities, "features"), "plugins");
        std::set<std::string> formats;
        for (const Value& format : at(plugins, "formats").asArray()) {
            formats.insert(format.asString());
        }
#if defined(__APPLE__)
        CHECK(formats == std::set<std::string>{"au", "clap", "vst3"});
#else
        CHECK(formats == std::set<std::string>{"clap", "vst3"});
#endif
        CHECK(jcs::canonicalize(at(plugins, "flags")) ==
              R"(["sampleAccurateParameters","midiInput","midiOutput","sidechain","variableLatency","editor"])");

        client.ok("command.execute", trackAddCommand("trk_1"));
        client.ok("plugin.approve", approveParams("vst3", SIANN_TEST_PLUGIN_VST3));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("vst3", SIANN_TEST_PLUGIN_VST3));
        REQUIRE(at(loaded, "state").asString() == "done");
        const Value& result = at(loaded, "result");
        const std::string slotId = at(result, "slotId").asString();
        const std::string expected =
            R"({"editor":true,"midiInput":false,"midiOutput":true,"sampleAccurateParameters":false,)"
            R"("sidechain":false,"variableLatency":true})";
        CHECK(jcs::canonicalize(at(result, "capabilities")) == expected);
        CHECK(at(result, "latencyFrames").asNumber() == 64);

        const Value status = client.ok("engine.status");
        const Value* entry = nullptr;
        for (const Value& plugin : at(status, "plugins").asArray()) {
            if (at(plugin, "slotId").asString() == slotId) {
                entry = &plugin;
            }
        }
        REQUIRE(entry != nullptr);
        CHECK(at(*entry, "format").asString() == "vst3");
        CHECK(jcs::canonicalize(at(*entry, "capabilities")) == expected);
        CHECK(at(*entry, "latencyFrames").asNumber() == 64);

        // LV2 through JUCE stays off (ADR-0018, Amendment 2): no host takes it.
        const Value lv2 = client.ok("plugin.instantiate", instantiateParams("lv2", utf8(dir.path() / "any.lv2")));
        CHECK(at(lv2, "state").asString() == "failed");
        CHECK(at(at(lv2, "error"), "code").asString() == "no_plugin_host");
    }
    CHECK(stopEngine(child) == 0);
}

// m6a-precision (architecture spec, "Precision contract", M6a amendments 2 and
// 3): a lane on a VST3's parameter, rendered through render.start, lands at the
// first block start at or after its point. Measured on siann_test_plugin's
// "gain" (0 to 1) over DC; the plugin applies it to its delayed output, so a
// value it takes at timeline sample t shows at rendered sample t - 64 (its
// latency, which the render compensates). The render's block is 512 frames
// (Jobs v0).
TEST_CASE("a VST3 lane rendered by render.start lands block-accurately", "[engine][launch][juce][precision]") {
    std::string gainId;
    {
        host::MainThreadLoop loop;
        host::JucePluginHost juce;
        const auto probed = juce.scanPath(SIANN_TEST_PLUGIN_VST3);
        REQUIRE(probed.size() == 1);
        auto instance = juce.instantiate(probed[0], 48'000, 512);
        const auto parameters = instance->control().parameters();
        for (const auto& parameter : parameters) {
            if (parameter.name == "gain") {
                gainId = parameter.id;
            }
        }
        REQUIRE_FALSE(gainId.empty());
    }
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    constexpr std::int64_t frames = 24'000;
    constexpr float dc = 0.5f;
    {
        session::Session s =
            session::Session::create(bundle, model::Document::create("Song", 48'000), "test", "2026-12-05T00:00:00Z");
        media::AudioBuffer level;
        level.info = media::AudioInfo{2, 48'000, frames + 4'096};
        level.samples.assign(static_cast<std::size_t>(level.info.frames) * 2, dc);
        const fs::path wav = dir.path() / "dc.wav";
        io::writeFileAtomic(wav, media::encodeWavFloat32(level));
        session::importMedia(s, wav, "med_dc", "test", "2026-12-05T00:00:00Z");
        for (const std::string& json :
             {live_rig::addTrack("trk_1"), live_rig::place("clp_dc", "trk_1", "med_dc", 0, 0, frames + 4'096)}) {
            s.commit({live_rig::cmd(json)}, "test", "2026-12-05T00:00:00Z");
        }
    }
    const std::int64_t n = 10'037;  // a step at n; the render's blocks start at multiples of 512
    const std::int64_t landing = (n + 511) / 512 * 512;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value capabilities = client.ok("engine.capabilities");
        const Value& precision = at(at(at(capabilities, "features"), "automation"), "precision");
        CHECK(at(precision, "vst3").asString() == "block");
        CHECK(at(precision, "clap").asString() == "sample");
        client.ok("plugin.approve", approveParams("vst3", SIANN_TEST_PLUGIN_VST3));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("vst3", SIANN_TEST_PLUGIN_VST3));
        REQUIRE(at(loaded, "state").asString() == "done");
        const std::string slotId = at(at(loaded, "result"), "slotId").asString();
        const Value lane = json::parse(
            R"({"commands":[{"op":"automation.add_lane","laneId":"aut_1","target":{"ref":"plugin_slot:)" + slotId +
            R"(","param":")" + gainId + R"("},"points":[{"position":")" + std::to_string(n - 1) +
            R"(","value":250000},{"position":")" + std::to_string(n) + R"(","value":750000}]}]})");
        client.ok("command.execute", lane);
        const Value started = client.ok(
            "render.start", Value(Object{{"name", Value("lane")}, {"start", Value("0")}, {"frames", Value(std::to_string(frames))}}));
        const std::string jobId = at(started, "jobId").asString();
        bool done = false;
        for (int i = 0; i < 3'000 && !done; ++i) {
            const std::string state = at(client.ok("job.status", Value(Object{{"jobId", Value(jobId)}})), "state").asString();
            REQUIRE(state != "failed");
            done = state == "done";
        }
        REQUIRE(done);
        const media::AudioBuffer rendered = media::decodeWav(io::readFile(bundle / "renders" / "lane.wav"));
        REQUIRE(rendered.info.frames == frames);
        const auto heard = [&](std::int64_t t) { return rendered.samples[static_cast<std::size_t>((t - 64) * 2)]; };
        // Settled before: 0.25; from the first block start at or after n: 0.75.
        for (std::int64_t t = 2'048; t < frames; ++t) {
            const float expected = dc * (t < landing ? 0.25f : 0.75f);
            if (heard(t) != Catch::Approx(expected)) {
                FAIL("timeline sample " << t << ": " << heard(t) << " is not " << expected);
            }
        }
        CHECK(landing - n < 512);  // late by less than one block
    }
    CHECK(stopEngine(child) == 0);
}

#if defined(_WIN32)

TEST_CASE("the editor belongs to the window named by --owner-window, and the JUCE loop runs it",
          "[engine][launch][juce]") {
    ix::initNetSystem();
    TempDir dir;
    const OwnerWindow owner;
    PipedProcess child(SIANN_ENGINE_EXE,
                       withArgs(launchArgs(dir.path() / "Song.siann"), {"--owner-window", owner.handleArgument()}));
    const Value ready = readyLine(child);
    EngineClient client(ready);
    client.ok("command.execute", trackAddCommand("trk_1"));
    client.ok("plugin.approve", approveParams("vst3", SIANN_TEST_PLUGIN_VST3));
    const Value loaded = client.ok("plugin.instantiate", instantiateParams("vst3", SIANN_TEST_PLUGIN_VST3));
    const std::string slotId = at(at(loaded, "result"), "slotId").asString();
    const Value opened = client.ok("plugin.open_editor", Value(Object{{"slotId", Value(slotId)}}));

    HWND editor = ownedWindow(child.pid(), owner.hwnd());
    CHECK(at(opened, "nativeHandle").asString() == std::to_string(reinterpret_cast<std::uintptr_t>(editor)));
    REQUIRE(editor != nullptr);
    CHECK(IsWindowVisible(editor));
    // Only a thread dispatching messages answers: this fails when main() does not
    // run the loop.
    DWORD_PTR answer = 0;
    CHECK(SendMessageTimeoutW(editor, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, 20'000, &answer) != 0);

    CHECK(stopEngine(child) == 0);
    CHECK_FALSE(IsWindow(editor));
}

TEST_CASE("a CLAP editor belongs to --owner-window and its title bar closes it", "[engine][launch][juce]") {
    ix::initNetSystem();
    TempDir dir;
    const OwnerWindow owner;
    PipedProcess child(SIANN_ENGINE_EXE,
                       withArgs(launchArgs(dir.path() / "Song.siann"), {"--owner-window", owner.handleArgument()}));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        client.ok("command.execute", trackAddCommand("trk_1"));
        client.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("clap", SIANN_TEST_PLUGIN_CLAP));
        REQUIRE(at(loaded, "state").asString() == "done");
        const std::string slotId = at(at(loaded, "result"), "slotId").asString();
        const Value opened = client.ok("plugin.open_editor", Value(Object{{"slotId", Value(slotId)}}));
        REQUIRE(at(opened, "editorOpen").asBool());

        HWND editor = ownedWindow(child.pid(), owner.hwnd());
        REQUIRE(editor != nullptr);
        CHECK(at(opened, "nativeHandle").asString() == std::to_string(reinterpret_cast<std::uintptr_t>(editor)));
        CHECK(IsWindowVisible(editor));

        // The title bar's close button, as a user presses it. Each round trip waits
        // for the engine's loop to answer, so this polls without a fixed sleep.
        PostMessageW(editor, WM_CLOSE, 0, 0);
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(20);
        while (IsWindow(editor) && std::chrono::steady_clock::now() < deadline) {
            DWORD_PTR answer = 0;
            SendMessageTimeoutW(editor, WM_NULL, 0, 0, SMTO_ABORTIFHUNG, 1'000, &answer);
        }
        CHECK_FALSE(IsWindow(editor));

        const Value closed = client.ok("plugin.close_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK_FALSE(at(closed, "editorOpen").asBool());
        CHECK(at(closed, "nativeHandle").asString() == "0");
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        CHECK(client.ok("engine.status").kind() == Value::Kind::object);
    }
    CHECK(stopEngine(child) == 0);
}

#endif  // _WIN32
#endif  // SIANN_ENGINE_WITH_JUCE

#if !defined(SIANN_ENGINE_WITH_JUCE)
// m5-clap-editor-window: the headless engine has no window to embed a CLAP editor
// into (Protocol v0 item 19), so the slot reports no editor and opening one fails.
TEST_CASE("a CLAP editor is editor_failed in the headless engine", "[engine][launch]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        client.ok("command.execute", trackAddCommand("trk_1"));
        client.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("clap", SIANN_TEST_PLUGIN_CLAP));
        REQUIRE(at(loaded, "state").asString() == "done");
        const std::string slotId = at(at(loaded, "result"), "slotId").asString();
        CHECK_FALSE(at(at(at(loaded, "result"), "capabilities"), "editor").asBool());
        CHECK(client.errorOf("plugin.open_editor", Value(Object{{"slotId", Value(slotId)}})) == "editor_failed");
        const Value closed = client.ok("plugin.close_editor", Value(Object{{"slotId", Value(slotId)}}));
        CHECK_FALSE(at(closed, "editorOpen").asBool());
    }
    CHECK(stopEngine(child) == 0);
}
#endif

// ---- the plugin registry at launch (m5-plugin-registry; Protocol v0 items 17 and 21) ----

namespace {

// The entry plugin.registry lists for `path`, or nullptr.
const Value* registryEntry(const Value& listed, const std::string& path) {
    for (const Value& entry : at(listed, "plugins").asArray()) {
        if (fs::path(at(entry, "path").asString()).lexically_normal() == fs::path(path).lexically_normal()) {
            return &entry;
        }
    }
    return nullptr;
}

}  // namespace

TEST_CASE("a --plugin-dir on a UNC path or inside the bundle is a usage error", "[engine][launch][registry]") {
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    for (const std::string& refused :
         {std::string(R"(\\server\share)"), std::string("//server/share/plugins"), utf8(bundle / "plugins")}) {
        INFO(refused);
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-dir", refused}));
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        CHECK(errorCode(child) == "usage");
    }
    PipedProcess bare(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-registry"}));
    CHECK(bare.wait() == 1);
    CHECK(errorCode(bare) == "usage");
    // An ordinary directory, given twice, is no error.
    const fs::path plugins = dir.path() / "plugins";
    fs::create_directories(plugins);
    PipedProcess fine(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--plugin-dir", utf8(plugins), "--plugin-dir",
                                                                      utf8(plugins)}));
    CHECK(at(readyLine(fine), "schema").asString() == engine_app::kReadySchema);
    CHECK(stopEngine(fine) == 0);
}

TEST_CASE("approvals live in the --plugin-registry file and a relaunch loads the slot", "[engine][launch][registry]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const fs::path registry = dir.path() / "settings" / "plugin-registry.json";
    const std::vector<std::string> args = withArgs(launchArgs(bundle), {"--plugin-registry", utf8(registry)});
    std::string slotId;
    {
        PipedProcess child(SIANN_ENGINE_EXE, args);
        const Value ready = readyLine(child);
        {
            EngineClient client(ready);
            // Both --plugin-dir directories were scanned; nothing is approved yet.
            const Value listed = client.ok("plugin.registry");
            for (const auto& [format, path] : testPlugins()) {
                INFO(path);
                const Value* entry = registryEntry(listed, path);
                REQUIRE(entry != nullptr);
                CHECK_FALSE(at(*entry, "approved").asBool());
                CHECK(at(*entry, "uid").kind() == Value::Kind::null);
            }
            CHECK_FALSE(fs::exists(registry));
            client.ok("command.execute", trackAddCommand("trk_1"));
            const Value refused = client.ok("plugin.instantiate", instantiateParams("clap", SIANN_TEST_PLUGIN_CLAP));
            CHECK(at(at(refused, "error"), "code").asString() == "plugin_not_approved");

            const Value approved = client.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
            CHECK(at(approved, "uid").asString() == "org.siann.test-plugin");
            CHECK(fs::exists(registry));  // created by the first approval
            const Value loaded = client.ok("plugin.instantiate", instantiateParams("clap", SIANN_TEST_PLUGIN_CLAP));
            REQUIRE(at(loaded, "state").asString() == "done");
            slotId = at(at(loaded, "result"), "slotId").asString();
        }
        CHECK(stopEngine(child) == 0);
    }
    PipedProcess relaunched(SIANN_ENGINE_EXE, args);
    const Value ready = readyLine(relaunched);
    {
        EngineClient client(ready);
        const Value listed = client.ok("plugin.registry");
        const Value* entry = registryEntry(listed, SIANN_TEST_PLUGIN_CLAP);
        REQUIRE(entry != nullptr);
        CHECK(at(*entry, "approved").asBool());
        CHECK(at(*entry, "uid").asString() == "org.siann.test-plugin");
        const Value status = client.ok("engine.status");
        const Value* slot = pluginEntry(status, slotId);
        REQUIRE(slot != nullptr);
        CHECK(at(*slot, "state").asString() == "running");
    }
    CHECK(stopEngine(relaunched) == 0);
}

// m6c-sidechain end to end: siann_test_plugin's "sidechain" layout (main minus key,
// 64 frames late) on trk_1, keyed by trk_2 through plugin.set_sidechain; both
// tracks carry the same clip and trk_2 outputs to a muted bus, so render.start
// writes silence. Before the key the render is not silent.
TEST_CASE("a keyed CLAP slot rendered by render.start nulls against its key", "[engine][launch][sidechain]") {
    ix::initNetSystem();
    const ScopedEnv layout("SIANN_TEST_PLUGIN_LAYOUT", "sidechain");
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    constexpr std::int64_t frames = 12'000;
    {
        session::Session s =
            session::Session::create(bundle, model::Document::create("Song", 48'000), "test", "2026-12-28T00:00:00Z");
        const fs::path wav = dir.path() / "distinct.wav";
        io::writeFileAtomic(wav, media::encodeWavFloat32(live_rig::distinct(2, frames)));
        session::importMedia(s, wav, "med_d", "test", "2026-12-28T00:00:00Z");
        for (const std::string& json :
             {live_rig::addTrack("trk_1"), live_rig::addTrack("trk_2"),
              live_rig::place("clp_1", "trk_1", "med_d", 0, 0, frames),
              live_rig::place("clp_2", "trk_2", "med_d", 0, 0, frames),
              std::string(R"({"op":"bus.add","busId":"bus_m","name":"Muted"})"),
              std::string(R"({"op":"bus.set_mute","busId":"bus_m","mute":true})"),
              std::string(R"({"op":"track.set_output","trackId":"trk_2","output":{"busId":"bus_m"}})")}) {
            s.commit({live_rig::cmd(json)}, "test", "2026-12-28T00:00:00Z");
        }
    }
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        CHECK(at(at(client.ok("engine.capabilities"), "features"), "sidechain").asBool());
        client.ok("plugin.approve", approveParams("clap", SIANN_TEST_PLUGIN_CLAP));
        const Value loaded = client.ok("plugin.instantiate", instantiateParams("clap", SIANN_TEST_PLUGIN_CLAP));
        REQUIRE(at(loaded, "state").asString() == "done");
        const std::string slotId = at(at(loaded, "result"), "slotId").asString();
        const auto render = [&](const std::string& name) {
            const Value started = client.ok("render.start", Value(Object{{"name", Value(name)},
                                                                         {"start", Value("0")},
                                                                         {"frames", Value(std::to_string(frames))}}));
            const std::string jobId = at(started, "jobId").asString();
            bool done = false;
            for (int i = 0; i < 3'000 && !done; ++i) {
                const std::string state =
                    at(client.ok("job.status", Value(Object{{"jobId", Value(jobId)}})), "state").asString();
                REQUIRE(state != "failed");
                done = state == "done";
            }
            REQUIRE(done);
            return media::decodeWav(io::readFile(bundle / "renders" / (name + ".wav")));
        };
        const auto silent = [](const media::AudioBuffer& b) {
            return std::all_of(b.samples.begin(), b.samples.end(), [](float s) { return s == 0.0f; });
        };
        CHECK_FALSE(silent(render("unkeyed")));

        client.ok("command.execute",
                  json::parse(R"({"commands":[{"op":"plugin.set_sidechain","slotId":")" + slotId +
                              R"(","source":{"trackId":"trk_2"}}]})"));
        // engine.status reports the heard document, which follows the commit
        // once the playing graph has been recompiled: asked again, one round
        // trip at a time, until the row carries the key.
        Value status;
        bool keyedRow = false;
        for (int i = 0; i < 3'000 && !keyedRow; ++i) {
            status = client.ok("engine.status");
            const Value* row = pluginEntry(status, slotId);
            keyedRow = row != nullptr && row->find("sidechain") != nullptr;
        }
        REQUIRE(keyedRow);
        const Value* slot = pluginEntry(status, slotId);
        REQUIRE(slot != nullptr);
        CHECK(at(at(*slot, "sidechain"), "trackId").asString() == "trk_2");
        const media::AudioBuffer keyed = render("keyed");
        REQUIRE(keyed.info.frames == frames);
        CHECK(silent(keyed));
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("a document naming an unknown uid and a real library never opens it", "[engine][launch][registry]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    const fs::path marker = dir.path() / "marker.txt";
    const fs::path original(SIANN_TEST_PLUGIN_CLAP);
    const fs::path copy = dir.path() / "siann-unscanned-copy" / original.filename();
    fs::create_directories(copy.parent_path());
    fs::copy(original, copy, fs::copy_options::recursive);
    writeBundle(bundle, dir.path());
    {
        session::Session s = session::Session::open(bundle);
        const std::string insert = R"({"op":"plugin.insert","trackId":"trk_a","index":0,"slotId":"slt_1",)"
                                   R"("descriptor":{"format":"clap","uid":"org.example.unknown","path":)" +
                                   jcs::canonicalize(Value(utf8(copy))) + R"(},"stateBlob":"sha256:)" +
                                   std::string(64, 'd') + R"("})";
        s.commit({live_rig::cmd(insert)}, "test", "2026-11-09T00:00:00Z");
    }
    const ScopedEnvironment watch("SIANN_TEST_PLUGIN_MARKER", utf8(marker));
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value status = client.ok("engine.status");
        const Value* slot = pluginEntry(status, "slt_1");
        REQUIRE(slot != nullptr);
        CHECK(at(*slot, "state").asString() == "missing");
        CHECK(at(at(*slot, "error"), "code").asString() == "plugin_not_registered");
        CHECK(at(at(*slot, "error"), "message").asString().find("unregistered_path") != std::string::npos);
    }
    CHECK(stopEngine(child) == 0);
    const std::string text = fs::exists(marker) ? io::readFile(marker) : std::string();
    CHECK(text.find("siann-unscanned-copy") == std::string::npos);
}

// ---- peak pyramids over HTTP (m5-timeline; spec, Protocol v0 item 23) ----

namespace {

ix::HttpResponsePtr peaksGet(std::uint16_t port, const std::string& hex, const std::optional<std::string>& token,
                             const std::string& method = "GET") {
    ix::HttpClient client;
    auto args = client.createRequest();
    args->connectTimeout = 10;
    args->transferTimeout = 10;
    args->extraHeaders["Origin"] = std::string(protocol::kAppOrigin);
    if (token) {
        args->extraHeaders["Authorization"] = "Bearer " + *token;
    }
    const std::string url = "http://127.0.0.1:" + std::to_string(port) + "/v0/peaks/" + hex;
    if (method == "OPTIONS") {
        args->extraHeaders["Access-Control-Request-Method"] = "GET";
        args->extraHeaders["Access-Control-Request-Headers"] = "authorization";
        return client.request(url, "OPTIONS", "", args);
    }
    return client.get(url, args);
}

}  // namespace

TEST_CASE("siann-engine serves a media file's peak pyramid over HTTP, computed on its jobs worker",
          "[engine][launch][peaks]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    std::string hex;
    {
        session::Session s =
            session::Session::create(bundle, model::Document::create("Song", 48'000), "test", "2026-11-10T00:00:00Z");
        const fs::path wav = dir.path() / "square.wav";
        io::writeFileAtomic(wav, media::encodeWavFloat32(media::testing::fixtureSignal(
                                     media::testing::peaksFixture("square-mono"))));
        hex = session::importMedia(s, wav, "med_sq", "test", "2026-11-10T00:00:00Z").storedFile.stem().string();
    }
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    const auto port = static_cast<std::uint16_t>(at(ready, "port").asNumber());
    const std::string token = at(ready, "token").asString();

    CHECK(peaksGet(port, hex, std::nullopt)->statusCode == 401);
    CHECK(peaksGet(port, std::string(64, 'c'), token)->statusCode == 404);
    const auto preflight = peaksGet(port, hex, std::nullopt, "OPTIONS");
    CHECK(preflight->statusCode == 204);
    CHECK(preflight->headers["Access-Control-Allow-Origin"] == std::string(protocol::kAppOrigin));

    const auto first = peaksGet(port, hex, token);
    CHECK(first->statusCode == 202);
    CHECK(at(at(json::parse(first->body), "error"), "code").asString() == "peaks_pending");
    // The worker computes it off the command thread; each poll is one request, bounded.
    ix::HttpResponsePtr served;
    for (int i = 0; i < 2'000; ++i) {
        served = peaksGet(port, hex, token);
        if (served->statusCode != 202) {
            break;
        }
    }
    REQUIRE(served->statusCode == 200);
    CHECK(served->headers["Content-Type"] == "application/octet-stream");
    CHECK(served->body == media::testing::peaksFixtureBytes("square-mono"));
    CHECK(io::readFile(bundle / "peaks" / (hex + ".peaks")) == served->body);
    {
        EngineClient client(ready);
        CHECK(at(at(client.ok("engine.capabilities"), "features"), "peaks").asBool());
    }
    CHECK(stopEngine(child) == 0);
}

// ---- fader gestures over the protocol (m5-mixer; spec, Protocol v0 item 24) ----

namespace {

// A client subscribed to the event stream: reads the events in order.
class EventWatcher {
public:
    explicit EventWatcher(const Value& ready) : ws_(static_cast<std::uint16_t>(at(ready, "port").asNumber())) {
        REQUIRE(ws_.start());
        const Value reply = ws_.call(jcs::canonicalize(Value(
            Object{{"type", Value("auth")}, {"token", Value(at(ready, "token").asString())}, {"events", Value(true)}})));
        REQUIRE(at(reply, "ok").asBool());
    }

    // The events up to and including the next gesture.ended; at most kBound read.
    std::vector<Value> untilGestureEnded() { return until("gesture.ended"); }

    // The events up to and including the next one of `type`; at most kBound read.
    std::vector<Value> until(const std::string& type) {
        std::vector<Value> seen;
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            seen.push_back(*event);
            if (at(*event, "type").asString() == type) {
                return seen;
            }
        }
        FAIL("no " << type << " in " << kBound << " events");
        return seen;
    }

private:
    static constexpr int kBound = 1'000;
    WsClient ws_;
};

std::vector<Value> ofType(const std::vector<Value>& events, const std::string& type) {
    std::vector<Value> out;
    for (const Value& event : events) {
        if (at(event, "type").asString() == type) {
            out.push_back(event);
        }
    }
    return out;
}

Value gestureTarget(const std::string& param) {
    return Value(Object{{"target", Value(Object{{"ref", Value("track:trk_g")}, {"param", Value(param)}})}});
}

Value gestureValue(const std::string& param, double value) {
    Object params = gestureTarget(param).asObject();
    params.emplace_back("value", Value(value));
    return Value(std::move(params));
}

double revisionCount(EngineClient& client) {
    return at(client.ok("session.inspect"), "revisions").asNumber();
}

Value fetchedTrack(EngineClient& client) {
    const Value fetched =
        client.ok("session.fetch", Value(Object{{"refs", Value(json::Array{Value("track:trk_g")})}}));
    const auto& entities = at(fetched, "entities").asArray();
    REQUIRE(entities.size() == 1);
    return at(entities[0], "entity");
}

}  // namespace

TEST_CASE("a fader gesture over the protocol commits one revision at its end, and a closed socket ends it",
          "[engine][launch][gesture]") {
    ix::initNetSystem();
    TempDir dir;
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(dir.path() / "Song.siann"));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        client.ok("command.execute",
                  Value(Object{{"commands", Value(json::Array{Value(Object{{"op", Value("track.add")},
                                                                           {"trackId", Value("trk_g")},
                                                                           {"name", Value("Gesture")},
                                                                           {"channels", Value(2)}})})}}));
        const Value capabilities = client.ok("engine.capabilities");
        CHECK(at(at(capabilities, "features"), "gestures").asBool());
        EventWatcher watcher(ready);
        const double before = revisionCount(client);

        const Value begun = client.ok("gesture.begin", gestureTarget("gain"));
        CHECK(at(begun, "startValue").asNumber() == 0.0);
        CHECK(at(begun, "leaseMs").asNumber() == 5'000);
        for (const double value : {-1'000.0, -2'000.0, -3'000.0}) {
            client.ok("gesture.update", gestureValue("gain", value));
        }
        CHECK(revisionCount(client) == before);  // nothing commits mid-gesture
        const Value ended = client.ok("gesture.end", gestureTarget("gain"));
        CHECK(at(ended, "value").asNumber() == -3'000);
        const std::string committed = at(at(ended, "revision"), "id").asString();
        CHECK(revisionCount(client) == before + 1);
        CHECK(at(fetchedTrack(client), "gainMilliDb").asNumber() == -3'000);

        const std::vector<Value> events = watcher.untilGestureEnded();
        const std::vector<Value> changed = ofType(events, "session.changed");
        REQUIRE(changed.size() == 1);
        CHECK(at(changed[0], "revision").asString() == committed);
        CHECK(at(changed[0], "cause").asString() == "command");
        CHECK(jcs::canonicalize(at(changed[0], "changedIds")) == R"([{"change":"modified","ref":"track:trk_g"}])");
        const Value& gestureEnded = events.back();
        CHECK(at(gestureEnded, "reason").asString() == "ended");
        CHECK(at(gestureEnded, "committed").asString() == committed);

        // A client that closes its socket mid-gesture: the engine commits its last value.
        {
            EngineClient closing(ready);
            CHECK(at(closing.ok("gesture.begin", gestureTarget("pan")), "startValue").asNumber() == 0.0);
            closing.ok("gesture.update", gestureValue("pan", 1'500));
            closing.ok("gesture.update", gestureValue("pan", 2'500));
        }
        const std::vector<Value> afterClose = watcher.untilGestureEnded();
        CHECK(ofType(afterClose, "session.changed").size() == 1);
        CHECK(at(afterClose.back(), "reason").asString() == "disconnected");
        CHECK(at(afterClose.back(), "value").asNumber() == 2'500);
        CHECK(revisionCount(client) == before + 2);
        CHECK(at(fetchedTrack(client), "pan").asNumber() == 2'500);
        CHECK(at(fetchedTrack(client), "gainMilliDb").asNumber() == -3'000);
    }
    CHECK(stopEngine(child) == 0);
}

// ---- m5-ui-engine-loop-click (Protocol v0 item 26) ---------------------------

namespace {

// Starts a render and waits for its job to finish; returns the file's bytes.
std::string renderBytes(EngineClient& client, const fs::path& bundle, const std::string& name) {
    const Value started =
        client.ok("render.start", Value(Object{{"name", Value(name)}, {"start", Value("0")}, {"frames", Value("96000")}}));
    const std::string jobId = at(started, "jobId").asString();
    for (int i = 0; i < 3'000; ++i) {
        const Value status = client.ok("job.status", Value(Object{{"jobId", Value(jobId)}}));
        const std::string state = at(status, "state").asString();
        if (state == "done") {
            return io::readFile(bundle / "renders" / (name + ".wav"));
        }
        REQUIRE(state != "failed");
    }
    FAIL("the render did not finish");
    return {};
}

}  // namespace

TEST_CASE("a render started with the click on is byte-identical to one with the click off",
          "[engine][launch][click]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value on =
            client.ok("transport.set_click", Value(Object{{"enabled", Value(true)}, {"gainMilliDb", Value(0)}}));
        CHECK(at(at(on, "click"), "enabled").asBool());
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();  // the click sounds on the device meanwhile
        const std::string withClick = renderBytes(client, bundle, "with_click");
        client.ok("transport.set_click", Value(Object{{"enabled", Value(false)}}));
        const std::string withoutClick = renderBytes(client, bundle, "without_click");
        CHECK(withClick.size() > 96'000);
        CHECK(withClick == withoutClick);
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("cycle and click show in engine.status and survive engine.select_device", "[engine][launch][cycle][click]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value idle = client.ok("engine.status");
        CHECK_FALSE(at(idle, "cycle").asBool());
        CHECK_FALSE(at(at(idle, "click"), "enabled").asBool());
        CHECK(at(at(idle, "click"), "gainMilliDb").asNumber() == -12'000);

        const Value cycled = client.ok("transport.set_cycle", Value(Object{{"enabled", Value(true)}}));
        CHECK(at(cycled, "cycle").asBool());
        const Value clicked =
            client.ok("transport.set_click", Value(Object{{"enabled", Value(true)}, {"gainMilliDb", Value(-3000)}}));
        CHECK(at(clicked, "cycle").asBool());
        CHECK(at(at(clicked, "click"), "gainMilliDb").asNumber() == -3'000);
        const std::string head = at(client.ok("session.inspect"), "revision").asString();

        const Value status = client.ok("engine.status");
        CHECK(at(status, "cycle").asBool());
        CHECK(at(at(status, "click"), "enabled").asBool());
        CHECK(at(at(status, "click"), "gainMilliDb").asNumber() == -3'000);

        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}}));
        const Value after = client.waitForDevice();
        CHECK(at(after, "cycle").asBool());
        CHECK(at(at(after, "click"), "enabled").asBool());
        CHECK(at(at(after, "click"), "gainMilliDb").asNumber() == -3'000);
        // Neither is a revision.
        CHECK(at(client.ok("session.inspect"), "revision").asString() == head);
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("session.open takes the opened bundle's cycle flag", "[engine][launch][cycle][session]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path first = dir.path() / "A.siann";
    const fs::path second = dir.path() / "B.siann";
    writeBundle(first, dir.path());
    writeBundle(second, dir.path());
    {
        session::Session b = session::Session::open(second);
        b.setCycle(true);
        b.checkpoint();
    }

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(first));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        CHECK_FALSE(at(client.ok("engine.status"), "cycle").asBool());
        const Value opened = client.ok("session.open", Value(Object{{"path", Value(utf8(second))}}));
        client.useSession(at(opened, "sessionId").asString());
        CHECK(at(client.ok("engine.status"), "cycle").asBool());
        // Saved with the flag off, B reopens with it off.
        CHECK_FALSE(at(client.ok("transport.set_cycle", Value(Object{{"enabled", Value(false)}})), "cycle").asBool());
        client.ok("session.save");
    }
    CHECK(stopEngine(child) == 0);
    CHECK_FALSE(session::Session::open(second).cycle());
}

// m5b-engine-punch-count-in (Protocol v0 item 34) on the wire: the three states set
// through the engine read back in engine.status and the transport results, kept across
// engine.select_device, and the punch flags written into the checkpoint by session.save.
TEST_CASE("punch, pre-roll and count-in set on the wire read back in engine.status",
          "[engine][launch][punch][preroll][countin]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value idle = client.ok("engine.status");
        CHECK_FALSE(at(at(idle, "punch"), "in").asBool());
        CHECK_FALSE(at(at(idle, "punch"), "out").asBool());
        CHECK_FALSE(at(at(idle, "preroll"), "enabled").asBool());
        CHECK(at(at(idle, "preroll"), "bars").asNumber() == 1);
        CHECK_FALSE(at(at(idle, "countIn"), "enabled").asBool());
        CHECK(at(at(idle, "countIn"), "bars").asNumber() == 2);
        const Value capabilities = client.ok("engine.capabilities");
        CHECK(at(at(capabilities, "features"), "punch").asBool());
        CHECK(at(at(capabilities, "features"), "preroll").asBool());
        CHECK(at(at(capabilities, "features"), "countIn").asBool());

        const Value punched =
            client.ok("transport.set_punch", Value(Object{{"in", Value(true)}, {"out", Value(false)}}));
        CHECK(at(at(punched, "punch"), "in").asBool());
        client.ok("transport.set_preroll", Value(Object{{"enabled", Value(true)}, {"bars", Value(4)}}));
        const Value counted = client.ok("transport.set_count_in", Value(Object{{"enabled", Value(true)}}));
        CHECK(at(at(counted, "preroll"), "bars").asNumber() == 4);
        CHECK(at(at(counted, "countIn"), "enabled").asBool());
        CHECK(at(at(counted, "countIn"), "bars").asNumber() == 2);
        const std::string head = at(client.ok("session.inspect"), "revision").asString();

        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}}));
        const Value after = client.waitForDevice();
        CHECK(at(at(after, "punch"), "in").asBool());
        CHECK_FALSE(at(at(after, "punch"), "out").asBool());
        CHECK(at(at(after, "preroll"), "enabled").asBool());
        CHECK(at(at(after, "preroll"), "bars").asNumber() == 4);
        CHECK(at(at(after, "countIn"), "enabled").asBool());
        // None is a revision.
        CHECK(at(client.ok("session.inspect"), "revision").asString() == head);
        client.ok("session.save");
    }
    CHECK(stopEngine(child) == 0);
    CHECK(session::Session::open(bundle).punch() == session::PunchFlags{true, false});
}

// ---- recording through the protocol (m5b-engine-record, Protocol v0 item 28) ----

namespace {

// A subscribed connection that reads events until one it waits for.
class RecordWatcher {
public:
    explicit RecordWatcher(const Value& ready) : ws_(static_cast<std::uint16_t>(at(ready, "port").asNumber())) {
        REQUIRE(ws_.start());
        const Value reply = ws_.call(jcs::canonicalize(Value(
            Object{{"type", Value("auth")}, {"token", Value(at(ready, "token").asString())}, {"events", Value(true)}})));
        REQUIRE(at(reply, "ok").asBool());
    }

    // The next record.changed whose takes all have durable frames; at most kBound events read.
    Value untilDurable(std::size_t takes) {
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            if (at(*event, "type").asString() != "record.changed") {
                continue;
            }
            const auto& listed = at(*event, "takes").asArray();
            const bool durable =
                listed.size() == takes && std::all_of(listed.begin(), listed.end(), [](const Value& take) {
                    return std::stoll(at(take, "durableFrames").asString()) > 0;
                });
            if (durable) {
                return *event;
            }
        }
        FAIL("no record.changed with durable frames in " << kBound << " events");
        return Value();
    }

    // The next record.changed whose one take has at least `frames` durable frames.
    Value untilDurableFrames(std::int64_t frames) {
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            if (at(*event, "type").asString() != "record.changed") {
                continue;
            }
            const auto& listed = at(*event, "takes").asArray();
            if (listed.size() == 1 && std::stoll(at(listed[0], "durableFrames").asString()) >= frames) {
                return *event;
            }
        }
        FAIL("no record.changed with " << frames << " durable frames in " << kBound << " events");
        return Value();
    }

    // The next record.changed of an ended recording: with `committing` before its
    // commit, else once its takes are a revision (m6b-commit-off-thread).
    Value untilEnded(bool committing) {
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            if (at(*event, "type").asString() == "record.changed" && !at(*event, "recording").asBool() &&
                !at(*event, "takes").asArray().empty() && at(*event, "committing").asBool() == committing) {
                return *event;
            }
        }
        FAIL("no record.changed of an ended recording in " << kBound << " events");
        return Value();
    }

    // The next record.changed of a loop recording whose one take is in `pass` with
    // more than `frames` durable frames (m6b-loop-takes). The pass rises by one from
    // event to event.
    Value untilPass(int pass, std::int64_t frames) {
        double last = 1;
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            if (at(*event, "type").asString() != "record.changed" || !at(*event, "recording").asBool()) {
                continue;
            }
            CHECK_FALSE(at(*event, "loop").isNull());
            const Value& take = at(*event, "takes").asArray().at(0);
            const double now = at(take, "pass").asNumber();
            CHECK((now == last || now == last + 1));
            last = now;
            if (now == pass && std::stoll(at(take, "durableFrames").asString()) > frames) {
                return *event;
            }
        }
        FAIL("no record.changed in pass " << pass << " in " << kBound << " events");
        return Value();
    }

    // The next record.changed in which a track has a take an overflow ended and a
    // later one with durable frames (m6b-overflow-continue); the two takeIds.
    std::pair<std::string, std::string> untilContinued() {
        for (int i = 0; i < kBound; ++i) {
            const std::optional<Value> event = ws_.next();
            REQUIRE(event.has_value());
            if (at(*event, "type").asString() != "record.changed") {
                continue;
            }
            std::map<std::string, std::string> overflowed;  // trackId -> takeId
            for (const Value& take : at(*event, "takes").asArray()) {
                const std::string trackId = at(take, "trackId").asString();
                if (const Value* endedBy = take.find("endedBy")) {
                    REQUIRE(endedBy->asString() == "overflow");
                    REQUIRE(at(*event, "recording").asBool());
                    overflowed[trackId] = at(take, "takeId").asString();
                } else if (overflowed.count(trackId) > 0 && std::stoll(at(take, "durableFrames").asString()) > 0) {
                    return {overflowed[trackId], at(take, "takeId").asString()};
                }
            }
        }
        FAIL("no continuation take with durable frames in " << kBound << " events");
        return {};
    }

private:
    static constexpr int kBound = 1'000;
    WsClient ws_;
};

Value commands(std::initializer_list<std::string> json) {
    json::Array list;
    for (const std::string& one : json) {
        list.push_back(json::parse(one));
    }
    return Value(Object{{"commands", Value(std::move(list))}});
}

std::string setInputCommand(const std::string& trackId, int port, int channels) {
    return R"({"op":"track.set_input","trackId":")" + trackId + R"(","input":{"port":)" + std::to_string(port) +
           R"(,"channels":)" + std::to_string(channels) + "}}";
}

Value recover(const std::string& takeId, bool accept) {
    return Value(Object{{"takeId", Value(takeId)}, {"accept", Value(accept)}});
}

// Accepts a take and follows its job; the job's final status.
Value recoverJob(EngineClient& client, const std::string& takeId) {
    const Value started = client.ok("record.recover_take", recover(takeId, true));
    CHECK(at(started, "kind").asString() == "record.recover_take");
    const std::string jobId = at(started, "jobId").asString();
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(60);
    for (;;) {
        const Value status = client.ok("job.status", Value(Object{{"jobId", Value(jobId)}}));
        const std::string state = at(status, "state").asString();
        if ((state != "queued" && state != "running") || std::chrono::steady_clock::now() > deadline) {
            INFO(jcs::canonicalize(status));
            REQUIRE(state == "done");
            return status;
        }
    }
}

Value fetchOne(EngineClient& client, const std::string& ref) {
    const Value fetched = client.ok("session.fetch", Value(Object{{"refs", Value(json::Array{Value(ref)})}}));
    const auto& entities = at(fetched, "entities").asArray();
    REQUIRE(entities.size() == 1);
    return entities[0];
}

}  // namespace

TEST_CASE("a take a kill interrupted is listed after the relaunch and recovered or trashed, idempotently",
          "[engine][launch][record]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());

    std::map<std::string, std::int64_t> durable;  // takeId -> durable frames before the kill
    std::map<std::string, std::string> trackOf;
    {
        PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle, true));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        const Value device = client.ok("engine.select_device",
                                       Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        REQUIRE(at(device, "input").kind() == Value::Kind::object);
        CHECK(at(at(device, "input"), "channels").asNumber() == 2);
        client.ok("command.execute", commands({setInputCommand("trk_a", 0, 2), setInputCommand("trk_b", 1, 1)}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_b")}, {"armed", Value(true)}}));
        const Value started = client.ok("transport.record", Value(Object{{"enabled", Value(true)}}));
        REQUIRE(at(started, "recording").asBool());
        const Value event = watcher.untilDurable(2);
        for (const Value& take : at(event, "takes").asArray()) {
            durable[at(take, "takeId").asString()] = std::stoll(at(take, "durableFrames").asString());
            trackOf[at(take, "takeId").asString()] = at(take, "trackId").asString();
        }
        child.kill();  // the crash hook: no stop, no commit
    }
    REQUIRE(durable.size() == 2);
    std::string keep;
    std::string drop;
    for (const auto& [takeId, track] : trackOf) {
        (track == "trk_a" ? keep : drop) = takeId;
    }

    PipedProcess relaunched(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(relaunched);
    {
        EngineClient client(ready);
        const Value sync = client.ok("session.sync");
        std::set<std::string> listed;
        for (const Value& take : at(sync, "pendingTakes").asArray()) {
            listed.insert(at(take, "takeId").asString());
            CHECK(at(take, "startFrame").kind() == Value::Kind::string);
        }
        CHECK(listed == std::set<std::string>{keep, drop});
        CHECK(fetchOne(client, "clip:clp_" + keep).find("missing") != nullptr);

        const Value accepted = recoverJob(client, keep);
        const Value clip = at(fetchOne(client, "clip:clp_" + keep), "entity");
        CHECK(at(clip, "trackId").asString() == "trk_a");
        CHECK(std::stoll(at(clip, "length").asString()) >= durable[keep]);
        CHECK(jcs::canonicalize(recoverJob(client, keep)) == jcs::canonicalize(accepted));

        const Value trashed = client.ok("record.recover_take", recover(drop, false));
        CHECK(at(trashed, "trashed").asBool());
        CHECK(fs::exists(bundle / "trash" / (drop + ".wav")));
        CHECK(jcs::canonicalize(client.ok("record.recover_take", recover(drop, false))) == jcs::canonicalize(trashed));
        CHECK(at(client.ok("session.sync"), "pendingTakes").asArray().empty());
    }
    CHECK(stopEngine(relaunched) == 0);
}

// m6b-overflow-continue: the first take's writer sleeps once for longer than the
// ring holds, so that take overflows and the recording goes on in another one.
TEST_CASE("a kill while a continuation take records leaves both takes pending", "[engine][launch][record]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());

    std::string first;
    std::string second;
    {
        const ScopedEnv env("SIANN_SHELL_TEST", "1");
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle, true), {"--record-ring-frames", "32768",
                                                                                 "--test-writer-stall-millis", "1500"}));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        client.ok("command.execute", commands({setInputCommand("trk_a", 0, 2), setInputCommand("trk_b", 1, 1)}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_b")}, {"armed", Value(true)}}));
        REQUIRE(at(client.ok("transport.record", Value(Object{{"enabled", Value(true)}})), "recording").asBool());
        std::tie(first, second) = watcher.untilContinued();
        child.kill();
    }
    REQUIRE(first != second);

    PipedProcess relaunched(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(relaunched);
    {
        EngineClient client(ready);
        std::map<std::string, std::string> trackOf;
        std::map<std::string, bool> ended;
        const Value sync = client.ok("session.sync");
        for (const Value& take : at(sync, "pendingTakes").asArray()) {
            const std::string takeId = at(take, "takeId").asString();
            trackOf[takeId] = at(take, "trackId").asString();
            ended[takeId] = take.find("endedBy") != nullptr;
        }
        REQUIRE(trackOf.count(first) == 1);
        REQUIRE(trackOf.count(second) == 1);
        CHECK(trackOf[first] == trackOf[second]);
        CHECK(ended[first]);
        CHECK(trackOf.size() >= 3);  // the other track's take too

        recoverJob(client, first);
        recoverJob(client, second);
        const Value a = at(fetchOne(client, "clip:clp_" + first), "entity");
        const Value b = at(fetchOne(client, "clip:clp_" + second), "entity");
        CHECK(at(a, "trackId").asString() == trackOf[first]);
        CHECK(at(b, "trackId").asString() == trackOf[first]);
        const std::int64_t firstEnd =
            std::stoll(at(at(a, "position"), "value").asString()) + std::stoll(at(a, "length").asString());
        CHECK(std::stoll(at(at(b, "position"), "value").asString()) > firstEnd);  // the gap
    }
    CHECK(stopEngine(relaunched) == 0);
}

// m6b-loop-takes: the take manifest carries the loop, so what a crash in the third
// pass leaves is cut into the same passes.
TEST_CASE("a kill in the third pass of a loop recording leaves a take its passes are recovered from",
          "[engine][launch][record][loop]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    constexpr std::int64_t kLeft = 24'000;
    constexpr std::int64_t kRight = 120'000;

    std::string takeId;
    std::int64_t durable = 0;
    {
        PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle, true));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        client.ok("command.execute",
                  commands({setInputCommand("trk_a", 0, 2),
                            R"({"op":"session.set_locators","left":"24000","right":"120000"})"}));
        client.ok("transport.set_cycle", Value(Object{{"enabled", Value(true)}}));
        client.ok("transport.set_punch", Value(Object{{"in", Value(true)}, {"out", Value(false)}}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}));
        REQUIRE(at(client.ok("transport.record", Value(Object{{"enabled", Value(true)}})), "recording").asBool());
        const Value event = watcher.untilPass(3, 2 * (kRight - kLeft));
        CHECK(at(at(event, "loop"), "left").asString() == "24000");
        CHECK(at(at(event, "loop"), "right").asString() == "120000");
        const Value& take = at(event, "takes").asArray().at(0);
        takeId = at(take, "takeId").asString();
        durable = std::stoll(at(take, "durableFrames").asString());
        child.kill();
    }

    PipedProcess relaunched(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(relaunched);
    CHECK(session::readTakeManifest(session::takeManifestPath(bundle, takeId)).loop ==
          std::optional<session::TakeLoop>(session::TakeLoop{kLeft, kRight, 1}));
    {
        EngineClient client(ready);
        const Value sync = client.ok("session.sync");
        REQUIRE(at(sync, "pendingTakes").asArray().size() == 1);
        CHECK(at(at(sync, "pendingTakes").asArray()[0], "startFrame").asString() == "24000");
        const Value accepted = recoverJob(client, takeId);
        std::int64_t frames = 0;
        for (int pass = 1; pass <= 3; ++pass) {
            INFO("pass " << pass);
            const std::string ref = "clip:clp_" + takeId + (pass == 1 ? "" : "_" + std::to_string(pass));
            const Value clip = at(fetchOne(client, ref), "entity");
            CHECK(at(at(clip, "position"), "value").asString() == "24000");
            CHECK(at(clip, "sourceStart").asString() == std::to_string((pass - 1) * (kRight - kLeft)));
            CHECK((clip.find("muted") == nullptr) == (pass == 2));  // the last complete one is heard
            CHECK((pass == 1 ? clip.find("lane") == nullptr : at(clip, "lane").asNumber() == pass - 1));
            const std::int64_t length = std::stoll(at(clip, "length").asString());
            CHECK((pass == 3 ? length < kRight - kLeft : length == kRight - kLeft));
            frames += length;
        }
        CHECK(frames >= durable);
        CHECK(fetchOne(client, "clip:clp_" + takeId + "_4").find("missing") != nullptr);
        CHECK(jcs::canonicalize(recoverJob(client, takeId)) == jcs::canonicalize(accepted));
    }
    CHECK(stopEngine(relaunched) == 0);
}

// m6b-commit-off-thread: the recording has ended and its takes are closed, but the
// take worker waits for a file that never comes, so the kill falls between the end
// and the revision.
TEST_CASE("a kill while a recording's commit is held leaves its takes pending", "[engine][launch][record][commit]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    const auto mediaFiles = [&] {
        std::set<std::string> names;
        for (const auto& entry : fs::directory_iterator(bundle / "media")) {
            if (entry.is_regular_file()) {
                names.insert(entry.path().filename().string());
            }
        }
        return names;
    };
    const std::set<std::string> before = mediaFiles();

    std::map<std::string, std::string> trackOf;
    {
        const ScopedEnv env("SIANN_SHELL_TEST", "1");
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle, true),
                                                      {"--test-hold-commit", (dir.path() / "never").string()}));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        client.ok("command.execute", commands({setInputCommand("trk_a", 0, 2), setInputCommand("trk_b", 1, 1)}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_b")}, {"armed", Value(true)}}));
        REQUIRE(at(client.ok("transport.record", Value(Object{{"enabled", Value(true)}})), "recording").asBool());
        watcher.untilDurable(2);
        CHECK_FALSE(at(client.ok("transport.record", Value(Object{{"enabled", Value(false)}})), "recording").asBool());
        const Value held = watcher.untilEnded(true);
        for (const Value& take : at(held, "takes").asArray()) {
            CHECK(at(take, "endedBy").asString() == "stop");
            trackOf[at(take, "takeId").asString()] = at(take, "trackId").asString();
        }
        // The engine serves on, and nothing of the recording is in the document.
        CHECK_FALSE(at(client.ok("engine.status"), "recording").asBool());
        client.ok("command.execute", commands({R"({"op":"track.set_gain","trackId":"trk_a","gainMilliDb":-3000})"}));
        CHECK(client.errorOf("transport.record", Value(Object{{"enabled", Value(true)}})) == "invalid_state");
        CHECK(client.errorOf("command.execute", commands({R"({"op":"track.remove","trackId":"trk_a"})"})) ==
              "track_recording");
        for (const auto& [takeId, track] : trackOf) {
            CHECK(fetchOne(client, "clip:clp_" + takeId).find("missing") != nullptr);
        }
        child.kill();
    }
    REQUIRE(trackOf.size() == 2);
    CHECK(mediaFiles() == before);  // nothing moved, nothing half moved

    PipedProcess relaunched(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(relaunched);
    {
        EngineClient client(ready);
        std::set<std::string> listed;
        const Value sync = client.ok("session.sync");
        for (const Value& take : at(sync, "pendingTakes").asArray()) {
            listed.insert(at(take, "takeId").asString());
        }
        std::set<std::string> expected;
        for (const auto& [takeId, track] : trackOf) {
            expected.insert(takeId);
        }
        CHECK(listed == expected);
        const std::string keep = trackOf.begin()->first;
        recoverJob(client, keep);
        CHECK(at(at(fetchOne(client, "clip:clp_" + keep), "entity"), "trackId").asString() == trackOf[keep]);
        CHECK(at(client.ok("session.sync"), "pendingTakes").asArray().size() == 1);
    }
    CHECK(stopEngine(relaunched) == 0);
}

TEST_CASE("the recording fault options are usage errors without SIANN_SHELL_TEST=1 or with bad values",
          "[engine][launch][record]") {
    TempDir dir;
    const auto refused = [&](const std::vector<std::string>& more) {
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), more));
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        const Value error = at(errorLine(child), "error");
        CHECK(at(error, "code").asString() == "usage");
        return at(error, "message").asString();
    };
    {
        const ScopedEnv env("SIANN_SHELL_TEST", "");
        CHECK(refused({"--record-ring-frames", "4096"}) ==
              "--record-ring-frames needs SIANN_SHELL_TEST=1 in the environment");
        CHECK(refused({"--test-writer-stall-millis", "10"}) ==
              "--test-writer-stall-millis needs SIANN_SHELL_TEST=1 in the environment");
        CHECK(refused({"--test-hold-commit", "gate"}) ==
              "--test-hold-commit needs SIANN_SHELL_TEST=1 in the environment");
    }
    const ScopedEnv env("SIANN_SHELL_TEST", "1");
    for (const char* option : {"--record-ring-frames", "--test-writer-stall-millis"}) {
        for (const char* value : {"0", "-1", "x", "99999999999"}) {
            INFO(option << " " << value);
            CHECK(refused({option, value}).rfind(std::string(option) + " must be an integer", 0) == 0);
        }
    }
    CHECK_FALSE(fs::exists(dir.path() / "Song.siann"));
}

// m5b-engine-record: while recording, every protocol path to a new head of main
// that removes or re-routes a track being recorded is refused with
// track_recording, and the recording still commits when it ends.
TEST_CASE("while recording, command.execute, plan.apply and session.undo may not remove or re-route a recorded track",
          "[engine][launch][record][guard]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        client.ok("command.execute", commands({setInputCommand("trk_a", 0, 2)}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}));
        const Value plan = client.ok(
            "plan.submit",
            Value(Object{{"steps", Value(json::Array{json::parse(R"({"op":"track.remove","trackId":"trk_a"})")})}}));
        const std::string hash = at(plan, "hash").asString();
        client.ok("plan.approve", Value(Object{{"plan", Value(hash)}}));
        const std::string head = at(client.ok("session.inspect"), "revision").asString();

        REQUIRE(at(client.ok("transport.record", Value(Object{{"enabled", Value(true)}})), "recording").asBool());
        const Value event = watcher.untilDurable(1);
        const std::string takeId = at(at(event, "takes").asArray()[0], "takeId").asString();

        CHECK(client.errorOf("command.execute", commands({R"({"op":"track.remove","trackId":"trk_a"})"})) ==
              "track_recording");
        CHECK(client.errorOf("command.execute", commands({setInputCommand("trk_a", 1, 1)})) == "track_recording");
        CHECK(client.errorOf("plan.apply", Value(Object{{"plan", Value(hash)}})) == "track_recording");
        CHECK(client.errorOf("session.undo") == "track_recording");  // it would clear trk_a's input
        CHECK(at(client.ok("session.inspect"), "revision").asString() == head);  // nothing committed
        // A change that keeps trk_a as it is goes through.
        client.ok("command.execute", commands({R"({"op":"track.rename","trackId":"trk_b","name":"B"})"}));

        client.ok("transport.record", Value(Object{{"enabled", Value(false)}}));
        watcher.untilEnded(false);  // its takes are a revision now
        const Value clip = at(fetchOne(client, "clip:clp_" + takeId), "entity");
        CHECK(at(clip, "trackId").asString() == "trk_a");
        CHECK(at(client.ok("session.sync"), "pendingTakes").asArray().empty());
        // Stopped, the track can go.
        client.ok("command.execute", commands({R"({"op":"track.remove","trackId":"trk_a"})"}));
    }
    CHECK(stopEngine(child) == 0);
}

// m5b-engine-record (security review): an MCP agent with the propose scope
// cannot end the user's recording; the UI's stop still commits it.
TEST_CASE("over the wire, a propose MCP agent's stop and locate are scope_denied while recording",
          "[engine][launch][record][mcp][scope]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle, false));  // MCP in the propose scope
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        McpClient mcp(static_cast<std::uint16_t>(at(ready, "port").asNumber()), at(ready, "mcpToken").asString());
        mcp.initialize();
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        client.ok("command.execute", commands({setInputCommand("trk_a", 0, 2)}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_a")}, {"armed", Value(true)}}));
        REQUIRE(at(client.ok("transport.record", Value(Object{{"enabled", Value(true)}})), "recording").asBool());
        const Value event = watcher.untilDurable(1);
        const std::string takeId = at(at(event, "takes").asArray()[0], "takeId").asString();

        auto denied = [&](const std::string& name, Value arguments) {
            const Value result = mcp.tool(name, std::move(arguments));
            INFO(name << ": " << jcs::canonicalize(result));
            REQUIRE(at(result, "isError").asBool());
            return at(at(at(result, "structuredContent"), "error"), "code").asString();
        };
        CHECK(denied("stop", Value(Object{})) == "scope_denied");
        CHECK(denied("locate", Value(Object{{"frames", Value("0")}})) == "scope_denied");
        const Value status = client.ok("engine.status");
        CHECK(at(status, "recording").asBool());
        CHECK(at(status, "playing").asBool());

        // The UI ends it, and the take commits.
        const Value stopped = client.ok("transport.stop");
        CHECK_FALSE(at(stopped, "recording").asBool());
        watcher.untilEnded(false);
        CHECK(at(at(fetchOne(client, "clip:clp_" + takeId), "entity"), "trackId").asString() == "trk_a");
        // Stopped, the agent's stop runs again.
        CHECK_FALSE(at(mcp.ok("stop"), "playing").asBool());
    }
    CHECK(stopEngine(child) == 0);
}

TEST_CASE("a loopback recording over the wire places the played impulse within one sample",
          "[engine][launch][record][latency]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Loop.siann";
    constexpr std::int64_t impulseAt = 24'000;
    {
        session::Session s = session::Session::create(bundle, model::Document::create("Loop", 48'000), "test",
                                                      "2026-11-14T00:00:00Z");
        media::AudioBuffer impulse;
        impulse.info = media::AudioInfo{1, 48'000, 100};
        impulse.samples.assign(100, 0.0f);
        impulse.samples[0] = 1.0f;
        const fs::path wav = dir.path() / "impulse.wav";
        io::writeFileAtomic(wav, media::encodeWavFloat32(impulse));
        session::importMedia(s, wav, "med_imp", "test", "2026-11-14T00:00:00Z");
        for (const std::string& json :
             {live_rig::addTrack("trk_src", 1), live_rig::place("clp_imp", "trk_src", "med_imp", impulseAt, 0, 100),
              live_rig::addTrack("trk_rec", 1), setInputCommand("trk_rec", 0, 1)}) {
            s.commit({live_rig::cmd(json)}, "test", "2026-11-14T00:00:00Z");
        }
    }

    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        client.ok("engine.select_device", Value(Object{{"id", Value("fake")}, {"inputId", Value("fake")}}));
        client.ok("record.arm", Value(Object{{"trackId", Value("trk_rec")}, {"armed", Value(true)}}));
        client.ok("transport.record", Value(Object{{"enabled", Value(true)}}));
        client.frameWhere([&](const MeterFrame& f) { return f.playing && f.playheadSamples > impulseAt + 4'800; });
        const Value ended = client.ok("transport.stop");
        CHECK_FALSE(at(ended, "recording").asBool());
        const Value status = client.ok("engine.status");
        CHECK_FALSE(at(status, "recording").asBool());
        watcher.untilEnded(false);

        // The committed clip on trk_rec, and its media file in the bundle.
        const Value sync = client.ok("session.sync");
        const Value* recorded = nullptr;
        for (const Value& clip : at(at(sync, "chunk"), "clips").asArray()) {
            if (at(clip, "trackId").asString() == "trk_rec") {
                recorded = &clip;
            }
        }
        REQUIRE(recorded != nullptr);
        const Value media = at(fetchOne(client, "media:" + at(*recorded, "mediaId").asString()), "entity");
        const std::string hash = at(media, "contentHash").asString();
        const fs::path file = bundle / "media" / (hash.substr(std::string("sha256:").size()) + ".wav");
        std::ifstream in(file, std::ios::binary);
        REQUIRE(in.good());
        const media::AudioBuffer audio = media::decodeWav(std::string(std::istreambuf_iterator<char>(in), {}));
        std::int64_t peakAt = -1;
        float peak = 0.0f;
        for (std::int64_t i = 0; i < audio.info.frames; ++i) {
            const float v = std::abs(audio.samples[static_cast<std::size_t>(i)]);
            if (v > peak) {
                peak = v;
                peakAt = i;
            }
        }
        REQUIRE(peak > 0.1f);
        const std::int64_t placed = std::stoll(at(at(*recorded, "position"), "value").asString()) + peakAt;
        INFO("placed at " << placed);
        CHECK(std::llabs(placed - impulseAt) <= 1);
    }
    CHECK(stopEngine(child) == 0);
}

// m6b-midi-record: --test-midi-script plays a script on the fake MIDI input from its
// open; the take of an instrument track records it, and a kill leaves the take
// pending with what its last checkpoint flushed.
TEST_CASE("a MIDI take a kill interrupted is recovered with the events its last checkpoint flushed",
          "[engine][launch][record][midi]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    // A note every 50 ms for a minute, from the input's open.
    json::Array script;
    for (std::int64_t i = 0; i < 1'200; ++i) {
        const std::int64_t nanos = i * 50'000'000;
        const auto key = static_cast<double>(48 + i % 24);
        script.push_back(Value(Object{{"nanos", Value(std::to_string(nanos))},
                                      {"bytes", Value(json::Array{Value(144.0), Value(key), Value(100.0)})}}));
        script.push_back(Value(Object{{"nanos", Value(std::to_string(nanos + 25'000'000))},
                                      {"bytes", Value(json::Array{Value(128.0), Value(key), Value(0.0)})}}));
    }
    const fs::path scriptFile = dir.path() / "keys.json";
    io::writeFileAtomic(scriptFile, jcs::canonicalize(Value(std::move(script))));

    std::string takeId;
    std::int64_t durable = 0;
    {
        const ScopedEnv env("SIANN_SHELL_TEST", "1");
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle, true), {"--midi-device", "fake",
                                                                                 "--test-midi-script", utf8(scriptFile)}));
        const Value ready = readyLine(child);
        EngineClient client(ready);
        RecordWatcher watcher(ready);
        client.ok("command.execute",
                  commands({R"({"op":"track.add","trackId":"trk_keys","name":"Keys","channels":2,"kind":"instrument"})",
                            R"({"op":"track.set_midi_input","trackId":"trk_keys","input":{"port":0,"channel":0}})"}));
        client.ok("engine.select_midi_inputs", Value(Object{{"ids", Value(json::Array{Value("fake")})}}));
        const Value armed = client.ok("record.arm", Value(Object{{"trackId", Value("trk_keys")}, {"armed", Value(true)}}));
        CHECK(at(armed, "armed").asArray().size() == 1);
        const Value started = client.ok("transport.record", Value(Object{{"enabled", Value(true)}}));
        REQUIRE(at(started, "recording").asBool());
        const Value event = watcher.untilDurableFrames(48'000);  // a second of events on disk
        const Value& take = at(event, "takes").asArray().at(0);
        CHECK(at(take, "kind").asString() == "midi");
        takeId = at(take, "takeId").asString();
        durable = std::stoll(at(take, "durableFrames").asString());
        child.kill();  // no stop, no commit
    }

    PipedProcess relaunched(SIANN_ENGINE_EXE, launchArgs(bundle, true));
    const Value ready = readyLine(relaunched);
    {
        EngineClient client(ready);
        const Value sync = client.ok("session.sync");
        const auto& pending = at(sync, "pendingTakes").asArray();
        REQUIRE(pending.size() == 1);
        CHECK(at(pending[0], "takeId").asString() == takeId);
        CHECK(at(pending[0], "kind").asString() == "midi");
        CHECK(at(pending[0], "channels").asNumber() == 0);
        recoverJob(client, takeId);
        const Value clip = at(fetchOne(client, "midi_clip:mclp_" + takeId), "entity");
        CHECK(at(clip, "trackId").asString() == "trk_keys");
        const auto& events = at(clip, "events").asArray();
        // A note every 50 ms over at least the durable second: about 40 events.
        CHECK(events.size() >= 30);
        // 120 BPM at 48 kHz: 12.5 frames a tick.
        CHECK(std::stoll(at(clip, "length").asString()) * 25 >= durable * 2 - 25);
        CHECK(at(client.ok("session.sync"), "pendingTakes").asArray().empty());
        CHECK(fs::exists(bundle / "trash" / (takeId + ".midi")));
    }
    CHECK(stopEngine(relaunched) == 0);
}

TEST_CASE("the test MIDI script needs SIANN_SHELL_TEST=1, the fake MIDI input and a script it can read",
          "[engine][launch][midi]") {
    TempDir dir;
    const auto refused = [&](const std::vector<std::string>& more) {
        PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(dir.path() / "Song.siann"), more));
        CHECK(child.wait() == 1);
        const Value error = at(errorLine(child), "error");
        CHECK(at(error, "code").asString() == "usage");
        return at(error, "message").asString();
    };
    const fs::path script = dir.path() / "keys.json";
    io::writeFileAtomic(script, R"([{"nanos":"0","bytes":[144,60,100]}])");
    {
        const ScopedEnv env("SIANN_SHELL_TEST", "");
        CHECK(refused({"--midi-device", "fake", "--test-midi-script", utf8(script)}) ==
              "--test-midi-script needs SIANN_SHELL_TEST=1 in the environment");
    }
    const ScopedEnv env("SIANN_SHELL_TEST", "1");
    CHECK(refused({"--test-midi-script", utf8(script)}) == "--test-midi-script needs --midi-device fake");
    io::writeFileAtomic(script, R"({"nanos":"0"})");
    CHECK(refused({"--midi-device", "fake", "--test-midi-script", utf8(script)})
              .rfind("--test-midi-script ", 0) == 0);
    CHECK_FALSE(fs::exists(dir.path() / "Song.siann"));
}

// m5c-engine-io (Protocol v0 item 46): the shipped fake device has two outputs, so a
// main output on 2 and 3 falls back to the first two and says so; the tone on a pair
// it lacks is refused; the input meters answer without an input.
TEST_CASE("the engine serves the main output pair, the test tone and the input meters on the fake device",
          "[engine][launch][io]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, launchArgs(bundle));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value capabilities = client.ok("engine.capabilities");
        const auto& methods = at(capabilities, "methods").asArray();
        for (const std::string method : {"engine.set_main_output", "engine.test_tone", "engine.input_meters"}) {
            INFO(method);
            CHECK(std::any_of(methods.begin(), methods.end(), [&](const Value& m) { return m.asString() == method; }));
        }
        for (const std::string feature : {"mainOutput", "testTone", "inputMeters"}) {
            CHECK(at(at(capabilities, "features"), feature.c_str()).asBool());
        }
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "outputChannels").asNumber() == 2);
        CHECK(jcs::canonicalize(at(at(status, "device"), "mainOutput")) == R"({"first":0,"wanted":0})");

        const Value set = client.ok("engine.set_main_output", Value(Object{{"first", Value(2)}}));
        CHECK(jcs::canonicalize(at(set, "mainOutput")) == R"({"first":0,"wanted":2})");
        CHECK(jcs::canonicalize(at(at(client.ok("engine.status"), "device"), "mainOutput")) == R"({"first":0,"wanted":2})");

        // A pair above channel 255, up to the top of int: refused, the wanted pair
        // stays and the engine keeps running.
        for (const double first : {256.0, 2147483646.0, 2147483647.0, 4294967296.0}) {
            CAPTURE(first);
            CHECK(client.errorOf("engine.set_main_output", Value(Object{{"first", Value(first)}})) == "invalid_params");
            CHECK(client.errorOf("engine.test_tone", Value(Object{{"first", Value(first)}})) == "invalid_params");
            const Value device = at(client.ok("engine.status"), "device");
            CHECK(at(device, "outputChannels").asNumber() == 2);
            CHECK(jcs::canonicalize(at(device, "mainOutput")) == R"({"first":0,"wanted":2})");
        }

        CHECK(client.errorOf("engine.test_tone", Value(Object{{"first", Value(2)}})) == "invalid_params");
        const Value tone = client.ok("engine.test_tone", Value(Object{{"first", Value(0)}}));
        CHECK(at(tone, "durationMs").asNumber() == 1'000);
        const Value meters = client.ok("engine.input_meters", Value(Object{{"enabled", Value(true)}}));
        CHECK(at(meters, "enabled").asBool());
        CHECK(at(meters, "channels").asNumber() == 0);  // no input is open
    }
    CHECK(stopEngine(child) == 0);
}

// m5c-engine-io: `--fake-outputs N` gives the fake device N outputs, so a main pair
// other than the first two, and a tone on one channel of an odd count, run against
// the shipped engine.
TEST_CASE("a fake device with more outputs plays the master on a pair other than the first two",
          "[engine][launch][io]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--fake-outputs", "5"}));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        const Value status = client.ok("engine.status");
        CHECK(at(at(status, "device"), "outputChannels").asNumber() == 5);
        CHECK(jcs::canonicalize(at(at(status, "device"), "mainOutput")) == R"({"first":0,"wanted":0})");
        const Value listing = client.ok("engine.devices");
        const Value& entry = at(listing, "devices").asArray()[0];
        REQUIRE(at(entry, "id").asString() == "fake");
        CHECK(at(entry, "outputChannels").asNumber() == 5);
        CHECK(jcs::canonicalize(at(entry, "outputChannelNames")) ==
              R"(["Fake Out 1","Fake Out 2","Fake Out 3","Fake Out 4","Fake Out 5"])");

        const Value set = client.ok("engine.set_main_output", Value(Object{{"first", Value(2)}}));
        CHECK(jcs::canonicalize(at(set, "mainOutput")) == R"({"first":2,"wanted":2})");
        CHECK(jcs::canonicalize(at(at(client.ok("engine.status"), "device"), "mainOutput")) == R"({"first":2,"wanted":2})");
        const Value last = client.ok("engine.set_main_output", Value(Object{{"first", Value(3)}}));
        CHECK(jcs::canonicalize(at(last, "mainOutput")) == R"({"first":3,"wanted":3})");
        const Value lacking = client.ok("engine.set_main_output", Value(Object{{"first", Value(4)}}));  // 4, 5 of five
        CHECK(jcs::canonicalize(at(lacking, "mainOutput")) == R"({"first":0,"wanted":4})");

        // The tone: a pair the device has, and the odd last channel alone.
        CHECK(jcs::canonicalize(client.ok("engine.test_tone", Value(Object{{"first", Value(3)}}))) ==
              R"({"channels":2,"durationMs":1000,"first":3})");
        CHECK(client.errorOf("engine.test_tone", Value(Object{{"first", Value(4)}})) == "invalid_params");
        CHECK(jcs::canonicalize(client.ok("engine.test_tone", Value(Object{{"first", Value(4)}, {"channels", Value(1)}}))) ==
              R"({"channels":1,"durationMs":1000,"first":4})");
        CHECK(client.errorOf("engine.test_tone", Value(Object{{"first", Value(5)}, {"channels", Value(1)}})) ==
              "invalid_params");
        for (const Value& bad : {Value(0), Value(3), Value(1.5), Value("1"), Value(nullptr)}) {
            CHECK(client.errorOf("engine.test_tone", Value(Object{{"first", Value(0)}, {"channels", bad}})) ==
                  "invalid_params");
        }

        // A selection makes a new fake device with the same outputs; the pair is kept.
        client.ok("engine.set_main_output", Value(Object{{"first", Value(2)}}));
        const Value selected = client.ok("engine.select_device", Value(Object{{"id", Value("fake")}}));
        CHECK(at(selected, "outputChannels").asNumber() == 5);
        CHECK(jcs::canonicalize(at(selected, "mainOutput")) == R"({"first":2,"wanted":2})");
    }
    CHECK(stopEngine(child) == 0);
}

// ---- the test device list (m5c-ui-status-first-run; spec, "Process model") ----

namespace {

// Two entries of the test device list, one output with inputs and one input only.
constexpr const char* kTwoDevices =
    R"([{"id":"Test/Out A","name":"Out A","type":"Test","inputChannels":2,"outputChannels":2,)"
    R"("isDefault":true,"isDefaultInput":false,"separateInputOutput":true},)"
    R"({"id":"Test/Mic B","name":"Mic B","type":"Test","inputChannels":1,"outputChannels":0,)"
    R"("isDefault":false,"isDefaultInput":true,"separateInputOutput":true}])";

std::vector<std::string> listedIds(const Value& listed) {
    std::vector<std::string> ids;
    for (const Value& device : at(listed, "devices").asArray()) {
        ids.push_back(at(device, "id").asString());
    }
    return ids;
}

}  // namespace

TEST_CASE("the test device list needs SIANN_SHELL_TEST=1, the fake device and a list it can read",
          "[engine][launch][devices][test_device_list]") {
    TempDir dir;
    const fs::path list = dir.path() / "devices.json";
    io::writeFileAtomic(list, kTwoDevices);
    const auto refused = [&](std::vector<std::string> args) {
        PipedProcess child(SIANN_ENGINE_EXE, args);
        CHECK(child.wait() == 1);
        CHECK(child.stdoutText().empty());
        const Value error = at(errorLine(child), "error");
        CHECK(at(error, "code").asString() == "usage");
        return at(error, "message").asString();
    };
    const fs::path bundle = dir.path() / "Song.siann";
    {
        const ScopedEnv env("SIANN_SHELL_TEST", "");
        CHECK(refused(withArgs(launchArgs(bundle), {"--test-device-list", utf8(list)})) ==
              "--test-device-list needs SIANN_SHELL_TEST=1 in the environment");
    }
    const ScopedEnv env("SIANN_SHELL_TEST", "1");
    CHECK(refused({"--session", utf8(bundle), "--port", "0", "--test-device-list", utf8(list)}) ==
          "--test-device-list needs --device fake");
    io::writeFileAtomic(list, R"({"id":"Test/Out A"})");
    CHECK(refused(withArgs(launchArgs(bundle), {"--test-device-list", utf8(list)})).rfind("--test-device-list ", 0) == 0);
    CHECK_FALSE(fs::exists(bundle));
}

TEST_CASE("engine.devices lists the test device list, follows a rewrite with one engine.devices_changed, "
          "and a listed id opens the fake device",
          "[engine][launch][devices][test_device_list]") {
    ix::initNetSystem();
    TempDir dir;
    const fs::path bundle = dir.path() / "Song.siann";
    writeBundle(bundle, dir.path());
    const fs::path list = dir.path() / "devices.json";
    io::writeFileAtomic(list, kTwoDevices);
    const ScopedEnv env("SIANN_SHELL_TEST", "1");
    PipedProcess child(SIANN_ENGINE_EXE, withArgs(launchArgs(bundle), {"--test-device-list", utf8(list)}));
    const Value ready = readyLine(child);
    {
        EngineClient client(ready);
        EventWatcher watcher(ready);
        const Value listed = client.ok("engine.devices");
        CHECK(listedIds(listed) == std::vector<std::string>{"Test/Out A", "Test/Mic B"});
        const Value& out = at(listed, "devices").asArray()[0];
        CHECK(at(out, "name").asString() == "Out A");
        CHECK(at(out, "type").asString() == "Test");
        CHECK(at(out, "isDefault").asBool());
        CHECK(at(out, "separateInputOutput").asBool());
        CHECK(at(out, "outputChannels").asNumber() == 2);
        const Value& mic = at(listed, "devices").asArray()[1];
        CHECK(at(mic, "isDefaultInput").asBool());
        CHECK(at(mic, "outputChannels").asNumber() == 0);
        CHECK(at(at(client.ok("engine.capabilities"), "features"), "deviceListEvents").asBool());

        // A rewrite: one event, then the new list.
        io::writeFileAtomic(list, R"([{"id":"Test/Out C","name":"Out C","type":"Test","inputChannels":0,)"
                                  R"("outputChannels":2,"isDefault":true,"isDefaultInput":false,)"
                                  R"("separateInputOutput":true}])");
        const std::vector<Value> first = watcher.until("engine.devices_changed");
        CHECK(ofType(first, "engine.devices_changed").size() == 1);
        CHECK(listedIds(client.ok("engine.devices")) == std::vector<std::string>{"Test/Out C"});

        // Another rewrite, to none: the next event is this one's, not a second of the first.
        io::writeFileAtomic(list, "[]");
        const std::vector<Value> second = watcher.until("engine.devices_changed");
        CHECK(ofType(second, "engine.devices_changed").size() == 1);
        CHECK(listedIds(client.ok("engine.devices")).empty());

        // A listed id opens the fake device, and is the current entry.
        io::writeFileAtomic(list, kTwoDevices);
        watcher.until("engine.devices_changed");
        const Value selected = client.ok("engine.select_device", idParams("Test/Out A"));
        CHECK(at(selected, "id").asString() == "Test/Out A");
        CHECK(at(selected, "sampleRate").asNumber() == 48'000);
        CHECK(at(at(client.ok("engine.status"), "device"), "id").asString() == "Test/Out A");
        const Value now = client.ok("engine.devices");
        CHECK(at(at(now, "devices").asArray()[0], "current").asBool());
        CHECK(client.errorOf("engine.select_device", idParams("fake")) == "not_found");
        CHECK(at(client.ok("transport.play"), "playing").asBool());
        client.waitAdvancing();
    }
    CHECK(stopEngine(child) == 0);
}
