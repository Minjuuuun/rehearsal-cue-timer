import {
  parsePlan, createTimer, toggle, next, skip, reset, snapshot, results, toCSV,
  formatTime, formatDiff, DEMO_TSV,
} from "./timer.mjs";

const CHANNEL = "rehearsal-cue-timer-v1";
const PRESETS = {
  "10min": DEMO_TSV,
  "lightning": "Hook\t0:30\nOne idea\t3:00\nAsk\t1:30",
};
const $ = (id) => document.getElementById(id);
const page = document.body.dataset.page;
const channel = typeof BroadcastChannel === "function" ? new BroadcastChannel(CHANNEL) : null;

function paint(snap, nameMap) {
  // shared painting of the live clock for both pages
  const over = snap.isOver;
  const main = snap.status === "finished" ? "Done"
    : over ? "+" + formatTime(snap.overtime) : formatTime(snap.remaining);
  const sub = snap.status === "idle" ? `Target ${formatTime(snap.target)}`
    : snap.status === "finished" ? "All sections finished"
    : over ? `Over target ${formatTime(snap.target)}`
    : `Elapsed ${formatTime(snap.elapsed)} of ${formatTime(snap.target)}`;
  const pct = snap.status === "finished" ? 100
    : snap.target === 0 ? (snap.status === "idle" ? 0 : 100)
    : Math.min(100, (snap.elapsed / snap.target) * 100);
  nameMap.main.textContent = main;
  nameMap.sub.textContent = sub;
  nameMap.title.textContent = snap.status === "finished" ? "Finished" : snap.title;
  nameMap.next.textContent = snap.nextTitle && snap.status !== "finished" ? "Next: " + snap.nextTitle : "";
  $("bar-fill").style.width = pct + "%";
  nameMap.root.dataset.over = String(over);
  nameMap.root.dataset.status = snap.status;
}

// ------------------------------------------------------------------ controller
function initController() {
  let state = null;
  let tickId = null;
  const planText = $("plan-text");

  const saved = (() => { try { return localStorage.getItem("cue-plan-text"); } catch { return null; } })();
  const preset = new URLSearchParams(location.search).get("preset");
  planText.value = PRESETS[preset] ?? saved ?? DEMO_TSV;

  function broadcast() {
    if (!channel || !state) return;
    channel.postMessage({ type: "state", state, sentAt: Date.now() });
  }

  function applyPlan() {
    const { segments, errors } = parsePlan(planText.value);
    const ul = $("plan-errors");
    ul.replaceChildren(...errors.map((e) => Object.assign(document.createElement("li"), { textContent: e })));
    if (segments.length === 0) return;
    try { localStorage.setItem("cue-plan-text", planText.value); } catch { /* private mode */ }
    state = createTimer(segments);
    const total = segments.reduce((a, s) => a + s.target, 0);
    $("plan-total").textContent = `${segments.length} sections · ${formatTime(total)} planned`;
    $("run-panel").hidden = false;
    $("result-panel").hidden = true;
    broadcast();
    render();
  }

  function render() {
    if (!state) return;
    const now = Date.now();
    const snap = snapshot(state, now);
    $("seg-count").textContent = state.status === "finished" ? "" : `Section ${snap.index + 1} of ${snap.count}` + (snap.status === "paused" ? " · paused" : "");
    paint(snap, { main: $("time-main"), sub: $("time-sub"), title: $("seg-title"), next: $("next-title"), root: $("time-main") });
    $("btn-toggle").textContent = { idle: "Start", running: "Pause", paused: "Resume", finished: "Done" }[state.status];
    $("btn-toggle").disabled = state.status === "finished";
    $("btn-next").disabled = state.status === "idle" || state.status === "finished";
    $("btn-skip").disabled = $("btn-next").disabled;
    $("btn-next").textContent = snap.status === "finished" ? "Next section" : snap.index === snap.count - 1 ? "Finish" : "Next section";
    renderResults(now);
  }

  function renderResults(now) {
    const show = state.done.some(Boolean);
    $("result-panel").hidden = !show;
    if (!show) return;
    const res = results(state, now);
    const tbody = document.querySelector("#result-table tbody");
    tbody.replaceChildren(...res.rows.map((r, i) => {
      const tr = document.createElement("tr");
      tr.dataset.status = r.status;
      const cells = [
        i + 1, r.title, formatTime(r.target),
        r.actual === null ? (r.status === "skipped" ? "skipped" : "–") : formatTime(r.actual),
        r.diff === null ? "–" : formatDiff(r.diff),
      ];
      cells.forEach((c, j) => {
        const td = document.createElement("td");
        td.textContent = c;
        if (j >= 2) td.className = "num";
        if (j === 4 && r.diff !== null) td.dataset.sign = r.diff > 0 ? "over" : r.diff < 0 ? "under" : "zero";
        tr.append(td);
      });
      return tr;
    }));
    const tf = document.querySelector("#result-table tfoot");
    const tr = document.createElement("tr");
    [["", ""], ["Total", ""], [formatTime(res.totalTarget), "num"], [formatTime(res.totalActual), "num"], [formatDiff(res.totalDiff), "num"]].forEach(([t, c]) => {
      const td = document.createElement("td"); td.textContent = t; if (c) td.className = c; tr.append(td);
    });
    tf.replaceChildren(tr);
  }

  function act(fn) {
    if (!state) return;
    state = fn(state, Date.now());
    broadcast();
    render();
  }

  function startTick() {
    clearInterval(tickId);
    // display refresh only; elapsed time always comes from timestamps
    tickId = setInterval(render, 200);
  }

  $("btn-apply").addEventListener("click", applyPlan);
  $("btn-demo").addEventListener("click", () => { planText.value = DEMO_TSV; applyPlan(); });
  $("btn-toggle").addEventListener("click", () => act(toggle));
  $("btn-next").addEventListener("click", () => act(next));
  $("btn-skip").addEventListener("click", () => act(skip));
  $("btn-reset").addEventListener("click", () => act((s) => reset(s)));
  $("btn-display").addEventListener("click", () => window.open("display.html", "cue-display", "popup,width=1000,height=620"));
  $("btn-csv").addEventListener("click", () => {
    if (!state) return;
    const csv = toCSV(results(state, Date.now()));
    const blob = new Blob(["﻿", csv], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "result.csv";
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  });

  document.addEventListener("keydown", (e) => {
    const t = e.target;
    if (t && (t.tagName === "TEXTAREA" || t.tagName === "INPUT" || t.tagName === "SELECT" || t.isContentEditable)) return;
    if (e.ctrlKey || e.metaKey || e.altKey || !state) return;
    if (e.code === "Space") { e.preventDefault(); act(toggle); }
    else if (e.key === "Enter") {
      // Enter on a focused button would also click it; keep one action per press
      e.preventDefault(); act(next);
    }
  });

  if (channel) channel.addEventListener("message", (e) => { if (e.data?.type === "hello") broadcast(); });

  applyPlan();
  startTick();
}

// ---------------------------------------------------------------------- display
function initDisplay() {
  let state = null;
  const root = $("disp");
  function render() {
    if (!state) return;
    const snap = snapshot(state, Date.now());
    $("d-status").textContent = snap.status === "finished" ? "" : `Section ${snap.index + 1} of ${snap.count}` + (snap.status === "paused" ? " · paused" : snap.status === "idle" ? " · ready" : "");
    paint(snap, { main: $("d-time"), sub: $("d-sub"), title: $("d-title"), next: $("d-next"), root });
  }
  if (channel) {
    channel.addEventListener("message", (e) => {
      if (e.data?.type === "state") { state = e.data.state; render(); }
    });
    channel.postMessage({ type: "hello" });
  }
  setInterval(render, 200);
  $("btn-full").addEventListener("click", () => {
    if (document.fullscreenElement) document.exitFullscreen();
    else document.documentElement.requestFullscreen?.();
  });
  document.addEventListener("fullscreenchange", () => { $("btn-full").hidden = !!document.fullscreenElement; });
}

if (page === "controller") initController();
else if (page === "display") initDisplay();
