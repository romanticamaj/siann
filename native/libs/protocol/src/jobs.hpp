#pragma once

// Jobs v0 (architecture spec, "Commands and jobs", Jobs v0): in-memory jobs
// run one at a time in creation order, on one worker thread (the
// offline-render thread) or, without it, by runQueued() on the caller's
// thread. A render job renders an immutable document snapshot offline and
// writes <bundle>/renders/<name>.wav atomically. A peaks job (Protocol v0
// item 23) computes one media file's peak pyramid and writes
// <bundle>/peaks/<hex>.peaks atomically. Jobs are not journaled; render and
// peaks jobs change nothing in the document. An import job (Jobs v0, import)
// writes its media and peaks on the worker, then waits, still running, until the
// command thread has committed media.add (takeFinishedImports, complete). A recover
// job (record.recover_take) does the same with a pending take (m6b-commit-off-thread:
// takeFinishedRecovers). A bounce job (render.bounce, m6c-bounce) runs the engine
// host's render of the live graph and writes each output as media and peaks, then
// waits, still running, until the command thread has given the graph back and
// committed the media.add revision (takeFinishedBounces), success or failure.

#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstddef>
#include <cstdint>
#include <deque>
#include <filesystem>
#include <map>
#include <mutex>
#include <optional>
#include <string>
#include <thread>
#include <utility>

#include <memory>
#include <vector>

#include <functional>

#include "siann/engine/offline.hpp"
#include "siann/hash/json.hpp"
#include "siann/hash/sha256.hpp"
#include "siann/model/document.hpp"
#include "siann/protocol/bounce_port.hpp"
#include "siann/session/media_import.hpp"
#include "siann/session/takes.hpp"

namespace siann::protocol::detail {

enum class JobState { queued, running, done, failed };

struct RenderRequest {
    std::string name;  // already checked: no path
    std::int64_t start = 0;
    std::int64_t frames = -1;  // -1: to the end of the document
    model::Document document;
    std::filesystem::path bundle;
    // The render's own plugin instances (Jobs v0, plugins); nullptr: every slot
    // passes through. Handed back to the command thread when the job ends.
    std::shared_ptr<engine::PluginNodeSource> plugins;
};

// One media file's peak pyramid (Protocol v0 item 23).
struct PeaksRequest {
    std::filesystem::path bundle;
    hash::Digest contentHash{};
    model::MediaFormat format = model::MediaFormat::wav;
};

// media.import (Jobs v0, import): the worker prepares (decodes, converts, writes
// media and peaks); the command thread commits media.add and only then reports
// the job done.
struct ImportRequest {
    std::filesystem::path bundle;
    std::int64_t sessionRate = 0;
    std::filesystem::path path;
    // Opens the file; empty: session::openImportSource (tests pass a paced source).
    std::function<session::ImportSource(const std::filesystem::path&)> open;
    // The session the job imports into, compared by address on the command thread.
    const void* owner = nullptr;
};

// An import whose files are written, waiting for the command thread's commit.
struct FinishedImport {
    std::string jobId;
    const void* owner = nullptr;
    session::PreparedImport prepared;
};

// record.recover_take {accept: true}: the worker prepares the take; the command
// thread commits it and only then reports the job done.
struct RecoverRequest {
    std::filesystem::path bundle;
    std::string takeId;
    std::optional<std::string> trackId;  // where to place it, when the client said
    // Prepares the take; empty: session::prepareTake (tests hold it).
    std::function<session::PreparedTake(const std::filesystem::path&, const std::string&, const std::atomic<bool>*)>
        prepare;
    const void* owner = nullptr;  // as ImportRequest's
};

// A take prepared, waiting for the command thread's commit.
struct FinishedRecover {
    std::string jobId;
    const void* owner = nullptr;
    std::optional<std::string> trackId;
    session::PreparedTake prepared;
};

// render.bounce (Jobs v0, bounce): the engine host's render, made by
// BouncePort::beginBounce on the command thread.
struct BounceRequest {
    std::unique_ptr<BounceRender> render;
    std::filesystem::path bundle;
    std::int64_t sessionRate = 0;
    std::string sourceRevision;
    const void* owner = nullptr;  // as ImportRequest's
};

// A bounce whose render ended: its outputs written (one PreparedImport per target,
// in order) or the failure. Every one reaches the command thread, which gives the
// graph back first.
struct FinishedBounce {
    std::string jobId;
    const void* owner = nullptr;
    std::string sourceRevision;
    std::vector<session::PreparedImport> prepared;
    std::string errorCode;  // set: the job fails with it
    std::string errorMessage;
};

class JobRunner {
public:
    // `wake` runs (on the worker, outside the lock) when a job is ready for its
    // commit, so a waiting command thread picks it up at once.
    explicit JobRunner(bool workerThread, std::function<void()> wake = {});
    ~JobRunner();
    JobRunner(const JobRunner&) = delete;
    JobRunner& operator=(const JobRunner&) = delete;

    // Queues a render and returns its id ("job_<n>").
    std::string startRender(RenderRequest request);
    // Queues a peak pyramid computation and returns its id.
    std::string startPeaks(PeaksRequest request);
    // Queues an import and returns its id.
    std::string startImport(ImportRequest request);
    // The imports prepared since the last call, still `running`, for the command
    // thread to commit (or discard). Each is then completed or failed below.
    std::vector<FinishedImport> takeFinishedImports();
    // Queues the preparation of a pending take and returns its id.
    std::string startRecover(RecoverRequest request);
    // As takeFinishedImports, the takes prepared since the last call.
    std::vector<FinishedRecover> takeFinishedRecovers();
    // Queues a bounce and returns its id.
    std::string startBounce(BounceRequest request);
    // The bounces whose render ended since the last call, still `running`, for the
    // command thread to finish (endBounce, then commit or fail).
    std::vector<FinishedBounce> takeFinishedBounces();
    // Ends a bounce's render early: a queued one is finished at once (cancelled), a
    // running one is cancelled at its next block; then waits until its render has
    // returned. False for an unknown id or on timeout.
    bool cancelBounce(const std::string& jobId, std::chrono::milliseconds timeout);
    void complete(const std::string& jobId, json::Value result);
    void fail(const std::string& jobId, std::string code, std::string message);
    // Cancels every job that has yet to commit into the session, the imports and the
    // recovers: queued ones and prepared ones awaiting their commit end failed
    // (cancelled) at once, the files they made removed (a take stays pending); a
    // running one is interrupted and ends so at its next block.
    void cancelUncommitted();
    // A job that ran inside its request on the command thread (plugin.instantiate):
    // recorded done or failed, so job.status answers it. Returns its id.
    std::string recordDone(std::string kind, json::Value result);
    std::string recordFailed(std::string kind, std::string code, std::string message);
    // The plugin instance sets of the render jobs that ended since the last call,
    // for the command thread to destroy.
    std::vector<std::shared_ptr<engine::PluginNodeSource>> takeFinishedPlugins();
    // {jobId, kind, state, result?, error?}, or nullopt for an unknown id.
    std::optional<json::Value> status(const std::string& jobId) const;
    // The job's state; nullopt for an unknown id.
    std::optional<JobState> state(const std::string& jobId) const;
    // {code, message} of a failed job; nullopt for any other.
    std::optional<std::pair<std::string, std::string>> failure(const std::string& jobId) const;
    // Runs every queued job on the calling thread; returns how many ran.
    std::size_t runQueued();
    // Waits until the job is done or failed; false on timeout or unknown id.
    bool wait(const std::string& jobId, std::chrono::milliseconds timeout);
    // Stops and joins the worker; queued jobs stay queued.
    void stop();

private:
    struct Job {
        std::string id;
        std::string kind = "render";
        JobState state = JobState::queued;
        std::optional<RenderRequest> request;  // until it runs (kind render)
        std::optional<PeaksRequest> peaks;     // until it runs (kind peaks)
        std::optional<ImportRequest> import;   // until it runs (kind media.import)
        std::optional<RecoverRequest> recover;  // until it runs (kind record.recover_take)
        std::optional<BounceRequest> bounce;    // until it runs (kind render.bounce)
        bool renderEnded = false;               // kind render.bounce: in finishedBounces_ or taken
        std::shared_ptr<session::ImportProgress> progress;  // kind media.import
        std::shared_ptr<std::atomic<bool>> cancel;          // kind record.recover_take
        media::AudioSource* liveSource = nullptr;  // while the worker reads it
        json::Value result;
        std::string errorCode;
        std::string errorMessage;
    };

    // Runs the oldest queued job; false when none is queued.
    bool runOne(std::unique_lock<std::mutex>& lock);
    // The worker's part of an import; the lock is released while it reads.
    void runImport(std::unique_lock<std::mutex>& lock, Job& job, ImportRequest request);
    void runRecover(std::unique_lock<std::mutex>& lock, Job& job, RecoverRequest request);
    void runBounce(std::unique_lock<std::mutex>& lock, Job& job, BounceRequest request);
    // With the lock held: a bounce that never ran, handed to the command thread cancelled.
    void finishUnrun(Job& job, BounceRequest request);
    // Both called with the lock held: ends a job failed; tells everyone who waits
    // that one is ready for its commit.
    static void setFailed(Job& job, std::string code, std::string message);
    void announceReady(std::unique_lock<std::mutex>& lock);
    void work();

    mutable std::mutex mutex_;
    std::condition_variable changed_;
    std::map<std::string, Job> jobs_;
    std::deque<std::string> queue_;
    std::vector<std::shared_ptr<engine::PluginNodeSource>> finishedPlugins_;
    std::vector<FinishedImport> finishedImports_;
    std::vector<FinishedRecover> finishedRecovers_;
    std::vector<FinishedBounce> finishedBounces_;
    std::function<void()> wake_;
    std::uint64_t next_ = 1;
    bool stopping_ = false;
    std::thread worker_;
};

}  // namespace siann::protocol::detail
