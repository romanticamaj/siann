#include "siann/engine_app/device_list.hpp"

#include <algorithm>
#include <utility>

namespace siann::engine_app {

std::vector<protocol::DeviceDescription> mergeDeviceLists(const std::vector<ListedDevice>& outputs,
                                                          const std::vector<ListedDevice>& inputs) {
    std::vector<protocol::DeviceDescription> out;
    for (const ListedDevice& one : outputs) {
        out.push_back({one.type + "/" + one.name, one.type, one.name, one.isDefault, false});
        out.back().separateInputOutput = one.separateInputOutput;
    }
    for (const ListedDevice& one : inputs) {
        const std::string id = one.type + "/" + one.name;
        const auto listed = std::find_if(out.begin(), out.end(),
                                         [&](const protocol::DeviceDescription& entry) { return entry.id == id; });
        if (listed != out.end()) {
            listed->isDefaultInput = one.isDefault;
            continue;
        }
        protocol::DeviceDescription input{id, one.type, one.name, false, false};
        input.outputChannels = 0;
        input.isDefaultInput = one.isDefault;
        input.separateInputOutput = one.separateInputOutput;
        out.push_back(std::move(input));
    }
    return out;
}

}  // namespace siann::engine_app
