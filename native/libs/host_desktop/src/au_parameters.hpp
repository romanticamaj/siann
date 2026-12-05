#pragma once

// An AU's parameters set from the processing thread (m6a-precision; architecture
// spec, "Precision contract", M6a amendments 3). JUCE's AUInstanceParameter::
// setValue waits for the instance's lock and calls AUParameterSet, which the
// audit under "Locks inside a hosted plugin's processBlock" does not cover, so a
// lane's value goes to AudioUnitSetParameter on the AU's own handle instead,
// scaled to the parameter's range. Kept out of the JUCE translation unit:
// AudioToolbox stays in its own file, on macOS only.

#include <cstdint>
#include <memory>
#include <string>
#include <vector>

namespace siann::host::desktop {

class AuParameters {
public:
    virtual ~AuParameters() = default;
    // Any one thread at a time, the processing thread: no allocation, no lock.
    // An index past the list made at construction is ignored.
    virtual void set(std::uint32_t index, float normalized) const noexcept = 0;
};

#if defined(__APPLE__)
// Main thread: `ids` are the AU parameter ids JUCE lists, by index, as decimal
// strings; their ranges are read here (kAudioUnitProperty_ParameterInfo).
std::unique_ptr<AuParameters> makeAuParameters(void* audioUnit, const std::vector<std::string>& ids);
#else
inline std::unique_ptr<AuParameters> makeAuParameters(void*, const std::vector<std::string>&) { return nullptr; }
#endif

}  // namespace siann::host::desktop
