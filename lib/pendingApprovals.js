// In-memory registry of tool-call approvals the frontend hasn't answered yet.
// The agent loop awaits a Promise here; a separate HTTP request (the user
// clicking Approve/Reject in the UI) resolves it.

const pending = new Map(); // approvalId -> { resolve }

function createApproval(approvalId) {
  return new Promise((resolve) => {
    pending.set(approvalId, { resolve });
  });
}

function resolveApproval(approvalId, decision) {
  const entry = pending.get(approvalId);
  if (!entry) return false;
  entry.resolve(decision);
  pending.delete(approvalId);
  return true;
}

module.exports = { createApproval, resolveApproval };
