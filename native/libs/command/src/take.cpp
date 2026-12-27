#include "siann/command/take.hpp"

#include <algorithm>
#include <string>

namespace siann::command {

namespace {

std::int64_t startOf(const model::Clip& clip) {
    return clip.position.value;
}

std::int64_t endOf(const model::Clip& clip) {
    return clip.position.value + clip.length;
}

bool overlaps(const model::Clip& a, const model::Clip& b) {
    return startOf(a) < endOf(b) && startOf(b) < endOf(a);
}

bool byStart(const model::Clip* a, const model::Clip* b) {
    return startOf(*a) != startOf(*b) ? startOf(*a) < startOf(*b) : a->id < b->id;
}

Command setMute(const std::string& clipId, bool muted) {
    return Command::fromJson(json::Value(json::Object{
        {"op", json::Value("clip.set_mute")}, {"clipId", json::Value(clipId)}, {"muted", json::Value(muted)}}));
}

}  // namespace

std::vector<Command> chooseTakeCommands(const model::Document& document, std::string_view trackId, std::uint8_t lane) {
    if (document.track(trackId) == nullptr) {
        throw CommandError("not_found", "no track " + std::string(trackId));
    }
    // The track's audio clips whose position is in the audio domain.
    std::vector<const model::Clip*> clips;
    for (const model::Clip* clip : document.clipsOnTrack(trackId)) {
        if (clip->position.domain == time::Domain::audio) {
            clips.push_back(clip);
        }
    }
    const auto rival = [&](const model::Clip& take) {
        return [&take](const model::Clip* other) { return other->lane != take.lane && overlaps(*other, take); };
    };
    std::vector<const model::Clip*> takes;
    for (const model::Clip* clip : clips) {
        if (clip->lane == lane && std::any_of(clips.begin(), clips.end(), rival(*clip))) {
            takes.push_back(clip);
        }
    }
    if (takes.empty()) {
        throw CommandError("not_found", "track " + std::string(trackId) + " has no take on lane " + std::to_string(lane));
    }
    std::vector<const model::Clip*> unmute;
    std::vector<const model::Clip*> mute;
    for (const model::Clip* take : takes) {
        if (take->muted) {
            unmute.push_back(take);
        }
    }
    for (const model::Clip* clip : clips) {
        if (clip->lane != lane && !clip->muted &&
            std::any_of(takes.begin(), takes.end(), [&](const model::Clip* take) { return overlaps(*clip, *take); })) {
            mute.push_back(clip);
        }
    }
    std::sort(unmute.begin(), unmute.end(), byStart);
    std::sort(mute.begin(), mute.end(), byStart);
    std::vector<Command> commands;
    commands.reserve(unmute.size() + mute.size());
    for (const model::Clip* clip : unmute) {
        commands.push_back(setMute(clip->id, false));
    }
    for (const model::Clip* clip : mute) {
        commands.push_back(setMute(clip->id, true));
    }
    return commands;
}

model::Document takeDocument(const model::Document& document, std::string_view trackId, std::uint8_t lane) {
    const std::vector<Command> commands = chooseTakeCommands(document, trackId, lane);
    return commands.empty() ? document : prepareTransaction(document, commands).result;
}

}  // namespace siann::command
