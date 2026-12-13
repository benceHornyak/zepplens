const $ = (selector) => document.querySelector(selector);
const motion = matchMedia("(prefers-reduced-motion: reduce)");
let expires = Number("EXPIRES_VALUE");
const limit = Number("LIMIT_VALUE");
let path = "/callback/CALLBACK_VALUE";
const returning = path.startsWith("/setup/");
let chosen = null;
let ended = false;
let busy = false;
let selection = 0;
function theme(dark) {
  document.documentElement.style.colorScheme = dark ? "dark" : "light";
  $("#theme").setAttribute("aria-pressed", String(dark));
}
theme(matchMedia("(prefers-color-scheme: dark)").matches);
$("#theme").onclick = () => theme($("#theme").getAttribute("aria-pressed") !== "true");

function artwork(complete) {
  const lines = $("#lines");
  lines.replaceChildren();
  for (let i = 0; i < 34; i++) {
    const line = document.createElementNS("http://www.w3.org/2000/svg", "path");
    const points = [];
    for (let n = 0; n < 180; n++) {
      const a = (n * Math.PI) / 90;
      const r =
        (72 + i * 3.4) *
        (1 + 0.12 * Math.sin(3 * a + i * 0.06) + 0.065 * Math.sin(5 * a - i * 0.08));
      points.push(
        `${(250 + 1.12 * r * Math.cos(a)).toFixed(1)},${(200 + r * Math.sin(a)).toFixed(1)}`,
      );
    }
    line.setAttribute("d", `M${points.join("L")}Z`);
    lines.append(line);
    if (!motion.matches)
      line.animate(
        [
          { opacity: 0, transform: "translateY(12px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 760, delay: i * 16, fill: "backwards", easing: "ease-out" },
      );
  }
  $("#icon").setAttribute(
    "d",
    complete ? "M6 17l7 7L27 8" : "M8 14V9a8 8 0 0 1 16 0v5M5 14h22v15H5ZM16 20v4",
  );
  $("figcaption").textContent = complete ? "Connection verified" : "On this computer";
}
function page(step, label, title, accent, copy, hint, panel, actions = []) {
  if (ended) return;
  document.querySelectorAll("nav span").forEach((el, i) => {
    el.classList.toggle("done", i < step);
    el.querySelector("b").textContent = i < step ? "✓" : String(i + 1 - (returning ? 3 : 0));
    if (i === step) el.setAttribute("aria-current", "step");
    else el.removeAttribute("aria-current");
  });
  $("#alternatives").hidden = panel !== "figure" || step !== 0 || !actions.length;
  $("#import-range").hidden = true;
  $("#label").textContent = label;
  const em = document.createElement("em");
  em.textContent = accent;
  $("h1").replaceChildren(`${title} `, em);
  $("#copy").textContent = copy;
  $("#hint").textContent = hint;
  $("#alert").textContent = "";
  $("#buttons").replaceChildren();
  for (const [index, [text, action]] of actions.entries()) {
    const button = document.createElement(typeof action === "string" ? "a" : "button");
    button.textContent = text;
    if (typeof action === "string") {
      button.href = action;
      button.target = "_blank";
      button.rel = "noreferrer noopener";
      button.className = "link";
    } else {
      button.type = "button";
      button.onclick = action;
    }
    button.classList.add(index || panel === "#drop" ? "plain" : "primary");
    $("#buttons").append(button);
  }
  for (const item of document.querySelectorAll("aside > *")) item.hidden = item !== $(panel);
  if (panel === "figure") artwork(step >= 3);
  if (!motion.matches) {
    for (const [i, el] of [$("article"), $("aside")].entries()) {
      el.animate(
        [
          { opacity: 0, transform: "translateY(18px)" },
          { opacity: 1, transform: "none" },
        ],
        {
          duration: 520,
          delay: i * 65,
          easing: "cubic-bezier(.16,1,.3,1)",
          fill: "backwards",
        },
      );
    }
  }
  $("h1").focus({ preventScroll: true });
  if (scrollY > 0) window.scrollTo({ top: 0, behavior: motion.matches ? "instant" : "smooth" });
}
function start() {
  $("nav").hidden = false;
  clearPreview();
  page(
    0,
    "First connection",
    "Connect your",
    "Zepp account.",
    "We’ll guide you through saving a HAR file from Zepp in your desktop browser. It’s a recording of the signed-in Zepp page that contains your session token, which lets ZeppLens check your connection.",
    "Keep the file private. ZeppLens reads only the session token and never stores the file. Delete it once connected and sync again with your saved session.",
    "figure",
    [
      ["Show me how →", guide],
      ["I have a HAR file", openPicker],
    ],
  );
}
$("#preview").onclick = preview;
$("#terminal").onclick = provider;
function openPicker() {
  importFile();
  $("#file").click();
}
function clearPreview() {
  selection++;
  $("#sport-file").value = "";
  $("#records").replaceChildren();
}
function preview() {
  clearPreview();
  $("nav").hidden = true;
  page(
    0,
    "Offline preview",
    "Your last",
    "10K?",
    "Choose SPORT.csv from an unzipped Zepp data export to see your workouts and find your latest run of at least 10 km.",
    "This preview stays in this tab. It doesn’t save a connection, change your archive or sync with Zepp.",
    "#history",
    [
      ["Zepp export help ↗", "https://www.zepp.com/privacy-support"],
      ["Back", start],
    ],
  );
  $("#records").textContent = "One SPORT.csv · up to 8 MiB · 50,000 workouts";
}
$("#pick-sport").onclick = () => $("#sport-file").click();
$("#sport-file").onchange = async (event) => {
  const file = event.target.files[0];
  if (!file || ended) return;
  clearPreview();
  const id = selection;
  $("#alert").textContent = "";
  if (!/\.csv$/i.test(file.name) || file.size > 8 * 1024 * 1024)
    return fail("Choose an unzipped SPORT.csv file up to 8 MiB.");
  try {
    const text = await file.text();
    if (selection !== id) return;
    const workouts = readWorkouts(text);
    const last = workouts.find((w) => w.sport === "1" && w.meters >= 10000);
    const records = $("#records");
    const summary = document.createElement("strong");
    summary.textContent = last
      ? `Latest 10K+ run · ${last.date}`
      : "No 10K+ run found in this file";
    const note = document.createElement("p");
    note.className = "hint";
    note.textContent = `${workouts.length} workouts · newest first · sport 1 counts as running`;
    const list = document.createElement("div");
    list.tabIndex = 0;
    list.className = "sessions";
    let offset = 0;
    const more = document.createElement("button");
    more.className = "plain";
    more.textContent = "Show more";
    function showNext() {
      more.remove();
      for (const w of workouts.slice(offset, offset + 30)) {
        const row = document.createElement("div");
        row.className = "row";
        const label = w.sport === "1" ? "Run" : `Sport ${w.sport}`;
        const distance = w.meters === null ? "—" : `${(w.meters / 1000).toFixed(2)} km`;
        for (const value of [w.date, label, distance, `${Math.round(w.seconds / 60)} min`]) {
          const item = document.createElement("span");
          item.textContent = value;
          row.append(item);
        }
        list.append(row);
      }
      offset += 30;
      if (offset < workouts.length) list.append(more);
    }
    more.onclick = showNext;
    showNext();
    records.replaceChildren(summary, note, list);
  } catch {
    if (selection === id)
      fail(
        "Couldn’t read this SPORT.csv. Check the column names, timestamps with time zones and row limit.",
      );
  }
};
function provider() {
  page(
    2,
    "Without a HAR",
    "Sign in by",
    "terminal.",
    "Run this in a second terminal. Come back here once ZeppLens verifies your session.",
    "Never paste a password or credential into this page.",
    "#provider",
    [
      ["Check connection →", () => verify(true)],
      ["Browser guide", guide],
      ["Back", start],
    ],
  );
}
function guide() {
  clearFile();
  page(
    1,
    "Browser guide",
    "Open Zepp",
    "in a new tab.",
    "Keep this tab open. Follow the steps in the Zepp tab, then return here and drop your file anywhere.",
    "Save the HAR somewhere private on this computer. Never share it, even with support.",
    "#guide",
    [
      ["Open Zepp ↗", "https://watchface.zepp.com/"],
      ["Choose HAR file", openPicker],
      ["Back", start],
    ],
  );
}
const browser = $("#guide select");
const agent = navigator.userAgent;
browser.value = navigator.brave
  ? "Brave"
  : agent.includes("Edg/")
    ? "Edge"
    : agent.includes("Firefox/")
      ? "Firefox"
      : agent.includes("Chrome/")
        ? "Chrome"
        : agent.includes("Safari/")
          ? "Safari"
          : "Other";
browser.onchange = () => {
  const mac = agent.includes("Macintosh");
  const tools = mac ? "⌥ Option + ⌘ Command + I" : "Ctrl + Shift + I";
  const instructions = {
    Chrome: [
      `In the Zepp tab, press ${tools}, choose Network, then tick Preserve log.`,
      "Use the Export HAR download button in Network. Return here with the saved .har file.",
    ],
    Firefox: [
      `In the Zepp tab, press ${mac ? "⌥ Option + ⌘ Command + E" : "Ctrl + Shift + E"} to open Network. In its settings menu (gear icon), turn on Persist Logs.`,
      "In Network, use the settings menu and choose Save All As HAR.",
    ],
    Safari: [
      "In the Zepp tab, choose Develop → Show Web Inspector → Network, then turn on Preserve Log. If Develop is hidden, enable developer features in Safari settings under Advanced.",
      "Choose Export in Network and save the .har file.",
    ],
    Other: [
      "In the Zepp tab, open Developer Tools, choose Network and turn on its preserve or persist log option.",
      "Look for Export HAR in Network. If unavailable, try Chrome or Edge on a computer.",
    ],
  };
  const [help, save] =
    instructions[["Brave", "Edge"].includes(browser.value) ? "Chrome" : browser.value];
  $("#help").textContent = help;
  $("#reload-help").textContent =
    `If you’re already signed in, reload the page (${mac ? "⌘ Command + R" : "Ctrl + R"}) with the Network tab open and wait for it to finish loading. ` +
    "If ZeppLens then finds no session in the file, sign out, sign in again with Network open and export. That file contains your password, so delete it right after setup.";
  $("#export-help").textContent = save;
};
browser.onchange();

function importFile() {
  clearFile();
  page(
    2,
    "Local import",
    "Check your",
    "HAR file.",
    "Select the file you saved from Zepp. Look in Downloads if you’re unsure where it went.",
    "The file stays on this computer. Choose Verify connection to check the session with Zepp and save it in your system’s credential store.",
    "#drop",
    [
      ["Show browser guide", guide],
      [
        "Start over",
        () => {
          clearFile();
          start();
        },
      ],
    ],
  );
}
function clearFile() {
  selection++;
  chosen = null;
  $("#file").value = "";
  $("#name").textContent = "Drop your HAR here";
  $("#size").textContent = `One .har or .json file · ${limit / 1048576} MiB maximum`;
  $("#choose").textContent = "Choose file";
  $("#choose").classList.remove("plain");
  $("#verify").hidden = true;
  $("#alert").textContent = "";
}
function ready(file) {
  chosen = file;
  $("#name").textContent = file.name;
  $("#size").textContent = `${Math.max(1, Math.ceil(file.size / 1024))} KiB · Ready to verify`;
  $("#choose").textContent = "Remove file";
  $("#choose").classList.add("plain");
  $("#verify").hidden = false;
  $("#verify").textContent = "Verify connection →";
  $("#verify").focus({ preventScroll: true });
  $("#drop").scrollIntoView({ block: "nearest" });
}
async function choose(files) {
  if (ended || busy) return;
  const [file] = files;
  clearFile();
  const id = selection;
  if (!file || files.length !== 1 || !/\.(har|json)$/i.test(file.name))
    return fail("Choose just one .har or .json file from Zepp.");
  if (!file.size) return fail("This file is empty. Choose another HAR or return to the guide.");
  if (file.size > limit) return fail("This file is too large. Choose a smaller recording.");
  $("#size").textContent = "Checking file format on this device…";
  try {
    const value = JSON.parse(await file.text());
    if (id !== selection) return;
    if (!Array.isArray(value?.log?.entries) || !value.log.entries.length) {
      clearFile();
      return fail("No requests found. Check that you chose the HAR from the Zepp tab.");
    }
  } catch {
    if (id === selection) {
      clearFile();
      fail("This file isn’t a readable HAR. Choose the original export from your browser.");
    }
    return;
  }
  ready(file);
}
const fail = (message) => {
  $("#alert").textContent = message;
  $("#alert").scrollIntoView({ block: "nearest" });
};
$("#choose").onclick = () => (chosen ? clearFile() : $("#file").click());
$("#file").onchange = (e) => choose([...e.target.files]);
$("#verify").onclick = () => verify(false);
function acceptsFile() {
  return (
    !busy && !ended && (!$("#alternatives").hidden || !$("#guide").hidden || !$("#drop").hidden)
  );
}
document.addEventListener("dragover", (event) => {
  event.preventDefault();
  if (acceptsFile() && event.dataTransfer.types.includes("Files"))
    document.body.classList.add("drag");
});
document.addEventListener("dragleave", (event) => {
  if (!event.relatedTarget) document.body.classList.remove("drag");
});
document.addEventListener("drop", (event) => {
  event.preventDefault();
  document.body.classList.remove("drag");
  if (!acceptsFile() || !event.dataTransfer.files.length) return;
  if ($("#drop").hidden) importFile();
  choose([...event.dataTransfer.files]);
});

const errors = {
  missing: "No connection found yet. Complete the terminal step and check again.",
  account: "This archive belongs to another account. Reconnect with the original account.",
  conflicting_credentials:
    "Multiple accounts or sessions were found. Choose a file from one session.",
  credential_not_found:
    "This file has no usable Zepp session. Check you exported it from the Zepp tab while signed in. If you’re already signed in, reload the Zepp page with the Network tab open, then export again. If the problem persists, try a different supported browser.",
  rejected:
    "Zepp rejected this session. It may have expired. Sign in to Zepp again and record a new file.",
  offline: "Zepp is unreachable. Check your connection and try again.",
  unknown:
    "Could not verify or store this connection. Check your system credential store and try again.",
};
async function send(action, body) {
  const response = await fetch(path, {
    method: "POST",
    headers: {
      "x-setup-action": action,
      ...(action === "sync" && historyChoice() ? { "x-zepplens-history": historyChoice() } : {}),
    },
    body,
    redirect: "error",
  });
  // A late cancellation must not overwrite the next attempt’s URL or expiry.
  if (action === "cancel") return response.body?.cancel();
  if (response.headers.has("x-setup-expires"))
    expires = Number(response.headers.get("x-setup-expires"));
  const result = await response.json();
  if (result.path || result.retry) path = result.path || result.retry;
  if (!response.ok && !result.retry) throw new Error();
  return result;
}
function progress(activity, number, detail) {
  $("#activity").textContent = activity;
  $("#count").textContent = number;
  $("#detail").textContent = detail;
}
async function verify(saved) {
  if ((!saved && !chosen) || busy || ended) return;
  busy = true;
  const file = chosen;
  let form;
  if (!saved) {
    form = new FormData();
    form.append("har", file, "connection.har");
    clearFile();
  }
  page(
    3,
    "Secure handoff",
    "Checking your",
    "connection.",
    saved
      ? "Checking this computer’s saved connection with Zepp."
      : "ZeppLens will save the connection only after Zepp confirms it.",
    "Keep this window open.",
    ".progress",
  );
  progress(saved ? "Checking connection" : "File checked", saved ? "…" : "✓", "Contacting Zepp…");
  try {
    const result = await send(saved ? "check" : "verify", form);
    if (ended) return;
    if (result.failure) {
      if (saved) provider();
      else {
        importFile();
        if (result.failure === "offline") {
          ready(file);
          $("#verify").textContent = "Retry verification →";
        }
      }
      fail(
        saved && result.failure === "rejected"
          ? "Zepp rejected this credential. Update it before checking again."
          : errors[result.failure] || errors.unknown,
      );
    } else if (result.phase === "finished") {
      finish(
        saved
          ? "Connection verified. Run zepplens sync when you’re ready."
          : "Connection saved. Delete your original HAR file. Run zepplens sync when you’re ready.",
        4,
      );
    } else {
      connected(saved);
    }
  } catch {
    unavailable();
  } finally {
    busy = false;
  }
}
const range = $("#history-range");
const date = $("#history-date");
date.max = new Date(Date.now() - Math.max(0, new Date().getTimezoneOffset()) * 60_000)
  .toISOString()
  .slice(0, 10);
function historyChoice() {
  return range.value === "custom" ? date.value : range.value;
}
range.onchange = () => {
  date.hidden = range.value !== "custom";
  $("#range-note").textContent = range.value
    ? "A longer import can take a while. It updates recent data first and resumes older history from the last saved batch."
    : "";
  $("#buttons button").textContent = range.value
    ? "Sync and import history →"
    : "Sync recent data →";
};
function connected(saved) {
  page(
    3,
    saved ? "Saved connection verified" : "Connection saved",
    saved ? "Welcome" : "You’re",
    saved ? "back." : "connected.",
    saved
      ? "Zepp confirmed your saved connection. Bring your latest workouts, sleep and heart rate into your local archive."
      : "Delete the original HAR now. It can grant access to your account, even after this window closes.",
    saved
      ? "Your sign-in stays in this computer’s credential store. You can sync now or come back later."
      : "Sync recent activity, workouts and sleep now, or run zepplens sync later. Older history is optional.",
    "figure",
    [
      ["Sync recent data →", () => sync()],
      ["Finish for now", () => closeSetup("finish")],
    ],
  );
  $("#import-range").hidden = false;
  range.onchange();
}
async function sync(resume = false) {
  if (busy || (!resume && range.value === "custom" && !date.reportValidity())) return;
  busy = true;
  page(
    4,
    "Local sync",
    "Updating your",
    "archive.",
    "ZeppLens is saving available records on this computer.",
    "Only completed batches are counted. Keep this window and your terminal open.",
    ".progress",
  );
  progress("Sync in progress", 0, "Batches saved");
  try {
    let result = await send(resume ? "progress" : "sync");
    if (result.phase === "ready") return connected(true);
    if (result.from) {
      range.value = "custom";
      date.value = result.from;
    }
    if (result.phase === "running") {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.textContent = "Stop sync";
      cancel.onclick = async () => {
        cancel.disabled = true;
        cancel.textContent = "Stopping…";
        try {
          await send("cancel");
        } catch {
          /* A concurrent final batch can win. The progress poll is authoritative. */
        }
      };
      $("#buttons").append(cancel);
    }
    while (result.phase === "running" && !ended) {
      progress(
        result.from ? `History from ${result.from}` : "Sync in progress",
        result.batches,
        "Batches saved",
      );
      await new Promise((resolve) => setTimeout(resolve, 450));
      if (ended) return;
      result = await send("progress");
    }
    if (result.phase === "synced") {
      page(
        5,
        "Sync complete",
        "Your archive is",
        "ready.",
        result.batches +
          " batches saved on this computer. Open the dashboard to explore your data.",
        "You can import more history anytime from the Sync menu on your local dashboard.",
        "figure",
        [
          ["Open dashboard ↗", () => closeSetup("dashboard")],
          ["Finish", () => closeSetup("finish")],
        ],
      );
    } else {
      page(
        4,
        result.phase === "cancelled" ? "Sync stopped" : "Sync interrupted",
        "Let’s try",
        "again.",
        `${result.batches} batches saved during this attempt. Your completed batches are safe.`,
        result.phase === "cancelled"
          ? "Resume this import now or come back later."
          : "Check your connection. Zepp sessions eventually expire. If Zepp rejected the session, run zepplens setup --open again with a fresh HAR.",
        "figure",
        [
          ["Retry sync", () => sync()],
          ["Finish for now", () => closeSetup("finish")],
        ],
      );
    }
  } catch {
    unavailable();
  } finally {
    busy = false;
  }
}
async function closeSetup(action) {
  if (busy) return;
  busy = true;
  try {
    await send(action);
    finish(
      action === "dashboard"
        ? "Opening your dashboard in a new tab. Keep the terminal running. If it doesn’t open, check the terminal."
        : "You can close this tab. Run zepplens sync to update your archive and zepplens serve --open to view it.",
    );
  } catch {
    unavailable();
  }
}
function finish(message, step = 5) {
  page(step, "Setup complete", "All", "set.", message, "", "figure");
  ended = true;
  $("#clock").textContent = "Finished";
}
function unavailable() {
  if (ended) return;
  clearPreview();
  chosen = null;
  $("#file").value = "";
  selection++;
  document.body.classList.remove("drag");
  page(
    0,
    "Local session closed",
    "Setup",
    "ended.",
    "Run zepplens setup --open in your terminal to resume. You can reuse your file if you haven’t connected yet.",
    "Delete any sensitive HAR files you no longer need.",
    "figure",
  );
  ended = true;
  $("#clock").textContent = "Closed";
}
function tick() {
  if (ended) return;
  if (!expires) {
    $("#clock").textContent = "Syncing";
    return;
  }
  const left = Math.ceil((expires - Date.now()) / 1000);
  if (left <= 0) return unavailable();
  $("#clock").textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")} left`;
}
if (returning) {
  $("nav").classList.add("returning");
  sync(true);
} else start();
tick();
setInterval(tick, 1000);
