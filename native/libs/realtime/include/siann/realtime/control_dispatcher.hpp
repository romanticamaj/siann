#pragma once

// The control dispatcher (revision 3.1, "Two channels into the audio
// thread"): the only producer of the driver's paramInbox. It maps entity
// parameters to graph slots for the published epoch, keeps the overlay of
// values held by open gestures, and re-sends that overlay after each graph
// publication so a held fader survives a recompile.
//
// Producer methods may be called from any non-realtime thread; they never
// wait for queue space, because pending values coalesce per parameter
// (latest wins). tick() runs on the dispatcher's own thread.

#include <cstdint>
#include <deque>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <utility>

#include "siann/graph/graph.hpp"
#include "siann/realtime/graph_driver.hpp"

namespace siann::realtime {

struct ParamKey {
    std::string entity;  // for example "track:trk_drums"
    std::uint32_t paramId = 0;
    friend auto operator<=>(const ParamKey&, const ParamKey&) = default;
};

class ControlDispatcher {
public:
    explicit ControlDispatcher(GraphDriver& driver) : driver_(driver) {}

    // Any non-realtime thread. A key held by holdValue() holds the new value.
    void setParameter(const ParamKey& key, double value, int rampFrames);
    void beginGesture(const ParamKey& key);
    void updateGesture(const ParamKey& key, double value, int rampFrames);
    // Ends the gesture and returns the last value, for the command layer to
    // commit as one revision; nullopt if no gesture was open or it never moved.
    std::optional<double> endGesture(const ParamKey& key);

    // The command side calls this after publishing a graph, with the slot of
    // every addressable entity in that graph and the MeterNode slot of every
    // metered entity ("track:<id>", "master"). Readings of the previous
    // graph are dropped.
    void graphPublished(std::uint64_t epoch, std::map<std::string, graph::NodeId> slots,
                        std::map<std::string, graph::NodeId> meterSlots = {});

    // Dispatcher thread: pushes pending changes to the driver (changes the
    // driver cannot take yet stay pending) and drains the meterOutbox, keeping
    // the latest sample per metered entity of the published epoch. Returns how
    // many changes were pushed.
    std::size_t tick();

    std::size_t pendingCount() const;
    bool gestureOpen(const ParamKey& key) const;

    // m6a-write-passes (spec, "Automation", Write modes, item 6). Any
    // non-realtime thread. openPass() opens the audio thread's capture entry
    // `passId` on `key`, closePass() closes it; tick() sends the commands of one
    // entity in order, each after the values of the entity given before it (so a
    // pass's first record holds the value sent before it, and its final value
    // is the last one given before the close, not a later gesture's), and after
    // every graph publication a rebind of each open entry follows its node into
    // the new graph. An entity without a slot in the published graph holds up
    // its own commands only. closePass() returns false when the entry's open had
    // not been sent: both are dropped, and the audio thread never knew it.
    void openPass(std::uint32_t passId, const ParamKey& key);
    bool closePass(std::uint32_t passId);
    // A value held across graph publications like a gesture's (a pass's
    // override mode, a latched value), re-sent after each publication until
    // released; holdValue also sends it now. releaseValue forgets it, with a
    // value of the key still to be sent.
    void holdValue(const ParamKey& key, double value);
    void releaseValue(const ParamKey& key);
    std::size_t pendingPassCommands() const;

    // Any non-realtime thread: the latest meter sample of an entity, or
    // nullopt before one has arrived for the published graph.
    std::optional<MeterSample> meter(const std::string& entity) const;
    // Timeline position (blockStart) of the newest accepted meter sample;
    // -1 before any.
    std::int64_t meterPlayhead() const;

private:
    struct Pending {
        double value = 0.0;
        int rampFrames = 0;
    };
    struct Gesture {
        std::optional<double> value;
    };
    struct PassOp {
        std::uint32_t passId = 0;
        ParamKey key;
        PassAction action = PassAction::open;
        // Values given before a later close of the entity: sent before this command.
        std::map<ParamKey, Pending> before;
    };
    // Under mutex_, on the dispatcher's thread. Both return the changes pushed.
    std::size_t sendPassOps();
    std::size_t sendValues();
    bool sendPassOp(PassOp& op, bool closeFollows, std::size_t& pushed);
    bool closeQueued(const std::string& entity) const;

    GraphDriver& driver_;
    mutable std::mutex mutex_;
    std::uint64_t epoch_ = 0;
    std::map<std::string, graph::NodeId> slots_;
    std::map<ParamKey, Pending> pending_;
    std::map<ParamKey, Gesture> gestures_;
    std::map<ParamKey, double> held_;                  // holdValue()
    std::map<std::uint32_t, ParamKey> openPasses_;     // passId -> key
    std::deque<PassOp> passOps_;                       // not sent yet, in order
    std::map<graph::NodeId, std::string> meterEntities_;  // meter slot -> entity, published epoch
    std::map<std::string, MeterSample> meters_;
    std::int64_t meterPlayhead_ = -1;
};

}  // namespace siann::realtime
