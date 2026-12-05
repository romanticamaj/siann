#include "au_parameters.hpp"

#include <AudioToolbox/AudioToolbox.h>

#include <cstdlib>
#include <utility>

// m6a-precision: a lane's value reaches an AU through AudioUnitSetParameter on
// its handle, on the processing thread, before processBlock. The AU's render
// takes it at the next AudioUnitRender, the block's first sample. SIANN takes no
// lock here (SiannNoLocks.cmake checks this file).

namespace siann::host::desktop {

namespace {

struct Range {
    AudioUnitParameterID id = 0;
    AudioUnitParameterValue minimum = 0.0f;
    AudioUnitParameterValue maximum = 1.0f;
    bool known = false;
};

class AudioUnitParameters final : public AuParameters {
public:
    AudioUnitParameters(AudioUnit unit, std::vector<Range> ranges) : unit_(unit), ranges_(std::move(ranges)) {}

    void set(std::uint32_t index, float normalized) const noexcept override {
        if (index >= ranges_.size() || !ranges_[index].known) {
            return;
        }
        const Range& range = ranges_[index];
        const AudioUnitParameterValue scaled = range.minimum + normalized * (range.maximum - range.minimum);
        (void)AudioUnitSetParameter(unit_, range.id, kAudioUnitScope_Global, 0, scaled, 0);
    }

private:
    AudioUnit unit_;
    std::vector<Range> ranges_;
};

}  // namespace

std::unique_ptr<AuParameters> makeAuParameters(void* audioUnit, const std::vector<std::string>& ids) {
    if (audioUnit == nullptr) {
        return nullptr;
    }
    const AudioUnit unit = static_cast<AudioUnit>(audioUnit);
    std::vector<Range> ranges(ids.size());
    for (std::size_t i = 0; i < ids.size(); ++i) {
        const std::string& text = ids[i];
        char* last = nullptr;
        const unsigned long parsed = std::strtoul(text.c_str(), &last, 10);
        if (text.empty() || last == nullptr || *last != '\0') {
            continue;  // not an AU parameter id: never set from a block
        }
        const auto id = static_cast<AudioUnitParameterID>(parsed);
        AudioUnitParameterInfo info{};
        auto size = static_cast<UInt32>(sizeof(info));
        if (AudioUnitGetProperty(unit, kAudioUnitProperty_ParameterInfo, kAudioUnitScope_Global, id, &info, &size) !=
            noErr) {
            continue;
        }
        if ((info.flags & kAudioUnitParameterFlag_HasCFNameString) != 0 &&
            (info.flags & kAudioUnitParameterFlag_CFNameRelease) != 0 && info.cfNameString != nullptr) {
            CFRelease(info.cfNameString);
        }
        ranges[i] = Range{id, info.minValue, info.maxValue, true};
    }
    return std::make_unique<AudioUnitParameters>(unit, std::move(ranges));
}

}  // namespace siann::host::desktop
