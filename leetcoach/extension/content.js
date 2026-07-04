// LeetCoach content script
// Runs on leetcode.com problem + contest pages.
// Job: read the problem/code context off the page, render the floating
// coach panel, and relay requests to background.js (which talks to the API).

const LC = {
  hintLevel: 1,
  maxHintLevel: 3,
  isContest: /\/contest\//.test(location.href),
  credits: null,
};

function getProblemText() {
  const titleEl = document.querySelector('[data-cy="question-title"], .css-v3d350, a[href*="/problems/"]');
  const descEl = document.querySelector('[data-track-load="description_content"], .question-content, .content__u3I1');
  return {
    title: (titleEl?.innerText || document.title || "").trim(),
    description: (descEl?.innerText || "").trim().slice(0, 6000),
  };
}

function getUserCode() {
  // Monaco editor renders lines individually; join what's visible.
  const lines = document.querySelectorAll(".view-line");
  if (!lines.length) return "";
  return Array.from(lines).map((l) => l.innerText).join("\n").slice(0, 6000);
}

function buildPanel() {
  const launcher = document.createElement("button");
  launcher.id = "lc-launcher";
  launcher.title = "Open LeetCoach";
  // Brain icon SVG
  launcher.innerHTML = `<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg">
    <path d="M4 20l6-14 4 8 3-5 3 11" stroke="#fff" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"/>
  </svg>`;
  document.body.appendChild(launcher);

  const panel = document.createElement("div");
  panel.id = "lc-panel";
  panel.innerHTML = `
    <div id="lc-header">
      <div class="lc-title">
        <div class="lc-logo-icon">🧠</div>
        LeetCoach
      </div>
      <div class="lc-header-right">
        <span class="lc-credits" id="lc-credits">-- credits</span>
        <button id="lc-close" title="Close">✕</button>
      </div>
    </div>
    <div id="lc-contest-banner">🏁 Contest active — hints &amp; pseudocode only. No full solutions.</div>
    <div id="lc-trail-track">
      <div class="lc-trail-step lc-done" data-step="1"></div>
      <div class="lc-trail-step" data-step="2"></div>
      <div class="lc-trail-step" data-step="3"></div>
    </div>
    <div class="lc-trail-label" id="lc-trail-label">Level 1 · Nudge → Approach → Pseudocode</div>
    <div id="lc-body">
      <div class="lc-msg">👋 Hey! I'm your AI coach. Try the problem yourself first — when you're stuck, hit <strong>Get a Hint</strong> for a nudge, or paste some code and click <strong>Review</strong>.</div>
    </div>
    <div class="lc-divider"></div>
    <div id="lc-actions">
      <button class="lc-btn lc-btn-primary" id="lc-hint">💡 Get a Hint</button>
      <button class="lc-btn lc-btn-secondary" id="lc-review">🔍 Review Code</button>
      <button class="lc-btn lc-btn-secondary" id="lc-complexity">⚡ Complexity</button>
      <button class="lc-btn ${LC.isContest ? "lc-btn-locked" : "lc-btn-solve"}" id="lc-solve" ${LC.isContest ? "disabled" : ""}>
        ${LC.isContest ? "🔒 Locked" : "✨ Full Solution"}
      </button>
    </div>
    <div id="lc-input-row">
      <textarea id="lc-input" rows="1" placeholder="Ask anything about this problem…"></textarea>
      <button id="lc-send" title="Send">→</button>
    </div>
  `;
  document.body.appendChild(panel);

  launcher.addEventListener("click", () => panel.classList.toggle("lc-open"));
  panel.querySelector("#lc-close").addEventListener("click", () => panel.classList.remove("lc-open"));

  if (LC.isContest) {
    panel.querySelector("#lc-contest-banner").classList.add("lc-show");
  }

  panel.querySelector("#lc-hint").addEventListener("click", () => sendRequest("hint"));
  panel.querySelector("#lc-review").addEventListener("click", () => sendRequest("review"));
  panel.querySelector("#lc-complexity").addEventListener("click", () => sendRequest("complexity"));
  panel.querySelector("#lc-solve").addEventListener("click", () => sendRequest("solve"));

  const inputEl = panel.querySelector("#lc-input");
  const sendBtn = panel.querySelector("#lc-send");

  sendBtn.addEventListener("click", () => {
    const val = inputEl.value.trim();
    if (val) {
      sendRequest("ask", val);
      inputEl.value = "";
      inputEl.style.height = "auto";
    }
  });

  // Auto-resize textarea
  inputEl.addEventListener("input", () => {
    inputEl.style.height = "auto";
    inputEl.style.height = Math.min(inputEl.scrollHeight, 100) + "px";
  });

  // Send on Enter (Shift+Enter for newline)
  inputEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      const val = inputEl.value.trim();
      if (val) {
        sendRequest("ask", val);
        inputEl.value = "";
        inputEl.style.height = "auto";
      }
    }
  });

  refreshCredits();
}

// Escape plain text for safe HTML insertion
function escapeHtml(str) {
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

// Render AI markdown safely: extract code first, escape, then re-apply formatting
function renderMarkdown(raw) {
  const codeBlocks = [];
  const inlineCodes = [];

  // Step 1: Lift out fenced code blocks (```) before any escaping
  let html = raw.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    const langLabel = lang ? `<span class="lc-code-lang">${escapeHtml(lang)}</span>` : "";
    codeBlocks.push(`<pre class="lc-pre">${langLabel}<code>${escapeHtml(code.trim())}</code></pre>`);
    return `\x00CODE${idx}\x00`;
  });

  // Step 2: Lift out inline code (`) before escaping
  html = html.replace(/`([^`\n]+)`/g, (_, code) => {
    const idx = inlineCodes.length;
    inlineCodes.push(`<code class="lc-inline-code">${escapeHtml(code)}</code>`);
    return `\x00INLINE${idx}\x00`;
  });

  // Step 3: Escape the remaining plain text
  html = escapeHtml(html);

  // Step 4: Apply inline markdown on now-safe text
  html = html
    .replace(/\*\*(.*?)\*\*/g, "<strong>$1</strong>")   // **bold**
    .replace(/\*((?!\*).+?)\*/g, "<em>$1</em>")          // *italic*
    .replace(/^#{1,3} (.+)$/gm, "<strong>$1</strong>")   // # headings → bold
    .replace(/\n/g, "<br>");                              // newlines

  // Step 5: Restore inline codes (already escaped inside)
  inlineCodes.forEach((code, idx) => {
    html = html.replace(`\x00INLINE${idx}\x00`, code);
  });

  // Step 6: Restore code blocks (already escaped inside, no <br> needed)
  codeBlocks.forEach((block, idx) => {
    html = html.replace(`\x00CODE${idx}\x00`, block);
  });

  return html;
}

function appendMessage(text, isUser = false, isLoading = false) {
  const body = document.getElementById("lc-body");
  const msg = document.createElement("div");
  msg.className = "lc-msg" + (isUser ? " lc-user" : "") + (isLoading ? " lc-loading" : "");

  if (isLoading) {
    msg.innerText = text;
  } else {
    msg.innerHTML = renderMarkdown(text);
  }

  body.appendChild(msg);
  body.scrollTop = body.scrollHeight;
  return msg;
}

function updateTrail() {
  document.querySelectorAll(".lc-trail-step").forEach((el) => {
    el.classList.toggle("lc-done", Number(el.dataset.step) <= LC.hintLevel);
  });
  const labels = ["Nudge", "Approach", "Pseudocode"];
  document.getElementById("lc-trail-label").innerText =
    `Level ${LC.hintLevel} · ${labels[LC.hintLevel - 1]} → Approach → Pseudocode`;
}

function setButtonsDisabled(disabled) {
  ["lc-hint", "lc-review", "lc-complexity", "lc-solve", "lc-send"].forEach((id) => {
    const el = document.getElementById(id);
    if (el && !el.dataset.permanentlyDisabled) {
      el.disabled = disabled;
    }
  });
}

async function sendRequest(mode, userText) {
  const { title, description } = getProblemText();
  const code = getUserCode();

  setButtonsDisabled(true);

  const loadingTexts = {
    hint: "Thinking of a nudge…",
    review: "Reading your code…",
    complexity: "Working out the complexity…",
    solve: "Putting together the solution…",
    ask: "Thinking…",
  };

  const loadingMsg = appendMessage(loadingTexts[mode] || "Thinking…", false, true);
  if (userText) appendMessage(userText, true);

  chrome.runtime.sendMessage(
    {
      type: "LC_REQUEST",
      payload: {
        mode,
        isContest: LC.isContest,
        hintLevel: LC.hintLevel,
        problemTitle: title,
        problemText: description,
        userCode: code,
        userText: userText || "",
      },
    },
    (response) => {
      loadingMsg.remove();
      setButtonsDisabled(false);

      // Re-lock solve in contest
      if (LC.isContest) {
        const solveBtn = document.getElementById("lc-solve");
        if (solveBtn) solveBtn.disabled = true;
      }

      if (!response || response.error) {
        appendMessage("⚠️ " + (response?.error || "Couldn't reach the backend. Make sure the server is running on localhost:8787."));
        return;
      }

      appendMessage(response.text);

      if (mode === "hint" && LC.hintLevel < LC.maxHintLevel) {
        LC.hintLevel += 1;
        updateTrail();
      }

      if (typeof response.creditsRemaining === "number") {
        LC.credits = response.creditsRemaining;
        const el = document.getElementById("lc-credits");
        if (el) el.innerText = `${LC.credits} credits`;
      }
    }
  );
}

function refreshCredits() {
  chrome.storage.local.get(["lc_credits"], (res) => {
    LC.credits = res.lc_credits ?? 10;
    const el = document.getElementById("lc-credits");
    if (el) el.innerText = `${LC.credits} credits`;
  });
}

// Wait for LeetCode's SPA to render the problem panel before injecting.
const observer = new MutationObserver(() => {
  if (document.querySelector('[data-track-load="description_content"], .question-content') && !document.getElementById("lc-panel")) {
    buildPanel();
  }
});
observer.observe(document.body, { childList: true, subtree: true });

// Fallback in case content is already present on load.
setTimeout(() => {
  if (!document.getElementById("lc-panel")) buildPanel();
}, 2000);
