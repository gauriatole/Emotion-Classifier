"use strict";

// Same labels and emojis as main.py
const EMOTIONS = {
  sadness:  { name: "Sadness",  emoji: "😢" },
  joy:      { name: "Joy",      emoji: "😄" },
  love:     { name: "Love",     emoji: "❤️" },
  anger:    { name: "Anger",    emoji: "😠" },
  fear:     { name: "Fear",     emoji: "😨" },
  surprise: { name: "Surprise", emoji: "😲" },
};

const SAMPLES = [
  ["sadness",  "I feel so alone since my best friend moved away"],
  ["joy",      "I am feeling really happy and excited about my new job"],
  ["love",     "I feel so loved and cared for when you hold my hand"],
  ["anger",    "I am furious that they lied to me again"],
  ["fear",     "I feel terrified walking home alone in the dark"],
  ["surprise", "I was amazed to find a surprise party waiting for me"],
];

const MAX_LENGTH = 2000;   // TextInput.max_length in main.py
const MODEL_WORDS = 50;    // max_sequence_length in main.py
const TIMEOUT_MS = 90000;  // a sleeping free server can take about a minute

const $ = (id) => document.getElementById(id);
const form = $("form");
const textarea = $("text");
const analyzeButton = $("analyze");
const analyzeLabel = $("analyzeLabel");
const errorBox = $("error");
const result = $("result");

let controller = null;     // the request in flight, if any
let bars = {};

/* ---------- Setup ---------- */

function buildBars() {
  const list = $("bars");
  list.replaceChildren();
  bars = {};

  for (const [key, { name }] of Object.entries(EMOTIONS)) {
    const item = document.createElement("li");
    item.className = "bar";
    item.style.setProperty("--c", `var(--${key})`);
    item.innerHTML = `<span>${name}</span><span class="track" aria-hidden="true"><span class="fill"></span></span><span class="value">–</span>`;
    list.append(item);
    bars[key] = item;
  }
}

function buildSamples() {
  for (const [key, sentence] of SAMPLES) {
    const chip = document.createElement("button");
    chip.type = "button";
    chip.className = "chip";
    chip.style.setProperty("--c", `var(--${key})`);
    chip.textContent = sentence;
    chip.addEventListener("click", () => {
      textarea.value = sentence;
      updateCounter();
      analyze();
    });
    $("samples").append(chip);
  }
}

/* ---------- UI helpers ---------- */

function updateCounter() {
  const length = textarea.value.length;
  const words = textarea.value.trim().split(/\s+/).filter(Boolean).length;
  const counter = $("counter");

  counter.textContent = `${length} / ${MAX_LENGTH}`;
  counter.classList.toggle("near", length >= MAX_LENGTH * 0.9 && length < MAX_LENGTH);
  counter.classList.toggle("full", length >= MAX_LENGTH);

  $("note").textContent = words > MODEL_WORDS
    ? `The model reads about the first ${MODEL_WORDS} words`
    : "Ctrl or ⌘ + Enter to analyze";
}

function showError(message) {
  errorBox.textContent = message;
  errorBox.hidden = false;
}

function clearError() {
  errorBox.hidden = true;
  textarea.removeAttribute("aria-invalid");
}

function setLoading(loading) {
  analyzeButton.disabled = loading;
  analyzeButton.classList.toggle("loading", loading);
  analyzeLabel.textContent = loading ? "Analyzing" : "Analyze emotion";
}

function resetResult() {
  result.dataset.state = "idle";
  document.body.style.removeProperty("--mood");
  $("ring").style.background = "";
  $("face").textContent = "💬";
  $("emotion").textContent = "Waiting for a sentence";
  $("confidence").textContent = "The scores for all six emotions will appear here.";
  $("analyzed").hidden = true;
  buildBars();
}

const percent = (p) => `${(p * 100).toFixed(1)}%`;

/* ---------- Rendering ---------- */

function renderResult(data) {
  // "all_probabilites" is spelled this way in the backend schema
  const scores = data.all_probabilites;
  const top = data.predicted_emotion;
  const ranked = Object.keys(EMOTIONS).sort((a, b) => scores[b] - scores[a]);

  // Ring: one segment per emotion, sized by its probability
  const total = ranked.reduce((sum, key) => sum + scores[key], 0) || 1;
  let start = 0;
  const segments = ranked.map((key) => {
    const end = start + (scores[key] / total) * 100;
    const segment = `var(--${key}) ${start}% ${end}%`;
    start = end;
    return segment;
  });

  document.body.style.setProperty("--mood", getComputedStyle(document.documentElement).getPropertyValue(`--${top}`).trim());

  // Restart the entrance animations
  result.dataset.state = "idle";
  void result.offsetWidth;
  result.dataset.state = "done";

  $("ring").style.background = `conic-gradient(${segments.join(", ")})`;
  $("face").textContent = EMOTIONS[top].emoji;
  $("emotion").textContent = EMOTIONS[top].name;
  $("confidence").textContent = `${percent(data.confidence)} confidence`;

  const list = $("bars");
  for (const key of ranked) {
    const item = bars[key];
    item.classList.toggle("top", key === top);
    item.querySelector(".value").textContent = percent(scores[key]);
    list.append(item); // reorder from highest to lowest
  }

  // Wait a frame so the bars animate from their previous width
  requestAnimationFrame(() => requestAnimationFrame(() => {
    for (const key of ranked) {
      bars[key].querySelector(".fill").style.transform = `scaleX(${scores[key]})`;
    }
  }));

  const analyzed = $("analyzed");
  const preview = data.text.length > 140 ? `${data.text.slice(0, 140)}…` : data.text;
  analyzed.textContent = `Analyzed: “${preview}”`;
  analyzed.hidden = false;

  if (window.matchMedia("(max-width: 860px)").matches) {
    result.scrollIntoView({ block: "start" });
  }
}

/* ---------- API ---------- */

function messageFor(status, body) {
  if (status === 422) {
    return body?.detail?.[0]?.msg
      ? `The server rejected that text: ${body.detail[0].msg}.`
      : "Enter between 1 and 2000 characters.";
  }
  if (status === 502 || status === 503) {
    return "The model is still starting up. Wait a few seconds and analyze again.";
  }
  return `The server could not analyze that (error ${status}). Try again shortly.`;
}

async function analyze() {
  // Curly apostrophes (common on phones) become straight ones, so
  // "can’t" is cleaned to "cant" by the backend, not "can t"
  const text = textarea.value.replace(/[‘’]/g, "'").trim();
  clearError();

  if (!/[a-z0-9]/i.test(text)) {
    textarea.setAttribute("aria-invalid", "true");
    showError(text ? "The model only reads English. Add some words in English." : "Write a sentence first.");
    textarea.focus();
    return;
  }

  controller?.abort(); // a newer request replaces an older one
  const current = new AbortController();
  controller = current;

  let timedOut = false;
  const timeout = setTimeout(() => { timedOut = true; current.abort(); }, TIMEOUT_MS);
  const slow = setTimeout(() => {
    $("confidence").textContent = "Still working. A sleeping server can take a minute to wake.";
  }, 5000);

  resetResult();
  result.dataset.state = "loading";
  $("emotion").textContent = "Reading your sentence";
  $("confidence").textContent = "Scoring six emotions.";
  setLoading(true);

  try {
    const response = await fetch("/predict", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: current.signal,
    });
    const body = await response.json().catch(() => null);

    if (!response.ok) throw new Error(messageFor(response.status, body));
    if (!body?.all_probabilites || !EMOTIONS[body.predicted_emotion]) {
      throw new Error("The server sent an unexpected response. Try again.");
    }

    if (controller !== current) return;
    renderResult(body);
    setStatus("ready", "Model ready");
  } catch (error) {
    if (controller !== current) return; // reset or replaced: stay quiet
    resetResult();
    if (timedOut) {
      showError("The server took too long to answer. Try again.");
    } else if (error instanceof TypeError) {
      showError("Can't reach the server. Check your connection and try again.");
    } else {
      showError(error.message);
    }
  } finally {
    clearTimeout(timeout);
    clearTimeout(slow);
    if (controller === current) {
      controller = null;
      setLoading(false);
    }
  }
}

function setStatus(state, label) {
  $("status").dataset.state = state;
  $("statusText").textContent = label;
}

async function checkHealth(attempt = 0) {
  try {
    const response = await fetch("/health");
    const data = await response.json();
    if (response.ok && data.model_loaded) return setStatus("ready", "Model ready");
    throw new Error("not ready");
  } catch {
    setStatus(attempt < 5 ? "checking" : "down", attempt < 5 ? "Connecting" : "Model offline");
    if (attempt < 5) setTimeout(() => checkHealth(attempt + 1), 4000);
  }
}

/* ---------- Events ---------- */

form.addEventListener("submit", (event) => {
  event.preventDefault();
  analyze();
});

textarea.addEventListener("input", () => {
  updateCounter();
  clearError();
});

textarea.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !analyzeButton.disabled) {
    event.preventDefault();
    analyze();
  }
});

$("reset").addEventListener("click", () => {
  controller?.abort();
  controller = null;
  setLoading(false);
  textarea.value = "";
  updateCounter();
  clearError();
  resetResult();
  textarea.focus();
});

buildBars();
buildSamples();
updateCounter();
checkHealth();
