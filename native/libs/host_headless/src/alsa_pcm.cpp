#include "siann/host/alsa_pcm.hpp"

#include <alsa/asoundlib.h>

#include <algorithm>
#include <array>
#include <cerrno>
#include <climits>
#include <cstdlib>
#include <string>
#include <utility>

#include "siann/host/interfaces.hpp"

namespace siann::host {

namespace {

constexpr std::array<unsigned, 11> kCommonRates{8'000,  11'025, 16'000, 22'050,  32'000, 44'100,
                                                48'000, 88'200, 96'000, 176'400, 192'000};
constexpr unsigned kOwnRate = 48'000;  // what "the stream's own rate" lands near
constexpr unsigned kMaxListedChannels = 64;

struct HwParams {
    HwParams() { snd_pcm_hw_params_malloc(&params); }
    ~HwParams() { snd_pcm_hw_params_free(params); }
    HwParams(const HwParams&) = delete;
    HwParams& operator=(const HwParams&) = delete;
    snd_pcm_hw_params_t* params = nullptr;
};

struct SwParams {
    SwParams() { snd_pcm_sw_params_malloc(&params); }
    ~SwParams() { snd_pcm_sw_params_free(params); }
    SwParams(const SwParams&) = delete;
    SwParams& operator=(const SwParams&) = delete;
    snd_pcm_sw_params_t* params = nullptr;
};

[[noreturn]] void fail(const char* code, const std::string& name, const char* what, int error) {
    throw DeviceError(code, "ALSA PCM " + name + ": " + what + " (" + snd_strerror(error) + ")");
}

class AlsaPcmStream final : public PcmStream {
public:
    AlsaPcmStream(snd_pcm_t* pcm, PcmDirection direction, PcmGranted granted)
        : pcm_(pcm), direction_(direction), granted_(std::move(granted)) {}
    ~AlsaPcmStream() override {
        snd_pcm_drop(pcm_);
        snd_pcm_close(pcm_);
    }
    AlsaPcmStream(const AlsaPcmStream&) = delete;
    AlsaPcmStream& operator=(const AlsaPcmStream&) = delete;

    const PcmGranted& granted() const override { return granted_; }

    long transfer(void* interleaved, long frames) override {
        const auto count = static_cast<snd_pcm_uframes_t>(frames);
        return direction_ == PcmDirection::playback ? static_cast<long>(snd_pcm_writei(pcm_, interleaved, count))
                                                    : static_cast<long>(snd_pcm_readi(pcm_, interleaved, count));
    }

    int recover(int error) override { return snd_pcm_recover(pcm_, error, 1); }

private:
    snd_pcm_t* pcm_;
    PcmDirection direction_;
    PcmGranted granted_;
};

class AlsaPcmIo final : public PcmIo {
public:
    std::unique_ptr<PcmStream> open(const PcmRequest& request) override {
        snd_pcm_t* pcm = nullptr;
        const snd_pcm_stream_t stream =
            request.direction == PcmDirection::playback ? SND_PCM_STREAM_PLAYBACK : SND_PCM_STREAM_CAPTURE;
        int error = snd_pcm_open(&pcm, request.name.c_str(), stream, 0);
        if (error < 0) {
            const bool missing = error == -ENOENT || error == -ENODEV || error == -ENXIO;
            fail(missing ? "no_device" : "device_open_failed", request.name, "cannot be opened", error);
        }
        try {
            PcmGranted granted = configure(pcm, request);
            return std::make_unique<AlsaPcmStream>(pcm, request.direction, std::move(granted));
        } catch (...) {
            snd_pcm_close(pcm);
            throw;
        }
    }

    std::vector<PcmInfo> list() override {
        std::vector<PcmInfo> out;
        void** hints = nullptr;
        if (snd_device_name_hint(-1, "pcm", &hints) < 0 || hints == nullptr) {
            return out;
        }
        for (void** hint = hints; *hint != nullptr; ++hint) {
            char* name = snd_device_name_get_hint(*hint, "NAME");
            char* description = snd_device_name_get_hint(*hint, "DESC");
            char* direction = snd_device_name_get_hint(*hint, "IOID");
            if (name != nullptr) {
                PcmInfo info;
                info.name = name;
                info.description = description != nullptr ? description : "";
                std::replace(info.description.begin(), info.description.end(), '\n', ' ');
                if (direction != nullptr) {
                    const std::string io = direction;
                    info.playback = io == "Output";
                    info.capture = io == "Input";
                }
                if (std::none_of(out.begin(), out.end(), [&](const PcmInfo& one) { return one.name == info.name; })) {
                    out.push_back(std::move(info));
                }
            }
            std::free(name);
            std::free(description);
            std::free(direction);
        }
        snd_device_name_free_hint(hints);
        return out;
    }

private:
    static PcmGranted configure(snd_pcm_t* pcm, const PcmRequest& request) {
        const std::string& name = request.name;
        HwParams hw;
        int error = snd_pcm_hw_params_any(pcm, hw.params);
        if (error < 0) {
            fail("device_open_failed", name, "has no configuration", error);
        }
        if ((error = snd_pcm_hw_params_set_access(pcm, hw.params, SND_PCM_ACCESS_RW_INTERLEAVED)) < 0) {
            fail("device_open_failed", name, "takes no interleaved access", error);
        }
        // A rate it does not run at is refused, never resampled behind SIANN's back.
        (void)snd_pcm_hw_params_set_rate_resample(pcm, hw.params, 0);

        PcmGranted granted;
        for (const unsigned rate : kCommonRates) {
            if (snd_pcm_hw_params_test_rate(pcm, hw.params, rate, 0) == 0) {
                granted.rates.push_back(rate);
            }
        }
        for (snd_pcm_uframes_t size = 16; size <= 8'192; size *= 2) {
            if (snd_pcm_hw_params_test_period_size(pcm, hw.params, size, 0) == 0) {
                granted.periodSizes.push_back(static_cast<int>(size));
            }
        }
        unsigned maxChannels = 0;
        if (snd_pcm_hw_params_get_channels_max(hw.params, &maxChannels) < 0) {
            maxChannels = 0;
        }
        granted.maxChannels = static_cast<int>(std::min(maxChannels, kMaxListedChannels));

        const std::array<std::pair<snd_pcm_format_t, PcmFormat>, 3> formats{{
            {SND_PCM_FORMAT_FLOAT_LE, PcmFormat::float32},
            {SND_PCM_FORMAT_S32_LE, PcmFormat::s32},
            {SND_PCM_FORMAT_S16_LE, PcmFormat::s16},
        }};
        bool formatSet = false;
        for (const auto& [alsa, ours] : formats) {
            if (snd_pcm_hw_params_test_format(pcm, hw.params, alsa) == 0 &&
                snd_pcm_hw_params_set_format(pcm, hw.params, alsa) == 0) {
                granted.format = ours;
                formatSet = true;
                break;
            }
        }
        if (!formatSet) {
            fail("device_open_failed", name, "takes none of float32, S32 and S16", -EINVAL);
        }

        unsigned channels = static_cast<unsigned>(std::max(1, request.channels));
        if ((error = snd_pcm_hw_params_set_channels_near(pcm, hw.params, &channels)) < 0) {
            fail("device_open_failed", name, "takes no channel count", error);
        }

        unsigned rate = kOwnRate;
        const bool exact = request.rate > 0 && request.rate <= UINT_MAX &&
                           snd_pcm_hw_params_test_rate(pcm, hw.params, static_cast<unsigned>(request.rate), 0) == 0;
        if (exact) {
            rate = static_cast<unsigned>(request.rate);
            error = snd_pcm_hw_params_set_rate(pcm, hw.params, rate, 0);
        } else if (request.rate > 0 && !request.anyRateOnRefusal) {
            fail("device_open_failed", name, ("does not run at " + std::to_string(request.rate) + " Hz").c_str(), -EINVAL);
        } else {
            int direction = 0;
            error = snd_pcm_hw_params_set_rate_near(pcm, hw.params, &rate, &direction);
        }
        if (error < 0) {
            fail("device_open_failed", name, "takes no rate", error);
        }

        if (request.periodFrames > 0) {
            snd_pcm_uframes_t period = static_cast<snd_pcm_uframes_t>(request.periodFrames);
            int direction = 0;
            if ((error = snd_pcm_hw_params_set_period_size_near(pcm, hw.params, &period, &direction)) < 0) {
                fail("device_open_failed", name, "takes no period size", error);
            }
        }
        unsigned periods = 2;
        int direction = 0;
        if (snd_pcm_hw_params_set_periods_near(pcm, hw.params, &periods, &direction) < 0) {
            (void)snd_pcm_hw_params_set_periods_min(pcm, hw.params, &periods, &direction);
        }
        if ((error = snd_pcm_hw_params(pcm, hw.params)) < 0) {
            fail("device_open_failed", name, "refused the configuration", error);
        }

        snd_pcm_uframes_t period = 0;
        snd_pcm_uframes_t buffer = 0;
        snd_pcm_hw_params_get_rate(hw.params, &rate, &direction);
        snd_pcm_hw_params_get_channels(hw.params, &channels);
        snd_pcm_hw_params_get_period_size(hw.params, &period, &direction);
        snd_pcm_hw_params_get_buffer_size(hw.params, &buffer);
        granted.rate = rate;
        granted.channels = static_cast<int>(channels);
        granted.periodFrames = static_cast<int>(period);
        granted.bufferFrames = static_cast<int>(buffer);

        SwParams sw;
        if (snd_pcm_sw_params_current(pcm, sw.params) == 0) {
            // Playback starts with the first period written; both wake per period.
            (void)snd_pcm_sw_params_set_start_threshold(pcm, sw.params, period);
            (void)snd_pcm_sw_params_set_avail_min(pcm, sw.params, period);
            (void)snd_pcm_sw_params(pcm, sw.params);
        }
        if ((error = snd_pcm_prepare(pcm)) < 0) {
            fail("device_open_failed", name, "cannot be prepared", error);
        }
        return granted;
    }
};

}  // namespace

std::shared_ptr<PcmIo> alsaPcmIo() {
    return std::make_shared<AlsaPcmIo>();
}

}  // namespace siann::host
