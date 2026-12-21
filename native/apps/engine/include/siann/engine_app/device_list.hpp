#pragma once

// engine.devices' hardware entries from a backend's two lists (Protocol v0 items
// 22 and 39). Pure, so the core-only build tests what the desktop build lists.

#include <string>
#include <vector>

#include "siann/protocol/transport_port.hpp"

namespace siann::engine_app {

// One device as a backend lists it, in its list of outputs or of inputs.
struct ListedDevice {
    std::string type;
    std::string name;
    bool isDefault = false;  // of that list
    // Its type selects input and output separately (Protocol v0 item 44).
    bool separateInputOutput = false;
};

// The outputs, id "<type>/<name>", then the inputs that are no output (outputChannels
// 0: an inputId only). isDefault is the default output and stays false on the latter;
// isDefaultInput marks the default input on either. Other channel counts stay
// unknown: the engine counts them on the device it has open, never by creating
// another driver instance. current is left false. separateInputOutput is the type's,
// carried to every entry of it.
std::vector<protocol::DeviceDescription> mergeDeviceLists(const std::vector<ListedDevice>& outputs,
                                                          const std::vector<ListedDevice>& inputs);

}  // namespace siann::engine_app
