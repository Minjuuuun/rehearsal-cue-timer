// Pure timer logic. No DOM, no timers: every function takes `now` (ms) explicitly,
// so elapsed time is always derived from reference timestamps, never from tick counts.

export const MAX_SEGMENTS = 20;

export const DEMO_TSV = "Opening\t1:00\nMain point\t7:00\nClose\t2:00";

/** "1:05" -> 65, "90" -> 90, "1:02:03" -> 3723, "0" -> 0. Invalid/empty -> null. */
export function parseDuration(input) {
  if (input === null || input === undefined) return null;
  const s = String(input).trim();
  if (s === "") return null;
  if (/^\d+$/.test(s)) return Number(s);
  const m = s.match(/^(\d+):([0-5]?\d)(?::([0-5]?\d))?$/);
  if (!m) return null;
  if (m[3] !== undefined) return Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]);
  return Number(m[1]) * 60 + Number(m[2]);
}

/**
 * Parse pasted plan text. One segment per line: `title<TAB>time`.
 * Falls back to last comma, then last whitespace-separated token.
 * Returns { segments: [{title, target}], errors: [string] }.
 */
export function parsePlan(text) {
  const segments = [];
  const errors = [];
  const lines = String(text ?? "").split(/\r?\n/);
  let lineNo = 0;
  for (const raw of lines) {
    lineNo++;
    if (raw.trim() === "") continue;
    let title, time;
    if (raw.includes("\t")) {
      const i = raw.lastIndexOf("\t");
      title = raw.slice(0, i); time = raw.slice(i + 1);
    } else if (raw.includes(",")) {
      const i = raw.lastIndexOf(",");
      title = raw.slice(0, i); time = raw.slice(i + 1);
    } else {
      const m = raw.trim().match(/^(.*\S)\s+(\S+)$/);
      if (!m) { errors.push(`Line ${lineNo}: need a title and a time`); continue; }
      title = m[1]; time = m[2];
    }
    title = title.trim();
    const target = parseDuration(time);
    if (target === null) { errors.push(`Line ${lineNo}: "${time.trim()}" is not a time (use m:ss or seconds)`); continue; }
    if (title === "") { errors.push(`Line ${lineNo}: title is empty`); continue; }
    segments.push({ title, target });
  }
  if (segments.length > MAX_SEGMENTS) {
    errors.push(`Too many segments (${segments.length}); the limit is ${MAX_SEGMENTS}`);
    segments.length = MAX_SEGMENTS;
  }
  if (segments.length === 0 && errors.length === 0) errors.push("Add at least one segment");
  return { segments, errors };
}

export function formatTime(totalSeconds) {
  const neg = totalSeconds < 0;
  let s = Math.round(Math.abs(totalSeconds));
  const h = Math.floor(s / 3600); s -= h * 3600;
  const m = Math.floor(s / 60); s -= m * 60;
  const body = h > 0
    ? `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`
    : `${m}:${String(s).padStart(2, "0")}`;
  return (neg ? "-" : "") + body;
}

export function formatDiff(sec) {
  if (sec === 0) return "±0:00";
  return (sec > 0 ? "+" : "-") + formatTime(Math.abs(sec));
}

// ---- state machine (immutable) ----------------------------------------------
// status: "idle" | "running" | "paused" | "finished"
// done[i] = null (not done) | { ms, skipped }

export function createTimer(segments) {
  if (!Array.isArray(segments) || segments.length === 0) throw new Error("segments required");
  return {
    segments: segments.map((s) => ({ title: String(s.title), target: Math.max(0, Math.floor(s.target)) })),
    status: "idle",
    index: 0,
    accMs: 0,        // ms accumulated in current segment before the latest start
    startedAt: null, // timestamp of latest start/resume, null when not running
    done: segments.map(() => null),
  };
}

export function currentMs(state, now) {
  if (state.status === "running") return state.accMs + Math.max(0, now - state.startedAt);
  if (state.status === "paused") return state.accMs;
  return 0;
}

export function start(state, now) {
  if (state.status !== "idle") return state;
  return { ...state, status: "running", startedAt: now, accMs: 0 };
}

export function pause(state, now) {
  if (state.status !== "running") return state;
  return { ...state, status: "paused", accMs: currentMs(state, now), startedAt: null };
}

export function resume(state, now) {
  if (state.status !== "paused") return state;
  return { ...state, status: "running", startedAt: now };
}

export function toggle(state, now) {
  if (state.status === "idle") return start(state, now);
  if (state.status === "running") return pause(state, now);
  if (state.status === "paused") return resume(state, now);
  return state;
}

function advance(state, now, skipped) {
  if (state.status !== "running" && state.status !== "paused") return state;
  const ms = currentMs(state, now);
  const done = state.done.slice();
  done[state.index] = { ms, skipped };
  if (state.index >= state.segments.length - 1) {
    return { ...state, done, status: "finished", accMs: 0, startedAt: null };
  }
  return {
    ...state, done, index: state.index + 1, accMs: 0,
    startedAt: state.status === "running" ? now : null,
  };
}

/** Finish current segment with its real elapsed time and go to the next. */
export function next(state, now) { return advance(state, now, false); }

/** Skip current segment: it is recorded as skipped and excluded from totals. */
export function skip(state, now) { return advance(state, now, true); }

/** Back to the start, keeping the plan. */
export function reset(state) { return createTimer(state.segments); }

/** Live view for display windows and the UI. Seconds are whole numbers. */
export function snapshot(state, now) {
  const seg = state.segments[state.index];
  const ms = currentMs(state, now);
  const elapsed = Math.floor(ms / 1000);
  const remaining = state.status === "finished" ? 0 : Math.max(0, seg.target - elapsed);
  const overtime = state.status === "finished" ? 0 : Math.max(0, elapsed - seg.target);
  return {
    status: state.status,
    index: state.index,
    count: state.segments.length,
    title: seg.title,
    target: seg.target,
    elapsed,
    remaining,
    overtime,
    isOver: overtime > 0,
    nextTitle: state.segments[state.index + 1]?.title ?? null,
  };
}

/** Per-segment results plus totals. Skipped and not-reached segments are excluded from totals. */
export function results(state, now) {
  const live = (state.status === "running" || state.status === "paused") ? currentMs(state, now) : null;
  let totalTarget = 0, totalActual = 0;
  const rows = state.segments.map((seg, i) => {
    let d = state.done[i];
    let status = "pending";
    let actual = null;
    if (d) {
      status = d.skipped ? "skipped" : "done";
      actual = d.skipped ? null : Math.round(d.ms / 1000);
    } else if (live !== null && i === state.index) {
      status = "in-progress";
      actual = Math.round(live / 1000);
    }
    const counted = actual !== null && status !== "in-progress";
    const diff = actual === null ? null : actual - seg.target;
    if (counted) { totalTarget += seg.target; totalActual += actual; }
    return { title: seg.title, target: seg.target, actual, diff, status };
  });
  return { rows, totalTarget, totalActual, totalDiff: totalActual - totalTarget };
}

function csvCell(v) {
  let s = String(v ?? "");
  // neutralise spreadsheet formula injection from pasted titles
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}

/** CSV in seconds (machine friendly) with a TOTAL row. */
export function toCSV(res) {
  const out = [["segment", "title", "target_sec", "actual_sec", "diff_sec", "status"].join(",")];
  res.rows.forEach((r, i) => {
    out.push([i + 1, csvCell(r.title), r.target, r.actual ?? "", r.diff ?? "", r.status].join(","));
  });
  out.push(["", "TOTAL", res.totalTarget, res.totalActual, res.totalDiff, ""].join(","));
  return out.join("\r\n") + "\r\n";
}
