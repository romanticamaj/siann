#include "siann/command/take.hpp"

namespace siann::command {

std::vector<Command> chooseTakeCommands(const model::Document&, std::string_view, std::uint8_t) {
    throw CommandError("not_implemented", "chooseTakeCommands is not implemented");
}

model::Document takeDocument(const model::Document&, std::string_view, std::uint8_t) {
    throw CommandError("not_implemented", "takeDocument is not implemented");
}

}  // namespace siann::command
