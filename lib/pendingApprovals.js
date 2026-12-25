// In-memory registry of tool-call approvals the frontend hasn't answered yet.
// The agent loop awaits a Promise here; a separate HTTP request (the user
// clicking Approve/Reject in the UI) or an AbortSignal resolves it.

const pending = new Map(); // approvalId -> { resolve, cleanup }

function createApproval(approvalId, { signal } = {}) {
  if (signal?.aborted) {
    return Promise.resolve({ approved: false, cancelled: true });
  }
  return new Promise((resolve) => {
    const onAbort = () => {
      cancelApproval(approvalId);
    };
    const cleanup = () => {
      if (signal && typeof signal.removeEventListener === 'function') {
        signal.removeEventListener('abort', onAbort);
      }
    };
    pending.set(approvalId, { resolve, cleanup });
    if (signal && typeof signal.addEventListener === 'function') {
      signal.addEventListener('abort', onAbort, { once: true });
    }
  });
}

function resolveApproval(approvalId, decision) {
  const entry = pending.get(approvalId);
  if (!entry) return false;
  pending.delete(approvalId);
  entry.cleanup();
  entry.resolve(decision);
  return true;
}

function cancelApproval(approvalId) {
  return resolveApproval(approvalId, { approved: false, cancelled: true });
}

function getPendingCount() {
  return pending.size;
}

module.exports = { createApproval, resolveApproval, cancelApproval, getPendingCount };
