// LeetCoach background service worker.
// MVP: calls a local/dev backend. Swap BACKEND_URL for your deployed server later.

const BACKEND_URL = "http://localhost:8787";

chrome.runtime.onInstalled.addListener(() => {
  chrome.storage.local.get(["lc_credits"], (res) => {
    if (res.lc_credits === undefined) chrome.storage.local.set({ lc_credits: 10 });
  });
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type !== "LC_REQUEST") return false;

  (async () => {
    try {
      const { lc_credits = 10 } = await chrome.storage.local.get(["lc_credits"]);

      // "solve" costs more credits than a hint; reviews/complexity are cheap
      // to encourage using them freely. Contest mode never spends on "solve"
      // because it's disabled client-side AND the backend refuses it too.
      const cost = { hint: 1, review: 1, complexity: 1, solve: 3, ask: 1 }[message.payload.mode] ?? 1;

      if (lc_credits < cost) {
        sendResponse({ error: "Out of credits — solve a problem unassisted to earn more." });
        return;
      }

      const res = await fetch(`${BACKEND_URL}/coach`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(message.payload),
      });

      if (!res.ok) {
        const errText = await res.text();
        sendResponse({ error: `Server error (${res.status}): ${errText}` });
        return;
      }

      const data = await res.json();
      const remaining = lc_credits - cost;
      await chrome.storage.local.set({ lc_credits: remaining });
      sendResponse({ text: data.text, creditsRemaining: remaining });
    } catch (err) {
      sendResponse({ error: err.message || "network error" });
    }
  })();

  return true; // keep the message channel open for the async response
});

// Earning credits back: call this from a "mark solved" hook once you wire
// LeetCode's submit-success event. Left as an exported helper for now.
async function awardCreditForUnassistedSolve() {
  const { lc_credits = 10 } = await chrome.storage.local.get(["lc_credits"]);
  await chrome.storage.local.set({ lc_credits: lc_credits + 2 });
}
