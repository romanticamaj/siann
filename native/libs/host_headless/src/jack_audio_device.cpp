#include "siann/host/jack_audio_device.hpp"

#include <dlfcn.h>

#include <cstdint>
#include <map>
#include <stdexcept>
#include <string_view>
#include <utility>

#include "siann/rt/realtime_thread.hpp"

namespace siann::host {

namespace {

// The part of JACK's C API this device calls, declared here: libjack is opened at
// run time, so its headers are not needed to build (jack/jack.h, jack/types.h).
struct jack_client_t;
struct jack_port_t;
using jack_nframes_t = std::uint32_t;
using JackProcessCallback = int (*)(jack_nframes_t, void*);
using JackInfoShutdownCallback = void (*)(int, const char*, void*);

constexpr int kJackNoStartServer = 0x01;
constexpr int kJackServerName = 0x04;
constexpr unsigned long kJackPortIsInput = 0x1;
constexpr unsigned long kJackPortIsOutput = 0x2;
constexpr unsigned long kJackPortIsPhysical = 0x4;
constexpr const char* kJackAudioType = "32 bit float mono audio";
constexpr std::string_view kPrefix = "JACK/";

struct JackApi {
    jack_client_t* (*clientOpen)(const char*, int, int*, ...) = nullptr;
    int (*clientClose)(jack_client_t*) = nullptr;
    int (*setProcessCallback)(jack_client_t*, JackProcessCallback, void*) = nullptr;
    void (*onInfoShutdown)(jack_client_t*, JackInfoShutdownCallback, void*) = nullptr;
    int (*activate)(jack_client_t*) = nullptr;
    int (*deactivate)(jack_client_t*) = nullptr;
    jack_nframes_t (*getSampleRate)(jack_client_t*) = nullptr;
    jack_nframes_t (*getBufferSize)(jack_client_t*) = nullptr;
    jack_port_t* (*portRegister)(jack_client_t*, const char*, const char*, unsigned long, unsigned long) = nullptr;
    void* (*portGetBuffer)(jack_port_t*, jack_nframes_t) = nullptr;
    const char* (*portName)(const jack_port_t*) = nullptr;
    const char** (*getPorts)(jack_client_t*, const char*, const char*, unsigned long) = nullptr;
    int (*connect)(jack_client_t*, const char*, const char*) = nullptr;
    void (*free)(void*) = nullptr;
    void (*setErrorFunction)(void (*)(const char*)) = nullptr;  // optional
    void (*setInfoFunction)(void (*)(const char*)) = nullptr;   // optional
};

// libjack prints every failed connection to stderr; the device reports its own errors.
void quiet(const char*) {}

template <typename T>
bool bind(void* library, const char* name, T& slot) {
    slot = reinterpret_cast<T>(dlsym(library, name));
    return slot != nullptr;
}

// libjack, once per library name and never unloaded (its threads may outlive a
// client); nullptr when it cannot be loaded.
const JackApi* loadJack(const std::string& library) {
    static std::mutex mutex;
    static std::map<std::string, std::unique_ptr<JackApi>> loaded;
    std::lock_guard lock(mutex);
    const auto found = loaded.find(library);
    if (found != loaded.end()) {
        return found->second.get();
    }
    std::unique_ptr<JackApi> api;
    if (void* handle = dlopen(library.c_str(), RTLD_NOW | RTLD_LOCAL)) {
        api = std::make_unique<JackApi>();
        const bool complete =
            bind(handle, "jack_client_open", api->clientOpen) && bind(handle, "jack_client_close", api->clientClose) &&
            bind(handle, "jack_set_process_callback", api->setProcessCallback) &&
            bind(handle, "jack_on_info_shutdown", api->onInfoShutdown) && bind(handle, "jack_activate", api->activate) &&
            bind(handle, "jack_deactivate", api->deactivate) &&
            bind(handle, "jack_get_sample_rate", api->getSampleRate) &&
            bind(handle, "jack_get_buffer_size", api->getBufferSize) &&
            bind(handle, "jack_port_register", api->portRegister) &&
            bind(handle, "jack_port_get_buffer", api->portGetBuffer) && bind(handle, "jack_port_name", api->portName) &&
            bind(handle, "jack_get_ports", api->getPorts) && bind(handle, "jack_connect", api->connect) &&
            bind(handle, "jack_free", api->free);
        if (!complete) {
            api.reset();
        } else {
            if (bind(handle, "jack_set_error_function", api->setErrorFunction)) {
                api->setErrorFunction(&quiet);
            }
            if (bind(handle, "jack_set_info_function", api->setInfoFunction)) {
                api->setInfoFunction(&quiet);
            }
        }
    }
    return (loaded[library] = std::move(api)).get();
}

std::string serverName(const std::string& deviceId) {
    std::string_view id = deviceId;
    if (id.substr(0, kPrefix.size()) == kPrefix) {
        id.remove_prefix(kPrefix.size());
    }
    return id.empty() ? std::string("default") : std::string(id);
}

jack_client_t* connectClient(const JackApi& api, const std::string& client, const std::string& server) {
    int status = 0;
    if (server == "default") {
        return api.clientOpen(client.c_str(), kJackNoStartServer, &status);
    }
    return api.clientOpen(client.c_str(), kJackNoStartServer | kJackServerName, &status, server.c_str());
}

std::vector<std::string> portList(const JackApi& api, jack_client_t* client, unsigned long flags) {
    std::vector<std::string> out;
    if (const char** ports = api.getPorts(client, nullptr, kJackAudioType, flags)) {
        for (const char** port = ports; *port != nullptr; ++port) {
            out.emplace_back(*port);
        }
        api.free(static_cast<void*>(ports));
    }
    return out;
}

std::string shortName(const std::string& full) {
    const auto colon = full.find(':');
    return colon == std::string::npos ? full : full.substr(colon + 1);
}

}  // namespace

struct JackAudioDevice::Impl {
    explicit Impl(Options o) : options(std::move(o)) {}

    Options options;
    const JackApi* api = nullptr;
    jack_client_t* client = nullptr;
    std::vector<jack_port_t*> inputs;
    std::vector<jack_port_t*> outputs;
    std::vector<float*> inputPointers;
    std::vector<float*> outputPointers;
    AudioDeviceDetails details;
    AudioCallback callback;
    bool active = false;
    std::atomic<std::uint64_t>* callbacks = nullptr;
    std::mutex controlMutex;

    // The shutdown watcher: JACK's shutdown callback only flags it.
    std::function<void(bool)> onStopped;
    std::mutex watchMutex;
    std::condition_variable watchWake;
    bool shutDown = false;
    bool quitWatch = false;
    std::thread watcher;

    static int process(jack_nframes_t frames, void* arg) {
        auto* self = static_cast<Impl*>(arg);
        for (std::size_t c = 0; c < self->inputs.size(); ++c) {
            self->inputPointers[c] = static_cast<float*>(self->api->portGetBuffer(self->inputs[c], frames));
        }
        for (std::size_t c = 0; c < self->outputs.size(); ++c) {
            self->outputPointers[c] = static_cast<float*>(self->api->portGetBuffer(self->outputs[c], frames));
        }
        const AudioBufferView in{self->inputPointers.data(), static_cast<int>(self->inputPointers.size()),
                                 static_cast<int>(frames)};
        const AudioBufferView out{self->outputPointers.data(), static_cast<int>(self->outputPointers.size()),
                                  static_cast<int>(frames)};
        {
            const rt::ScopedRealtimeThread realtime;
            self->callback(in, out);
        }
        self->callbacks->fetch_add(1, std::memory_order_acq_rel);
        return 0;
    }

    static void shutdown(int, const char*, void* arg) {
        auto* self = static_cast<Impl*>(arg);
        {
            std::lock_guard lock(self->watchMutex);
            self->shutDown = true;
        }
        self->watchWake.notify_all();
    }

    void watch() {
        std::unique_lock lock(watchMutex);
        watchWake.wait(lock, [this] { return shutDown || quitWatch; });
        if (shutDown && !quitWatch) {
            const std::function<void(bool)> handler = onStopped;
            lock.unlock();
            if (handler) {
                handler(true);
            }
        }
    }

    void closeClient() {
        if (watcher.joinable()) {
            {
                std::lock_guard lock(watchMutex);
                quitWatch = true;
            }
            watchWake.notify_all();
            if (watcher.get_id() == std::this_thread::get_id()) {
                watcher.detach();
            } else {
                watcher.join();
            }
        }
        if (client != nullptr) {
            if (active && !shutDown) {
                api->deactivate(client);
            }
            api->clientClose(client);
            client = nullptr;
        }
        active = false;
        inputs.clear();
        outputs.clear();
    }
};

JackAudioDevice::JackAudioDevice() : JackAudioDevice(Options{}) {}

JackAudioDevice::JackAudioDevice(Options options) : impl_(std::make_unique<Impl>(std::move(options))) {
    impl_->callbacks = &callbacks_;
}

JackAudioDevice::~JackAudioDevice() {
    close();
}

bool JackAudioDevice::defaultServerRunning(const std::string& library) {
    const JackApi* api = loadJack(library);
    if (api == nullptr) {
        return false;
    }
    jack_client_t* client = connectClient(*api, "siann-probe", "default");
    if (client == nullptr) {
        return false;
    }
    api->clientClose(client);
    return true;
}

AudioDeviceStatus JackAudioDevice::open(const AudioDeviceConfig& config) {
    close();
    Impl& d = *impl_;
    std::lock_guard lock(d.controlMutex);
    if (config.outputChannels < 0 || config.inputChannels < 0 ||
        (config.outputChannels == 0 && config.inputChannels == 0)) {
        throw DeviceError("device_open_failed", "a JACK device needs an input or an output channel");
    }
    d.api = loadJack(d.options.library);
    if (d.api == nullptr) {
        throw DeviceError("no_device", "JACK is not installed: " + d.options.library + " cannot be loaded");
    }
    const std::string server = serverName(config.deviceId);
    d.client = connectClient(*d.api, d.options.clientName, server);
    if (d.client == nullptr) {
        throw DeviceError("no_device", "no JACK server \"" + server + "\" is running");
    }
    d.shutDown = false;
    d.quitWatch = false;
    try {
        for (int c = 1; c <= config.outputChannels; ++c) {
            const std::string name = "out_" + std::to_string(c);
            jack_port_t* port = d.api->portRegister(d.client, name.c_str(), kJackAudioType, kJackPortIsOutput, 0);
            if (port == nullptr) {
                throw DeviceError("device_open_failed", "JACK refused the port " + name);
            }
            d.outputs.push_back(port);
        }
        for (int c = 1; c <= config.inputChannels; ++c) {
            const std::string name = "in_" + std::to_string(c);
            jack_port_t* port = d.api->portRegister(d.client, name.c_str(), kJackAudioType, kJackPortIsInput, 0);
            if (port == nullptr) {
                throw DeviceError("device_open_failed", "JACK refused the port " + name);
            }
            d.inputs.push_back(port);
        }
        d.inputPointers.assign(d.inputs.size(), nullptr);
        d.outputPointers.assign(d.outputs.size(), nullptr);
        d.api->setProcessCallback(d.client, &Impl::process, &d);
        d.api->onInfoShutdown(d.client, &Impl::shutdown, &d);
    } catch (...) {
        d.closeClient();
        throw;
    }
    AudioDeviceStatus status;
    status.sampleRate = d.api->getSampleRate(d.client);
    status.bufferFrames = static_cast<int>(d.api->getBufferSize(d.client));
    status.outputChannels = config.outputChannels;
    status.inputChannels = config.inputChannels;
    status.outputLatencyFrames = status.bufferFrames;
    status.inputLatencyFrames = status.bufferFrames;
    d.details = AudioDeviceDetails{};
    d.details.sampleRates = {status.sampleRate};
    d.details.bufferSizes = {status.bufferFrames};
    for (const std::string& port : portList(*d.api, d.client, kJackPortIsPhysical | kJackPortIsInput)) {
        d.details.outputChannelNames.push_back(shortName(port));
    }
    for (const std::string& port : portList(*d.api, d.client, kJackPortIsPhysical | kJackPortIsOutput)) {
        d.details.inputChannelNames.push_back(shortName(port));
    }
    callbacks_.store(0, std::memory_order_release);
    d.watcher = std::thread([&d] { d.watch(); });
    return status;
}

void JackAudioDevice::start(AudioCallback callback) {
    Impl& d = *impl_;
    std::lock_guard lock(d.controlMutex);
    if (d.client == nullptr) {
        throw std::logic_error("start() on a JACK device that is not open");
    }
    if (d.active) {
        throw std::logic_error("the JACK device is already running");
    }
    d.callback = std::move(callback);
    if (d.api->activate(d.client) != 0) {
        throw DeviceError("device_open_failed", "the JACK client cannot be activated");
    }
    d.active = true;
    const auto connectAll = [&](const std::vector<jack_port_t*>& ours, const std::vector<std::string>& theirs,
                                bool ourIsSource) {
        for (std::size_t c = 0; c < ours.size() && c < theirs.size(); ++c) {
            const char* mine = d.api->portName(ours[c]);
            (void)(ourIsSource ? d.api->connect(d.client, mine, theirs[c].c_str())
                               : d.api->connect(d.client, theirs[c].c_str(), mine));
        }
    };
    if (d.options.connectPhysicalPorts) {
        connectAll(d.outputs, portList(*d.api, d.client, kJackPortIsPhysical | kJackPortIsInput), true);
        connectAll(d.inputs, portList(*d.api, d.client, kJackPortIsPhysical | kJackPortIsOutput), false);
    }
    if (d.options.loopback) {
        for (std::size_t c = 0; c < d.outputs.size() && c < d.inputs.size(); ++c) {
            d.api->connect(d.client, d.api->portName(d.outputs[c]), d.api->portName(d.inputs[c]));
        }
    }
}

void JackAudioDevice::setOnStopped(std::function<void(bool lost)> handler) {
    std::lock_guard lock(impl_->watchMutex);
    impl_->onStopped = std::move(handler);
}

void JackAudioDevice::stop() {
    Impl& d = *impl_;
    std::lock_guard lock(d.controlMutex);
    if (d.client != nullptr && d.active) {
        bool gone = false;
        {
            std::lock_guard watchLock(d.watchMutex);
            gone = d.shutDown;
        }
        if (!gone) {
            d.api->deactivate(d.client);  // returns once the process callback has finished for good
        }
        d.active = false;
    }
}

void JackAudioDevice::close() {
    stop();
    std::lock_guard lock(impl_->controlMutex);
    impl_->closeClient();
}

std::optional<AudioDeviceDetails> JackAudioDevice::details() const {
    if (impl_->client == nullptr) {
        return std::nullopt;
    }
    return impl_->details;
}

}  // namespace siann::host
