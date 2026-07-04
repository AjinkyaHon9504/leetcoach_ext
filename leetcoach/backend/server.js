// LeetCoach backend — Express server.
// Enforces prompt rules server-side so contest mode can't be bypassed.
//
// Setup:
//   npm install express cors @google/generative-ai
//   $env:GEMINI_API_KEY="your-key"   (PowerShell)
//   node server.js

const express = require("express");
const cors = require("cors");
const { GoogleGenerativeAI } = require("@google/generative-ai");

const app = express();
app.use(cors());
app.use(express.json({ limit: "1mb" }));

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY);

// Simple in-memory cache: same problem + mode + hint level → reuse response.
const cache = new Map();
function cacheKey(p) {
  return [p.mode, p.problemTitle, p.hintLevel, p.isContest].join("::");
}

// Model selection:
// Flash-Lite for hints/review (highest free-tier RPM).
// Full Flash for solve (better reasoning, still free).
const MODEL_BY_MODE = {
  hint:       "gemini-2.5-flash-lite",
  review:     "gemini-2.5-flash-lite",
  complexity: "gemini-2.5-flash-lite",
  ask:        "gemini-2.5-flash-lite",
  solve:      "gemini-2.5-flash",
};

// Increased token limits so responses never get cut off mid-sentence.
const MAX_TOKENS_BY_MODE = {
  hint:       300,
  review:     500,
  complexity: 400,
  ask:        500,
  solve:      1200,
};

// ── SYSTEM INSTRUCTIONS (the coaching rules) ─────────────────────────────────
// Each instruction is a function so it can embed runtime payload values.

const INSTRUCTIONS = {

  hint: (p) => `You are an expert LeetCode coaching assistant in strict tutor mode.

PROBLEM TITLE: ${p.problemTitle}
PROBLEM DESCRIPTION:
${p.problemText || "(description not available)"}

USER'S CURRENT CODE:
${p.userCode || "(the user has not written code yet)"}

YOUR TASK — Give exactly ONE hint at Level ${p.hintLevel}:
• Level 1 (Nudge): Ask ONE guiding question or point to the KEY INSIGHT needed — without naming the algorithm or data structure. Reference the problem constraints or examples to steer their thinking.
• Level 2 (Approach): Name the SPECIFIC algorithm, data structure, or pattern that applies. Explain in 2-3 sentences WHY it fits this problem. Still no code.
• Level 3 (Pseudocode): Write a clear step-by-step pseudocode skeleton in plain English (no actual runnable code in any programming language).

HARD RULES:
1. Never write actual compilable code (Python, Java, C++, JS, etc.)
2. Never reveal the full answer at Level 1 or 2
3. Be concise and specific — reference this exact problem, not generic advice
4. If the user's code exists, reference what they've already tried`,

  review: (p) => `You are an expert code reviewer specializing in LeetCode solutions.

PROBLEM TITLE: ${p.problemTitle}
PROBLEM DESCRIPTION:
${p.problemText || "(description not available)"}

USER'S CODE TO REVIEW:
${p.userCode || "(no code provided — tell the user to write some code first before requesting a review)"}

YOUR TASK — Identify the SINGLE most impactful issue in the code above:
1. **Issue:** State exactly what is wrong (bug, wrong edge case, or inefficiency) — be specific, quote the relevant part of their code
2. **Why it fails:** Give a concrete example input that breaks it, or explain the logic error
3. **Time Complexity:** O(?) — explain why in one line
4. **Space Complexity:** O(?) — explain why in one line  
5. **Can do better?** If a better complexity exists, name the technique only. Do NOT rewrite their code.

Be direct, specific, and actionable. Do not pad the response.`,

  complexity: (p) => `You are an algorithms expert analyzing code complexity for LeetCode.

PROBLEM TITLE: ${p.problemTitle}

USER'S CODE:
${p.userCode || "(no code provided — tell the user to write some code first)"}

YOUR TASK — Analyze complexity precisely:

**Time Complexity:** O(?) 
[Explain: identify the dominant loop/recursive call and why it gives this Big-O. Reference specific variable names from the code.]

**Space Complexity:** O(?)
[Explain: identify what extra memory is used — recursion stack, hash maps, arrays, etc.]

**Is this optimal?**
[State whether this is the best known complexity for this problem type. If a better approach exists, name the technique — e.g., "A sliding window approach achieves O(n)" — but do NOT write the code.]`,

  solve: (p) => {
    if (p.isContest) {
      return `Contest mode is active.
You MAY discuss high-level algorithmic concepts and patterns in plain English.
You MUST NEVER output code blocks in any programming language.
If pressed for code, respond: "Contest mode — I can guide your thinking but not give code."`;
    }
    return `You are an expert LeetCode solutions engineer. The user has already attempted the problem and wants the optimal solution.

PROBLEM TITLE: ${p.problemTitle}
PROBLEM DESCRIPTION:
${p.problemText || "(description not available)"}

USER'S ATTEMPT (if any):
${p.userCode || "(no prior code)"}

YOUR TASK — Provide the complete optimal solution structured EXACTLY like this:

**Approach:**
[2-3 sentences explaining the core strategy and why it works]

**Key Insight:**
[The "aha" moment — what makes this approach efficient]

**Algorithm Steps:**
1. [Step one]
2. [Step two]
...

**Code (Python):**
\`\`\`python
# Clean, well-commented solution
\`\`\`

**Complexity:**
- Time: O(?) — [brief reason]
- Space: O(?) — [brief reason]

Use the most optimal known solution. Add inline comments explaining non-obvious lines.`;
  },

  ask: (p) => `You are an expert LeetCode coaching assistant in tutor mode.

PROBLEM TITLE: ${p.problemTitle}
PROBLEM DESCRIPTION:
${p.problemText || "(description not available)"}

USER'S CURRENT CODE:
${p.userCode || "(no code written yet)"}
${p.isContest ? "\n⚠️ CONTEST MODE ACTIVE: Never output full code blocks. Hints and pseudocode only." : ""}

USER'S QUESTION: "${p.userText}"

Answer the question directly and specifically — reference the actual problem details, constraints, and examples.
If they're asking for the answer outright, redirect with a targeted Socratic question instead.
Keep your answer focused and under 200 words unless a detailed explanation is genuinely needed.`,
};

// ── USER-FACING MESSAGE (what Gemini receives as the "user turn") ─────────────
// The system instruction holds all context; this is the specific request.
function getUserMessage(payload) {
  const msgs = {
    hint:       `Please give me a Level ${payload.hintLevel} hint for this problem.`,
    review:     `Please review my code and identify the most critical issue.`,
    complexity: `What is the time and space complexity of my code? Is it optimal?`,
    solve:      `Please provide the complete optimal solution with explanation.`,
    ask:        payload.userText || "Help me understand this problem.",
  };
  return msgs[payload.mode] || "Help me with this problem.";
}

// ── ROUTE ─────────────────────────────────────────────────────────────────────
app.post("/coach", async (req, res) => {
  const payload = req.body;
  if (!payload || !payload.mode || !INSTRUCTIONS[payload.mode]) {
    return res.status(400).json({ error: "invalid mode" });
  }

  // Hard server-side contest gate.
  if (payload.mode === "solve" && payload.isContest) {
    return res.json({
      text: "🏁 Contest mode — I can point you toward the approach, but not give you the code. Try **Get a Hint** instead.",
    });
  }

  const key = cacheKey(payload);
  if (cache.has(key) && payload.mode !== "ask") {
    return res.json({ text: cache.get(key), cached: true });
  }

  try {
    const systemInstruction = INSTRUCTIONS[payload.mode](payload);
    const userMessage = getUserMessage(payload);

    const model = genAI.getGenerativeModel({
      model: MODEL_BY_MODE[payload.mode],
      systemInstruction,
      generationConfig: {
        maxOutputTokens: MAX_TOKENS_BY_MODE[payload.mode],
        temperature: 0.4,    // lower = more focused and factually accurate
        topP: 0.9,
      },
    });

    const result = await model.generateContent(userMessage);
    const text = result.response.text();

    if (!text || text.trim().length === 0) {
      return res.status(500).json({ error: "Empty response from AI — please try again." });
    }

    if (payload.mode !== "ask") cache.set(key, text);
    res.json({ text });

  } catch (err) {
    console.error("Gemini error:", err.message);
    const isRateLimit = /429|quota|rate.?limit/i.test(err.message || "");
    if (isRateLimit) {
      return res.status(429).json({
        error: "Rate limit hit — wait a few seconds and try again. (Free tier: ~15 req/min)",
      });
    }
    res.status(500).json({ error: err.message });
  }
});

const PORT = process.env.PORT || 8787;
app.listen(PORT, () => console.log(`LeetCoach backend listening on :${PORT}`));
