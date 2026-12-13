"use strict";

const get = (id) => document.getElementById(id);
const frame = get("course");
const previous = get("prev-page");
const next = get("next-page");
const pageNumber = get("page-number");
const jump = get("jump-page");
const pageNote = get("page-note");
const overallNote = get("overall-note");
const standaloneLink = get("standalone");
const standaloneCourse = new URL(standaloneLink.href);
let total = Number(pageNumber.max);
const notesURL = "./api/notes";
const versionURL = "./api/version";
const statusMessage = get("connection-message");
const retry = get("retry-save");

function readPage() {
  const number = Number(new URLSearchParams(location.hash.slice(1)).get("page"));
  return number >= 1 && number <= total && Number.isInteger(number) ? number : 1;
}

let page = readPage();
let activeVersion = "";
let observer;
let notes = { slides: {}, overall: "" };
let notesReady = false;
let saving = false;
let editCount = 0;
let saveTimer;
const drafts = new Map();
const newlySaved = new Set();

function slideKey(number) {
  return "s" + String(number).padStart(2, "0");
}

function showPage(number, playerDocument) {
  page = number;
  history.replaceState(null, "", "#page=" + page);
  pageNumber.value = String(page);
  previous.disabled = !playerDocument || page === 1;
  next.disabled = !playerDocument || page === total;
  pageNumber.disabled = jump.disabled = !playerDocument;
  standaloneCourse.hash = "page=" + page;
  standaloneLink.href = standaloneCourse.href;
  get("page-meta").textContent = "第 " + String(page).padStart(2, "0") + " 页 / " + total;
  const slide = playerDocument?.querySelectorAll("#deck > .slide")[page - 1];
  get("slide-title").textContent = slide?.dataset.title || "AI 从 0 学会互动编程";
  renderNotes();
}

function renderNote(input, status, key) {
  const savedText = key === "overall" ? notes.overall : notes.slides[key] || "";
  const text = drafts.get(key) ?? savedText;
  if (input.value !== text) input.value = text;
  input.disabled = !notesReady;
  if (drafts.has(key)) {
    status.dataset.status = "saving";
    status.textContent = statusMessage.textContent ? "尚未保存" : "正在保存…";
  } else {
    const saved = savedText !== "" || newlySaved.has(key);
    status.dataset.status = saved ? "saved" : "";
    status.textContent = saved ? "已保存" : "";
  }
}

function renderNotes() {
  renderNote(pageNote, get("page-status"), slideKey(page));
  renderNote(overallNote, get("overall-status"), "overall");
  const keys = new Set(Object.keys(notes.slides));
  for (const [key, text] of drafts) {
    if (key === "overall") continue;
    if (text.trim()) keys.add(key);
    else keys.delete(key);
  }
  get("annotated-count").textContent = keys.size + " 页有批注";
}

function showError(text) {
  statusMessage.textContent = text;
  retry.hidden = !text;
  renderNotes();
}

async function requestJSON(url, options = {}) {
  const response = await fetch(url, { cache: "no-store", ...options });
  if (!response.ok) throw new Error("HTTP " + response.status);
  return response.json();
}

async function syncNotes() {
  if (saving || drafts.size) return;
  const readAtEdit = editCount;
  try {
    const current = await requestJSON(notesURL);
    if (readAtEdit !== editCount || saving || drafts.size) return;
    for (const key of newlySaved) {
      const previousText = key === "overall" ? notes.overall : notes.slides[key];
      const remoteText = key === "overall" ? current.overall : current.slides[key];
      if (previousText !== remoteText) newlySaved.delete(key);
    }
    notes = current;
    notesReady = true;
    showError("");
  } catch {
    if (!notesReady) showError("暂时无法读取批注，请重试。");
  }
}

function queueSave(key, text) {
  editCount++;
  drafts.set(key, text);
  renderNotes();
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveNotes, 300);
}

async function saveNotes() {
  if (saving || !drafts.size) return;
  saving = true;
  showError("");
  try {
    while (drafts.size) {
      const [key, text] = drafts.entries().next().value;
      await requestJSON(notesURL, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key, text }),
      });
      if (key === "overall") notes.overall = text;
      else if (text.trim()) notes.slides[key] = text;
      else delete notes.slides[key];
      newlySaved.add(key);
      if (drafts.get(key) === text) drafts.delete(key);
      renderNotes();
    }
  } catch {
    showError("批注暂未写入。请保留页面并重试。");
  } finally {
    saving = false;
  }
}

function showEditor(buttonId, panelId, input) {
  const button = get(buttonId);
  const panel = get(panelId);
  const preference = "fourth-review-13-" + buttonId;
  try {
    panel.hidden = sessionStorage.getItem(preference) !== "open";
  } catch {
    panel.hidden = true;
  }
  button.setAttribute("aria-expanded", String(!panel.hidden));
  button.addEventListener("click", () => {
    panel.hidden = !panel.hidden;
    button.setAttribute("aria-expanded", String(!panel.hidden));
    try {
      sessionStorage.setItem(preference, panel.hidden ? "closed" : "open");
    } catch {
      // The editor still works when session storage is unavailable.
    }
    if (!panel.hidden) input.focus();
  });
}

function loadCourse(version) {
  observer?.disconnect();
  const url = new URL("./course.html", location.href);
  url.searchParams.set("embedded", "1");
  if (version) url.searchParams.set("v", version);
  url.hash = "page=" + page;
  frame.src = url.href;
}

frame.addEventListener("load", () => {
  if (!frame.hasAttribute("src")) return;
  const document = frame.contentDocument;
  const playerPage = () => Number(document?.body?.dataset.coursePage);
  if (!playerPage()) {
    const message = get("course-message");
    message.textContent = "课件暂时无法载入，请刷新审阅页。";
    message.hidden = false;
    return;
  }
  const loadedTotal = frame.contentWindow.CoursePlayer?.totalPages;
  if (Number.isInteger(loadedTotal) && loadedTotal > 0) {
    total = loadedTotal;
    pageNumber.max = String(total);
    get("page-total").textContent = "/ " + total;
  }
  observer = new MutationObserver(() => showPage(playerPage(), document));
  observer.observe(document.body, { attributes: true, attributeFilter: ["data-course-page"] });
  showPage(playerPage(), document);
  get("course-message").hidden = true;
});

function goToPage(number) {
  if (!Number.isInteger(number) || number < 1 || number > total) return;
  const player = frame.contentWindow?.CoursePlayer;
  if (player) player.goToPage(number);
}

async function checkCourseVersion() {
  try {
    const { version } = await requestJSON(versionURL);
    if (!version || version === activeVersion) return;
    if (frame.contentDocument?.querySelector("dialog[open]")) return;
    activeVersion = version;
    loadCourse(version);
  } catch {
    // The already open copy remains usable while the local service restarts.
  }
}

previous.addEventListener("click", () => goToPage(page - 1));
next.addEventListener("click", () => goToPage(page + 1));
get("page-form").addEventListener("submit", (event) => {
  event.preventDefault();
  goToPage(Number(pageNumber.value));
});
pageNote.addEventListener("input", () => queueSave(slideKey(page), pageNote.value));
overallNote.addEventListener("input", () => queueSave("overall", overallNote.value));
pageNote.addEventListener("blur", saveNotes);
overallNote.addEventListener("blur", saveNotes);
retry.addEventListener("click", () => drafts.size ? saveNotes() : syncNotes());
window.addEventListener("hashchange", () => goToPage(readPage()));
window.addEventListener("keydown", (event) => {
  if (event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented) return;
  if (event.target instanceof Element && event.target.closest("input, textarea, select, [contenteditable]")) return;
  if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    event.preventDefault();
    goToPage(page + (event.key === "ArrowRight" ? 1 : -1));
  }
});
window.addEventListener("beforeunload", (event) => {
  if (!drafts.size) return;
  event.preventDefault();
  event.returnValue = true;
});

showEditor("toggle-page", "page-editor", pageNote);
showEditor("toggle-overall", "overall-editor", overallNote);
showPage(page);

if (location.protocol === "file:") {
  get("course-message").textContent = "请双击同一文件夹中的「打开本机审阅.command」，启动可保存批注的审阅页。";
} else {
  syncNotes();
  requestJSON(versionURL)
    .then(({ version }) => { activeVersion = version || ""; })
    .catch(() => {})
    .finally(() => loadCourse(activeVersion));
  setInterval(() => {
    syncNotes();
    checkCourseVersion();
  }, 2500);
}
