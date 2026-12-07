const { Plugin, ItemView, Notice, PluginSettingTab, Setting, TFile, requestUrl } = require("obsidian");

const VIEW_TYPE_RECIPEDECK = "recipedeck-view";

const WEEK_DAYS = [
  ["Mon", "Monday"],
  ["Tue", "Tuesday"],
  ["Wed", "Wednesday"],
  ["Thu", "Thursday"],
  ["Fri", "Friday"],
  ["Sat", "Saturday"],
  ["Sun", "Sunday"]
];

const DEFAULT_SETTINGS = {
  recipesFolder: "Recipes",
  imagesFolder: "Attachments/Recipes",
  shoppingListPath: "Shopping List.md",
  downloadImages: true,
  offlineMode: false,
  mirrorToDailyNote: true,
  dailyNotesFolder: "",
  dailyNoteFormat: "YYYY-MM-DD",
  dailyNoteHeading: "",
  customCategories: [],
  mealPlan: { Mon: [], Tue: [], Wed: [], Thu: [], Fri: [], Sat: [], Sun: [] }
};

function collectMarkdownFilesIn(node, out = []) {
  if (!node) return out;
  if (Array.isArray(node.children)) {
    for (const child of node.children) collectMarkdownFilesIn(child, out);
  } else if (node instanceof TFile && node.extension === "md") {
    out.push(node);
  }
  return out;
}

function sanitizeFileName(name) {
  return String(name || "Untitled Recipe")
    .replace(/[\\/:*?"<>|]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 90) || "Untitled Recipe";
}

function todayStr() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function formatTimerClock(ms) {
  const totalSec = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function parseIsoDuration(iso) {
  if (!iso || typeof iso !== "string") return "";
  const m = iso.match(/PT(?:(\d+)H)?(?:(\d+)M)?/i);
  if (!m) return iso;
  const h = parseInt(m[1] || "0", 10);
  const mins = parseInt(m[2] || "0", 10);
  const total = h * 60 + mins;
  return total > 0 ? total : "";
}

function parseNumToken(tok) {
  const clean = String(tok || "").trim();
  if (!clean) return NaN;
  if (clean.includes("/")) {
    const parts = clean.split("/");
    if (parts.length === 2) {
      const a = parseFloat(parts[0].replace(",", "."));
      const b = parseFloat(parts[1].replace(",", "."));
      if (b) return a / b;
    }
  }
  return parseFloat(clean.replace(",", "."));
}

function scaleIngredientLine(line, factor) {
  if (!factor || factor === 1) return line;
  return line.replace(/^(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)/, (match) => {
    const val = parseNumToken(match);
    if (!val || isNaN(val)) return match;
    const scaled = Math.round(val * factor * 100) / 100;
    return String(scaled);
  });
}

function convertUnitsToMetric(text) {
  if (!text) return text;
  let out = String(text);

  // Temperature: °F or degrees F -> °C
  out = out.replace(/(\d{2,3})\s*(?:°\s*F\b|degrees?\s*F\b|fahrenheit\b)/gi, (_, fStr) => {
    const f = parseFloat(fStr);
    if (isNaN(f)) return _;
    const c = Math.round(((f - 32) * 5) / 9 / 5) * 5;
    return `${c} °C`;
  });

  // Volume & Weight: cups, tbsp, tsp, oz, lb
  out = out.replace(
    /(\d+(?:[.,]\d+)?(?:\s*\/\s*\d+)?)\s*(cups?|tablespoons?|tbsp|teaspoons?|tsp|ounces?|oz|pounds?|lbs?)\b/gi,
    (full, numStr, unitRaw) => {
      const val = parseNumToken(numStr);
      if (!val || isNaN(val)) return full;
      const u = unitRaw.toLowerCase();
      if (u.startsWith("cup")) {
        const dl = Math.round(val * 2.366 * 10) / 10;
        return `${dl} dl`;
      }
      if (u === "tbsp" || u.startsWith("tablespoon")) {
        const msk = Math.round(val * 10) / 10;
        return `${msk} msk`;
      }
      if (u === "tsp" || u.startsWith("teaspoon")) {
        const tsk = Math.round(val * 10) / 10;
        return `${tsk} tsk`;
      }
      if (u === "oz" || u.startsWith("ounce")) {
        const g = Math.round(val * 28.35);
        return `${g} g`;
      }
      if (u === "lb" || u === "lbs" || u.startsWith("pound")) {
        const g = Math.round(val * 453.6);
        return g >= 1000 ? `${Math.round((g / 1000) * 100) / 100} kg` : `${g} g`;
      }
      return full;
    }
  );

  return out;
}

function extractStepTimers(steps) {
  const found = [];
  const regex = /(\d+(?:[.,]\d+)?)\s*(timmar|timme|tim|hours|hour|hrs|hr|minuter|minuten|mins|min|minutes|minute)\b/gi;
  (steps || []).forEach((s) => {
    let m;
    while ((m = regex.exec(s)) !== null) {
      const num = parseFloat(m[1].replace(",", "."));
      const unit = m[2].toLowerCase();
      if (!num || isNaN(num)) continue;
      const mins = (unit.startsWith("tim") || unit.startsWith("h")) ? Math.round(num * 60) : Math.round(num);
      if (mins >= 1 && mins <= 720 && !found.includes(mins)) {
        found.push(mins);
      }
    }
  });
  return found.slice(0, 6);
}

function decodeHtmlEntities(str) {
  if (!str) return "";
  const txt = document.createElement("textarea");
  txt.innerHTML = String(str);
  return txt.value.replace(/\s+/g, " ").trim();
}

function recipeMatchesCategory(recipe, catName) {
  const target = String(catName || "").trim().toLowerCase();
  if (!target) return false;
  if (Array.isArray(recipe.categories) && recipe.categories.some(c => c.toLowerCase() === target)) return true;
  if (Array.isArray(recipe.tags) && recipe.tags.some(t => t.toLowerCase() === target)) return true;
  return false;
}

function parseRawRecipeText(rawText, fallbackTitle = "") {
  const lines = String(rawText || "")
    .split(/\r?\n/)
    .map(l => l.trim())
    .filter(Boolean);

  if (lines.length === 0) return null;

  let title = fallbackTitle.trim();
  let startIdx = 0;

  if (!title && lines[0].length < 85 && !/^[-*\d•]/.test(lines[0])) {
    title = lines[0].replace(/^#+\s*/, "").trim();
    startIdx = 1;
  }
  if (!title) title = "Pasted Recipe";

  const bodyLines = lines.slice(startIdx);
  const ingHeaderRe = /^(?:#+\s*)?(?:ingredients|ingredienser|du behöver|till degen|fyllning)\s*:?$/i;
  const stepHeaderRe = /^(?:#+\s*)?(?:instructions|steps|directions|method|gör så här|instruktioner|tillagning|så gör du)\s*:?$/i;

  const hasExplicitHeaders = bodyLines.some(l => ingHeaderRe.test(l) || stepHeaderRe.test(l));
  const ingredients = [];
  const steps = [];

  if (hasExplicitHeaders) {
    let mode = "ing";
    for (const line of bodyLines) {
      if (ingHeaderRe.test(line)) { mode = "ing"; continue; }
      if (stepHeaderRe.test(line)) { mode = "step"; continue; }
      const cleaned = line.replace(/^(?:[-*•]\s*(?:\[[ xX]\]\s*)?|\d+[.)]\s*)/, "").trim();
      if (!cleaned) continue;
      if (mode === "step") steps.push(cleaned);
      else ingredients.push(cleaned);
    }
  } else {
    const unitHint = /^(?:[-*•]\s*)?(?:\d+(?:[.,/]\d+)?\s*(?:dl|cl|ml|l|g|kg|hg|msk|tsk|krm|st|förp|pkt|burk|cups?|tbsp|tsp|oz|lbs?)\b|ca\s+\d)/i;
    for (const line of bodyLines) {
      const cleaned = line.replace(/^(?:[-*•]\s*(?:\[[ xX]\]\s*)?|\d+[.)]\s*)/, "").trim();
      if (!cleaned) continue;
      if (/^\d+[.)]\s+/.test(line) || (cleaned.length > 48 && !unitHint.test(line))) {
        steps.push(cleaned);
      } else {
        ingredients.push(cleaned);
      }
    }
  }

  return {
    title,
    time: "",
    servings: "",
    category: "",
    cuisine: "",
    source: "",
    image: "",
    tags: [],
    ingredients,
    steps
  };
}

async function compressImageBuffer(arrayBuffer, maxBytes = 51200, maxDim = 600) {
  try {
    const blob = new Blob([arrayBuffer]);
    const url = URL.createObjectURL(blob);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = reject;
      el.src = url;
    });
    URL.revokeObjectURL(url);

    let w = img.naturalWidth || img.width;
    let h = img.naturalHeight || img.height;
    if (!w || !h) return { buffer: arrayBuffer, ext: "jpg" };

    if (w > maxDim || h > maxDim) {
      if (w >= h) {
        h = Math.round((h * maxDim) / w);
        w = maxDim;
      } else {
        w = Math.round((w * maxDim) / h);
        h = maxDim;
      }
    }

    const canvas = document.createElement("canvas");
    const ctx = canvas.getContext("2d");
    if (!ctx) return { buffer: arrayBuffer, ext: "jpg" };

    let quality = 0.82;
    let outBuf = null;
    for (let attempt = 0; attempt < 6; attempt++) {
      canvas.width = w;
      canvas.height = h;
      ctx.clearRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      const outBlob = await new Promise((res) => canvas.toBlob(res, "image/jpeg", quality));
      if (!outBlob) break;
      outBuf = await outBlob.arrayBuffer();
      if (outBuf.byteLength <= maxBytes) break;
      if (quality > 0.45) {
        quality = Math.max(0.4, quality - 0.14);
      } else {
        w = Math.max(240, Math.round(w * 0.8));
        h = Math.max(240, Math.round(h * 0.8));
      }
    }
    if (outBuf && outBuf.byteLength > 0) {
      return { buffer: outBuf, ext: "jpg" };
    }
  } catch (_) {}
  return { buffer: arrayBuffer, ext: "jpg" };
}

function insertUnderHeading(content, heading, entry) {
  const cleanHeading = heading.trim();
  if (!cleanHeading) {
    return content.trimEnd() + `\n${entry}\n`;
  }
  const targetNorm = cleanHeading.replace(/^#+\s*/, "").toLowerCase();
  const lines = content.split("\n");
  let foundIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^#+\s+(.*)$/);
    if (m && m[1].trim().toLowerCase() === targetNorm) {
      foundIdx = i;
      break;
    }
  }
  if (foundIdx === -1) {
    return content.trimEnd() + `\n\n${cleanHeading}\n${entry}\n`;
  }
  let insertIdx = foundIdx + 1;
  while (insertIdx < lines.length && !/^#+\s+/.test(lines[insertIdx])) {
    if (lines[insertIdx].trim() === "") break;
    insertIdx++;
  }
  lines.splice(insertIdx, 0, entry);
  return lines.join("\n");
}

function extractRecipeFromHtml(html, sourceUrl) {
  const regex = /<script[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let match;
  const candidates = [];

  while ((match = regex.exec(html)) !== null) {
    try {
      const raw = match[1].trim();
      const parsed = JSON.parse(raw);
      const pushNodes = (obj) => {
        if (!obj) return;
        if (Array.isArray(obj)) {
          obj.forEach(pushNodes);
        } else if (typeof obj === "object") {
          candidates.push(obj);
          if (Array.isArray(obj["@graph"])) obj["@graph"].forEach(pushNodes);
        }
      };
      pushNodes(parsed);
    } catch (_) {}
  }

  const recipe = candidates.find((c) => {
    const t = c["@type"];
    if (Array.isArray(t)) return t.some(x => String(x).toLowerCase() === "recipe");
    return String(t || "").toLowerCase() === "recipe";
  }) || {};

  let image = "";
  if (typeof recipe.image === "string") image = recipe.image;
  else if (Array.isArray(recipe.image)) {
    const first = recipe.image[0];
    image = typeof first === "string" ? first : (first && first.url) || "";
  } else if (recipe.image && recipe.image.url) {
    image = recipe.image.url;
  }

  const rawIngs = recipe.recipeIngredient || recipe.ingredients;
  let ingredients = Array.isArray(rawIngs)
    ? rawIngs.map(s => decodeHtmlEntities(typeof s === "string" ? s : (s && s.text) || "")).filter(Boolean)
    : (typeof rawIngs === "string" ? rawIngs.split(/\r?\n/).map(decodeHtmlEntities).filter(Boolean) : []);

  let steps = [];
  const parseSteps = (inst) => {
    if (!inst) return;
    if (typeof inst === "string") {
      inst.split(/\r?\n/).map(decodeHtmlEntities).filter(Boolean).forEach(s => steps.push(s));
    } else if (Array.isArray(inst)) {
      inst.forEach(parseSteps);
    } else if (typeof inst === "object") {
      if (inst.text) steps.push(decodeHtmlEntities(inst.text));
      else if (Array.isArray(inst.itemListElement)) parseSteps(inst.itemListElement);
      else if (inst.name && !inst.itemListElement) steps.push(decodeHtmlEntities(inst.name));
    }
  };
  parseSteps(recipe.recipeInstructions);

  if (ingredients.length === 0 || steps.length === 0) {
    try {
      const doc = new DOMParser().parseFromString(html, "text/html");
      if (ingredients.length === 0) {
        for (const sel of [".ingredients-list-group__card", "[class*='ingredients-list'] li", "[class*='ingredient-item']", "[itemprop='recipeIngredient']"]) {
          const els = Array.from(doc.querySelectorAll(sel));
          if (els.length > 0) {
            ingredients = els.map(el => el.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
            break;
          }
        }
      }
      if (steps.length === 0) {
        for (const sel of [".cooking-steps-main__text", "[class*='cooking-step'] [class*='text']", "[class*='cooking-step']", "[itemprop='recipeInstructions'] li", "[class*='instruction'] li"]) {
          const els = Array.from(doc.querySelectorAll(sel));
          if (els.length > 0) {
            steps = els.map(el => el.textContent.replace(/\s+/g, " ").trim()).filter(Boolean);
            break;
          }
        }
      }
    } catch (_) {}
  }

  if (!recipe.name && ingredients.length === 0 && steps.length === 0) return null;

  const timeMins = parseIsoDuration(recipe.totalTime) || parseIsoDuration(recipe.cookTime) || parseIsoDuration(recipe.prepTime) || "";
  const category = Array.isArray(recipe.recipeCategory) ? recipe.recipeCategory[0] : (recipe.recipeCategory || "");
  const cuisine = Array.isArray(recipe.recipeCuisine) ? recipe.recipeCuisine[0] : (recipe.recipeCuisine || "");
  const servings = Array.isArray(recipe.recipeYield) ? String(recipe.recipeYield[0]) : String(recipe.recipeYield || "");

  const tags = [];
  if (category) String(category).split(",").forEach(t => tags.push(t.toLowerCase().trim()));
  if (cuisine) String(cuisine).split(",").forEach(t => tags.push(t.toLowerCase().trim()));

  return {
    title: decodeHtmlEntities(recipe.name || "Imported Recipe"),
    description: decodeHtmlEntities(recipe.description || ""),
    image,
    time: timeMins,
    servings,
    category: String(category || "").trim(),
    cuisine: String(cuisine || "").trim(),
    source: sourceUrl,
    tags: [...new Set(tags.filter(Boolean))],
    ingredients,
    steps
  };
}

function parseRecipeSections(content) {
  const clean = content.replace(/^---[\s\S]*?---\s*/, "");
  const ingMatch = clean.match(/##\s*Ingredients\s*\n([\s\S]*?)(?=\n##\s|$)/i);
  const stepMatch = clean.match(/##\s*(?:Instructions|Steps|Directions)\s*\n([\s\S]*?)(?=\n##\s|$)/i);

  const ingredients = ingMatch
    ? ingMatch[1].split("\n").map(l => l.replace(/^[-*]\s*(?:\[[ xX]\]\s*)?/, "").trim()).filter(Boolean)
    : [];

  const steps = stepMatch
    ? stepMatch[1].split("\n").map(l => l.replace(/^(?:\d+[.)]\s*|[-*]\s*)/, "").trim()).filter(Boolean)
    : [];

  return { ingredients, steps };
}

class RecipeDeckView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.activeTab = "library";
    this.addMode = "url";
    this.searchQuery = "";
    this.sortBy = "title";
    this.filterPill = "all";
    this.selectedTag = "";
    this.isAddingCategory = false;
    this.viewMode = "grid";
    this.selectedPath = null;
    this.isEditingDetail = false;
    this.cookMode = false;
    this.controlsCollapsed = false;
    this.isPickingShopping = false;
    this.shoppingPicked = new Set();
    this.scaleFactor = 1;
    this.convertMetric = false;
    this.checkedIngs = new Set();
    this.checkedSteps = new Set();
    this.draft = null;
    this.mealResults = [];
    this.mealQuery = "";
    this.urlInput = "";
    this.rawPasteText = "";
    this.rawPasteTitle = "";

    // Kitchen Timer & Wake Lock state
    this.timerEndTs = 0;
    this.timerRemainingMs = 0;
    this.timerInterval = null;
    this.timerClockEl = null;
    this.miniTimerClockEl = null;
    this.wakeLock = null;
    this.keepAwakeManual = false;
    this.audioCtx = null;
  }

  getViewType() {
    return VIEW_TYPE_RECIPEDECK;
  }

  getDisplayText() {
    return "RecipeDeck";
  }

  getIcon() {
    return "utensils";
  }


  _initRecipeMobileFix() {
    if (this._rdMobileInit || !this.contentEl) return;
    this._rdMobileInit = true;
    this.contentEl.addClass("rd-mobile-content");
    if (!document.body.classList.contains("is-mobile")) return;

    const applyBox = () => {
      const root = this.contentEl?.querySelector(".rd-wrap");
      if (!root) return;
      const ae = document.activeElement;
      const editing = ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA" || ae.tagName === "SELECT") && this.contentEl.contains(ae);
      if (editing) {
        const rect = this.contentEl.getBoundingClientRect();
        const padTop = parseFloat(window.getComputedStyle(this.contentEl).paddingTop) || 0;
        const top = Math.max(0, Math.floor(rect.top + padTop));
        const vv = window.visualViewport;
        const vh = vv ? (vv.height + vv.offsetTop) : window.innerHeight;
        const avail = Math.max(220, Math.floor(vh - top));
        root.addClass("rd-kb-open");
        root.style.top = top + "px";
        root.style.height = avail + "px";
      } else {
        root.removeClass("rd-kb-open");
        root.style.top = "";
        root.style.height = "";
      }
    };

    this.contentEl.addEventListener("focusin", (ev) => {
      const el = ev.target;
      if (!el || (el.tagName !== "INPUT" && el.tagName !== "TEXTAREA")) return;
      applyBox();
      setTimeout(() => {
        applyBox();
        try { el.scrollIntoView({ block: "center", behavior: "smooth" }); } catch (e) {}
      }, 260);
    });

    this.contentEl.addEventListener("focusout", () => {
      setTimeout(applyBox, 180);
    });

    if (window.visualViewport) {
      window.visualViewport.addEventListener("resize", applyBox);
      this.register(() => window.visualViewport?.removeEventListener("resize", applyBox));
    }
  }

  async onOpen() {
    this._initRecipeMobileFix();
    this.registerEvent(
      this.app.metadataCache.on("changed", (file) => {
        const folder = (this.plugin.settings.recipesFolder || "Recipes").replace(/^\/+|\/+$/g, "");
        const ae = document.activeElement;
        const isTyping = ae && (ae.tagName === "INPUT" || ae.tagName === "TEXTAREA") && this.contentEl?.contains(ae);
        if (!isTyping && this.activeTab === "library" && (!folder || file.path.startsWith(folder + "/"))) {
          this.render();
        }
      })
    );
    this.registerDomEvent(document, "visibilitychange", () => {
      if (document.visibilityState === "visible" && (this.timerEndTs > 0 || this.keepAwakeManual)) {
        this.syncWakeLock();
      }
    });
    await this.render();
  }

  async onClose() {
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    this.timerEndTs = 0;
    this.keepAwakeManual = false;
    await this.releaseWakeLock();
  }

  async syncWakeLock() {
    const shouldLock = this.timerEndTs > 0 || this.keepAwakeManual;
    if (shouldLock) {
      if (!this.wakeLock && navigator.wakeLock && typeof navigator.wakeLock.request === "function") {
        try {
          this.wakeLock = await navigator.wakeLock.request("screen");
          this.wakeLock.addEventListener("release", () => {
            this.wakeLock = null;
          });
        } catch (_) {}
      }
    } else {
      await this.releaseWakeLock();
    }
  }

  async releaseWakeLock() {
    if (this.wakeLock) {
      try {
        await this.wakeLock.release();
      } catch (_) {}
      this.wakeLock = null;
    }
  }

  unlockAudio() {
    try {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return;
      if (!this.audioCtx) this.audioCtx = new Ctx();
      if (this.audioCtx.state === "suspended") this.audioCtx.resume();
      const buf = this.audioCtx.createBuffer(1, 1, 22050);
      const src = this.audioCtx.createBufferSource();
      src.buffer = buf;
      src.connect(this.audioCtx.destination);
      src.start(0);
    } catch (_) {}
  }

  playKitchenChime() {
    try {
      if (navigator.vibrate) {
        navigator.vibrate([300, 150, 300, 150, 450]);
      }
      this.unlockAudio();
      if (!this.audioCtx) return;
      const ctx = this.audioCtx;
      const now = ctx.currentTime;
      const notes = [880, 1174.66, 1318.51, 880, 1174.66, 1318.51];
      notes.forEach((freq, i) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(freq, now + i * 0.22);
        gain.gain.setValueAtTime(0.001, now + i * 0.22);
        gain.gain.exponentialRampToValueAtTime(0.32, now + i * 0.22 + 0.03);
        gain.gain.exponentialRampToValueAtTime(0.001, now + i * 0.22 + 0.2);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now + i * 0.22);
        osc.stop(now + i * 0.22 + 0.21);
      });
    } catch (_) {}
  }

  startKitchenTimer(minutes) {
    const mins = Number(minutes);
    if (!mins || mins <= 0) return;
    this.unlockAudio();
    this.timerRemainingMs = Math.round(mins * 60 * 1000);
    this.timerEndTs = Date.now() + this.timerRemainingMs;
    this.syncWakeLock();

    if (this.timerInterval) clearInterval(this.timerInterval);
    this.timerInterval = setInterval(() => {
      if (!this.timerEndTs) return;
      const rem = this.timerEndTs - Date.now();
      if (rem <= 0) {
        this.timerEndTs = 0;
        this.timerRemainingMs = 0;
        clearInterval(this.timerInterval);
        this.timerInterval = null;
        this.syncWakeLock();
        this.playKitchenChime();
        new Notice("⏰ Kitchen timer finished!", 8000);
        if (this.timerClockEl) {
          this.timerClockEl.textContent = "00:00";
          this.timerClockEl.removeClass("is-running");
        }
        if (this.miniTimerClockEl) {
          this.miniTimerClockEl.textContent = "00:00";
        }
      } else {
        this.timerRemainingMs = rem;
        if (this.timerClockEl) {
          this.timerClockEl.textContent = formatTimerClock(rem);
          this.timerClockEl.addClass("is-running");
        }
        if (this.miniTimerClockEl) {
          this.miniTimerClockEl.textContent = formatTimerClock(rem);
        }
      }
    }, 250);
  }

  stopKitchenTimer() {
    this.timerEndTs = 0;
    this.timerRemainingMs = 0;
    if (this.timerInterval) {
      clearInterval(this.timerInterval);
      this.timerInterval = null;
    }
    this.syncWakeLock();
  }

  formatDisplayIngredient(line) {
    let out = scaleIngredientLine(line, this.scaleFactor);
    if (this.convertMetric) out = convertUnitsToMetric(out);
    return out;
  }

  formatDisplayStep(line) {
    return this.convertMetric ? convertUnitsToMetric(line) : line;
  }

  async loadRecipes() {
    const folder = (this.plugin.settings.recipesFolder || "Recipes").replace(/^\/+|\/+$/g, "");
    const rootNode = folder ? this.app.vault.getAbstractFileByPath(folder) : this.app.vault.getRoot();
    const files = rootNode ? collectMarkdownFilesIn(rootNode) : [];

    const recipes = [];
    for (const file of files) {
      const cache = this.app.metadataCache.getFileCache(file);
      const fm = (cache && cache.frontmatter) || {};
      const tags = Array.isArray(fm.tags) ? fm.tags.map(String) : (fm.tags ? [String(fm.tags)] : []);
      const categories = Array.isArray(fm.category)
        ? fm.category.map(s => String(s).trim()).filter(Boolean)
        : (fm.category ? String(fm.category).split(",").map(s => s.trim()).filter(Boolean) : []);
      recipes.push({
        file,
        path: file.path,
        title: fm.title || file.basename,
        image: fm.image || fm.cover || "",
        time: Number(fm.time) || 0,
        servings: fm.servings ? String(fm.servings) : "",
        category: categories.join(", "),
        categories,
        cuisine: fm.cuisine || "",
        source: fm.source || "",
        favorite: Boolean(fm.favorite),
        madeCount: Number(fm.made_count) || 0,
        lastMade: fm.last_made ? String(fm.last_made) : "",
        tags
      });
    }
    return recipes;
  }

  resolveImageSrc(imgVal, sourcePath) {
    if (!imgVal) return "";
    if (/^https?:\/\//i.test(imgVal)) return imgVal;
    const cleaned = String(imgVal).replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
    const target = this.app.metadataCache.getFirstLinkpathDest(cleaned, sourcePath || "");
    if (target) return this.app.vault.getResourcePath(target);
    const direct = this.app.vault.getAbstractFileByPath(cleaned);
    if (direct) return this.app.vault.getResourcePath(direct);
    return "";
  }

  async render() {
    const container = this.containerEl.children[1];
    container.empty();
    const wrap = container.createDiv({ cls: "rd-wrap" });
    wrap.toggleClass("is-controls-hidden", Boolean(this.controlsCollapsed));

    // Topbar
    const topbar = wrap.createDiv({ cls: "rd-topbar" });
    const tabs = topbar.createDiv({ cls: "rd-tabs" });

    const libBtn = tabs.createEl("button", {
      text: "My Recipes",
      cls: `rd-tab-btn ${this.activeTab === "library" ? "is-active" : ""}`
    });
    libBtn.onclick = () => { this.activeTab = "library"; this.render(); };

    const planBtn = tabs.createEl("button", {
      text: "📅 Meal Plan",
      cls: `rd-tab-btn ${this.activeTab === "planner" ? "is-active" : ""}`
    });
    planBtn.onclick = () => { this.activeTab = "planner"; this.render(); };

    const addBtn = tabs.createEl("button", {
      text: "+ Add / Find",
      cls: `rd-tab-btn ${this.activeTab === "add" ? "is-active" : ""}`
    });
    addBtn.onclick = () => { this.activeTab = "add"; this.render(); };

    if (this.activeTab === "library") {
      const menuBtn = tabs.createEl("button", {
        text: this.controlsCollapsed ? "\u25BC Show menu" : "\u25B2 Hide menu",
        cls: `rd-tab-btn rd-menu-toggle ${this.controlsCollapsed ? "is-active" : ""}`
      });
      menuBtn.onclick = () => {
        this.controlsCollapsed = !this.controlsCollapsed;
        this.render();
      };
    }

    if (this.activeTab === "library") {
      await this.renderLibrary(wrap);
    } else if (this.activeTab === "planner") {
      await this.renderMealPlanner(wrap);
    } else {
      this.renderAddPane(wrap);
    }
  }

  async renderLibrary(wrap) {
    const allRecipes = await this.loadRecipes();
    const customCats = Array.isArray(this.plugin.settings.customCategories)
      ? this.plugin.settings.customCategories
      : [];

    const controls = wrap.createDiv({ cls: "rd-controls" });
    const searchInput = controls.createEl("input", {
      type: "text",
      placeholder: "Search recipes, categories, tags...",
      cls: "rd-search",
      value: this.searchQuery
    });
    searchInput.oninput = (e) => {
      this.searchQuery = e.target.value;
      this.renderRecipeListOnly(allRecipes, gridPane, detailPane);
    };

    const sortSel = controls.createEl("select", { cls: "rd-select" });
    [
      ["title", "Sort: Title (A–Z)"],
      ["quickest", "Sort: Quickest"],
      ["most_made", "Sort: Most made"],
      ["recent", "Sort: Recently made"]
    ].forEach(([val, label]) => {
      const opt = sortSel.createEl("option", { value: val, text: label });
      if (this.sortBy === val) opt.selected = true;
    });
    sortSel.onchange = (e) => {
      this.sortBy = e.target.value;
      this.renderRecipeListOnly(allRecipes, gridPane, detailPane);
    };

    const viewToggle = controls.createEl("button", {
      text: this.viewMode === "grid" ? "☰ List" : "⊞ Grid",
      cls: "rd-btn"
    });
    viewToggle.onclick = () => {
      this.viewMode = this.viewMode === "grid" ? "list" : "grid";
      this.render();
    };

    // Filter pills (built-in + custom categories)
    const pills = wrap.createDiv({ cls: "rd-pills" });
    [
      ["all", `All (${allRecipes.length})`],
      ["fav", "❤️ Favorites"],
      ["quick", "⏱ Quick (≤30m)"],
      ["made", "✓ Made before"]
    ].forEach(([key, label]) => {
      const p = pills.createEl("button", {
        text: label,
        cls: `rd-pill ${this.filterPill === key ? "is-active" : ""}`
      });
      p.onclick = () => {
        this.filterPill = key;
        this.render();
      };
    });

    customCats.forEach((cat) => {
      const key = `cat:${cat}`;
      const count = allRecipes.filter(r => recipeMatchesCategory(r, cat)).length;
      const p = pills.createEl("button", {
        text: `${cat} (${count})`,
        cls: `rd-pill ${this.filterPill === key ? "is-active" : ""}`
      });
      p.onclick = () => {
        this.filterPill = this.filterPill === key ? "all" : key;
        this.render();
      };
    });

    if (this.isAddingCategory) {
      const form = pills.createDiv({ cls: "rd-inline-cat-form" });
      const catIn = form.createEl("input", {
        type: "text",
        cls: "rd-inline-cat-input",
        placeholder: "e.g. Surdeg, Sötdeg..."
      });
      const saveCat = async () => {
        const name = catIn.value.trim();
        this.isAddingCategory = false;
        if (name) {
          const exists = customCats.some(c => c.toLowerCase() === name.toLowerCase());
          if (!exists) {
            this.plugin.settings.customCategories = [...customCats, name];
            await this.plugin.saveSettings();
            this.filterPill = `cat:${name}`;
            new Notice(`Added category "${name}"`);
          } else {
            const existing = customCats.find(c => c.toLowerCase() === name.toLowerCase());
            this.filterPill = `cat:${existing}`;
          }
        }
        this.render();
      };
      catIn.onkeydown = (e) => {
        if (e.key === "Enter") { e.preventDefault(); saveCat(); }
        if (e.key === "Escape") { this.isAddingCategory = false; this.render(); }
      };
      const addOk = form.createEl("button", { text: "✓", cls: "rd-pill is-active" });
      addOk.onclick = saveCat;
      const addCancel = form.createEl("button", { text: "✕", cls: "rd-pill" });
      addCancel.onclick = () => { this.isAddingCategory = false; this.render(); };
      setTimeout(() => catIn.focus(), 10);
    } else {
      const newCatBtn = pills.createEl("button", {
        text: "+ Category",
        cls: "rd-pill rd-pill-add",
        attr: { title: "Create a custom category pill" }
      });
      newCatBtn.onclick = () => {
        this.isAddingCategory = true;
        this.render();
      };
    }

    if (this.selectedTag) {
      const tagPill = pills.createEl("button", {
        text: `#${this.selectedTag} ✕`,
        cls: "rd-pill is-active"
      });
      tagPill.onclick = () => {
        this.selectedTag = "";
        this.render();
      };
    }

    if (this.searchQuery || this.filterPill !== "all" || this.selectedTag) {
      const resetPill = pills.createEl("button", {
        text: "↺ Reset",
        cls: "rd-pill"
      });
      resetPill.onclick = () => {
        this.searchQuery = "";
        this.filterPill = "all";
        this.selectedTag = "";
        this.render();
      };
    }

    const main = wrap.createDiv({ cls: "rd-main" });
    const gridPane = main.createDiv({ cls: "rd-grid-pane" });
    const detailPane = main.createDiv({ cls: "rd-detail-pane" });

    this.renderRecipeListOnly(allRecipes, gridPane, detailPane);
  }

  renderRecipeListOnly(allRecipes, gridPane, detailPane) {
    gridPane.empty();
    const q = this.searchQuery.trim().toLowerCase();

    let list = allRecipes.filter((r) => {
      if (this.filterPill === "fav" && !r.favorite) return false;
      if (this.filterPill === "quick" && (!r.time || r.time > 30)) return false;
      if (this.filterPill === "made" && r.madeCount < 1) return false;
      if (this.filterPill.startsWith("cat:")) {
        const catTarget = this.filterPill.slice(4);
        if (!recipeMatchesCategory(r, catTarget)) return false;
      }
      if (this.selectedTag && !r.tags.some(t => t.toLowerCase() === this.selectedTag.toLowerCase())) return false;
      if (!q) return true;
      const hay = `${r.title} ${r.category} ${r.cuisine} ${r.tags.join(" ")}`.toLowerCase();
      return hay.includes(q);
    });

    list.sort((a, b) => {
      if (this.sortBy === "quickest") return (a.time || 9999) - (b.time || 9999);
      if (this.sortBy === "most_made") return b.madeCount - a.madeCount;
      if (this.sortBy === "recent") return (b.lastMade || "").localeCompare(a.lastMade || "");
      return a.title.localeCompare(b.title);
    });

    if (list.length === 0) {
      gridPane.createDiv({
        cls: "rd-empty",
        text: allRecipes.length === 0
          ? `No recipes found in "${this.plugin.settings.recipesFolder}". Click "+ Add / Find" to import or create one!`
          : "No recipes match your current filter."
      });
      const wEl = detailPane.closest(".rd-wrap");
      if (wEl) wEl.removeClass("is-detail-open");
      detailPane.style.display = "none";
      detailPane.empty();
      return;
    }

    const toggleSelect = (r) => {
      if (this.selectedPath === r.path) {
        this.selectedPath = null;
      } else {
        this.selectedPath = r.path;
      }
      this.isEditingDetail = false;
    this.cookMode = false;
      this.isPickingShopping = false;
      this.shoppingPicked.clear();
      this.scaleFactor = 1;
      this.checkedIngs.clear();
      this.checkedSteps.clear();
      this.renderRecipeListOnly(allRecipes, gridPane, detailPane);
    };

    if (this.viewMode === "grid") {
      const grid = gridPane.createDiv({ cls: "rd-grid" });
      for (const r of list) {
        const card = grid.createDiv({
          cls: `rd-card ${this.selectedPath === r.path ? "is-selected" : ""}`
        });
        card.onclick = () => toggleSelect(r);

        const imgWrap = card.createDiv({ cls: "rd-card-img-wrap" });
        const src = this.resolveImageSrc(r.image, r.path);
        if (src) {
          imgWrap.createEl("img", { cls: "rd-card-img", attr: { src, alt: r.title } });
        } else {
          imgWrap.createDiv({ cls: "rd-card-placeholder", text: "🍽️" });
        }
        if (r.favorite) imgWrap.createDiv({ cls: "rd-card-fav", text: "❤️" });
        if (r.category) imgWrap.createDiv({ cls: "rd-card-cat-badge", text: r.category });

        const body = card.createDiv({ cls: "rd-card-body" });
        body.createDiv({ cls: "rd-card-title", text: r.title });

        const meta = body.createDiv({ cls: "rd-card-meta" });
        if (r.time) meta.createSpan({ text: `⏱ ${r.time}m` });
        if (r.madeCount > 0) meta.createSpan({ text: `✓ ${r.madeCount}x` });

        if (r.tags.length > 0) {
          const tagsEl = body.createDiv({ cls: "rd-tags" });
          r.tags.slice(0, 4).forEach((t) => {
            const isTagActive = this.selectedTag.toLowerCase() === t.toLowerCase();
            const tagEl = tagsEl.createSpan({
              cls: `rd-tag is-clickable ${isTagActive ? "is-active" : ""}`,
              text: t
            });
            tagEl.onclick = (e) => {
              e.stopPropagation();
              this.selectedTag = isTagActive ? "" : t;
              this.render();
            };
          });
        }
      }
    } else {
      for (const r of list) {
        const row = gridPane.createDiv({
          cls: `rd-list-row ${this.selectedPath === r.path ? "is-selected" : ""}`
        });
        row.onclick = () => toggleSelect(r);
        row.createSpan({ text: `${r.favorite ? "❤️ " : ""}${r.title}` });
        const meta = row.createSpan({ cls: "rd-card-meta" });
        if (r.category) meta.createSpan({ cls: "rd-tag", text: r.category });
        if (r.time) meta.createSpan({ text: `⏱ ${r.time}m` });
        if (r.madeCount > 0) meta.createSpan({ text: `✓ ${r.madeCount}x` });
      }
    }

    const selected = this.selectedPath ? list.find(r => r.path === this.selectedPath) : null;
    const wEl = detailPane.closest(".rd-wrap");
    if (!selected) {
      this.selectedPath = null;
      if (wEl) wEl.removeClass("is-detail-open");
      detailPane.style.display = "none";
      detailPane.empty();
    } else {
      if (wEl) wEl.addClass("is-detail-open");
      detailPane.style.display = "flex";
      this.renderDetail(selected, detailPane);
    }
  }

  renderCategoryPicker(parentEl, currentVal, onChange) {
    const customCats = Array.isArray(this.plugin.settings.customCategories)
      ? this.plugin.settings.customCategories
      : [];

    const catInput = parentEl.createEl("input", {
      cls: "rd-input",
      placeholder: "Category (e.g. Surdeg, Jästbak, Sötdeg, Middag)",
      value: currentVal || ""
    });
    catInput.oninput = (e) => onChange(e.target.value);

    if (customCats.length > 0) {
      const quickRow = parentEl.createDiv({ cls: "rd-pills" });
      customCats.forEach((cat) => {
        const chip = quickRow.createEl("button", {
          type: "button",
          text: cat,
          cls: `rd-pill ${String(catInput.value || "").trim().toLowerCase() === cat.toLowerCase() ? "is-active" : ""}`
        });
        chip.onclick = () => {
          catInput.value = cat;
          onChange(cat);
          Array.from(quickRow.children).forEach(el => el.removeClass("is-active"));
          chip.addClass("is-active");
        };
      });
    }
    return catInput;
  }

  async renderDetail(recipe, detailPane) {
    const prevDetailScroll = detailPane.dataset.recipePath === recipe.path ? detailPane.scrollTop : 0;
    detailPane.dataset.recipePath = recipe.path;
    detailPane.empty();
    const content = await this.app.vault.read(recipe.file);
    const { ingredients, steps } = parseRecipeSections(content);

    if (this.cookMode) detailPane.addClass("is-cook-mode");
    else detailPane.removeClass("is-cook-mode");

    const isRunningTop = this.timerEndTs > Date.now();
    const header = detailPane.createDiv({ cls: "rd-detail-header" });
    header.createEl("h3", { cls: "rd-detail-title", text: recipe.title });

    const headerBtns = header.createDiv({ cls: "rd-detail-header-actions" });
    this.miniTimerClockEl = null;
    if (this.cookMode && isRunningTop) {
      const miniBadge = headerBtns.createDiv({ cls: "rd-mini-timer" });
      miniBadge.createSpan({ text: "\u23F1" });
      this.miniTimerClockEl = miniBadge.createSpan({
        text: formatTimerClock(this.timerEndTs - Date.now())
      });
      const miniStop = miniBadge.createEl("button", {
        text: "\u23F9",
        cls: "rd-mini-timer-stop",
        attr: { title: "Stop timer" }
      });
      miniStop.onclick = () => {
        this.stopKitchenTimer();
        this.renderDetail(recipe, detailPane);
      };
    }

    const cookBtn = headerBtns.createEl("button", {
      text: this.cookMode ? "\u25BC Controls" : "\uD83C\uDF73 Cook",
      cls: `rd-close-btn ${this.cookMode ? "is-active" : ""}`,
      attr: { title: this.cookMode ? "Show controls & photo" : "Collapse controls for cooking" }
    });
    cookBtn.onclick = () => {
      this.cookMode = !this.cookMode;
      this.renderDetail(recipe, detailPane);
    };

    const closeBtn = headerBtns.createEl("button", {
      text: "\u2715",
      cls: "rd-close-btn",
      attr: { title: "Close recipe" }
    });
    closeBtn.onclick = () => {
      this.selectedPath = null;
      this.cookMode = false;
      this.isEditingDetail = false;
      this.isPickingShopping = false;
      this.shoppingPicked.clear();
      this.render();
    };

    const src = this.resolveImageSrc(recipe.image, recipe.path);
    if (src) {
      detailPane.createEl("img", { cls: "rd-detail-img rd-cook-hide", attr: { src, alt: recipe.title } });
    }

    const meta = detailPane.createDiv({ cls: "rd-card-meta rd-cook-hide" });
    if (recipe.category) meta.createSpan({ cls: "rd-tag", text: recipe.category });
    if (recipe.time) meta.createSpan({ text: `\u23F1 ${recipe.time} min` });
    if (recipe.servings) meta.createSpan({ text: `\uD83C\uDF7D\uFE0F ${recipe.servings}` });
    meta.createSpan({ text: `\u2713 Made ${recipe.madeCount}x` });
    if (recipe.lastMade) meta.createSpan({ text: `Last: ${recipe.lastMade}` });

    if (recipe.tags.length > 0) {
      const tagsRow = detailPane.createDiv({ cls: "rd-tags rd-cook-hide" });
      recipe.tags.forEach((t) => {
        const isTagActive = this.selectedTag.toLowerCase() === t.toLowerCase();
        const tagEl = tagsRow.createSpan({
          cls: `rd-tag is-clickable ${isTagActive ? "is-active" : ""}`,
          text: `#${t}`
        });
        tagEl.onclick = () => {
          this.selectedTag = isTagActive ? "" : t;
          this.render();
        };
      });
    }

    // Kitchen Timer & Wake Lock Bar
    const timerBar = detailPane.createDiv({ cls: "rd-timer-bar rd-cook-hide" });
    const timerTop = timerBar.createDiv({ cls: "rd-timer-top" });
    const isRunning = this.timerEndTs > Date.now();
    const initialMs = isRunning ? (this.timerEndTs - Date.now()) : this.timerRemainingMs;
    this.timerClockEl = timerTop.createSpan({
      cls: `rd-timer-clock ${isRunning ? "is-running" : ""}`,
      text: `⏱ ${formatTimerClock(initialMs)}`
    });

    const timerRight = timerTop.createDiv({ cls: "rd-row" });
    const awakeBtn = timerRight.createEl("button", {
      text: (this.keepAwakeManual || isRunning) ? "☀️ Screen awake" : "🌙 Keep awake",
      cls: `rd-pill ${(this.keepAwakeManual || isRunning) ? "is-active" : ""}`,
      attr: { title: "Prevent screen from sleeping while cooking" }
    });
    awakeBtn.onclick = async () => {
      this.keepAwakeManual = !this.keepAwakeManual;
      await this.syncWakeLock();
      this.renderDetail(recipe, detailPane);
    };

    if (isRunning) {
      const stopBtn = timerRight.createEl("button", { text: "⏹ Stop", cls: "rd-pill" });
      stopBtn.onclick = () => {
        this.stopKitchenTimer();
        this.renderDetail(recipe, detailPane);
      };
    }

    const timerPresets = timerBar.createDiv({ cls: "rd-pills" });
    const detectedMins = extractStepTimers(steps);
    const presetList = detectedMins.length > 0 ? detectedMins : [5, 10, 15, 30];
    presetList.forEach((m) => {
      const pBtn = timerPresets.createEl("button", {
        text: `${m}m`,
        cls: "rd-pill",
        attr: { title: `Start ${m} minute timer` }
      });
      pBtn.onclick = () => {
        this.startKitchenTimer(m);
        this.renderDetail(recipe, detailPane);
      };
    });

    const customMinIn = timerPresets.createEl("input", {
      type: "number",
      cls: "rd-timer-custom-input",
      placeholder: "min",
      attr: { min: "1", max: "720" }
    });
    const startCustomBtn = timerPresets.createEl("button", {
      text: "▶",
      cls: "rd-pill is-active",
      attr: { title: "Start custom timer" }
    });
    startCustomBtn.onclick = () => {
      const val = parseFloat(customMinIn.value);
      if (val > 0) {
        this.startKitchenTimer(val);
        this.renderDetail(recipe, detailPane);
      }
    };

    // Action buttons
    const actions = detailPane.createDiv({ cls: "rd-actions rd-cook-hide" });

    const madeBtn = actions.createEl("button", { text: "✓ Mark as made", cls: "rd-btn rd-btn-primary" });
    madeBtn.onclick = async () => {
      await this.app.fileManager.processFrontMatter(recipe.file, (fm) => {
        fm.made_count = (Number(fm.made_count) || 0) + 1;
        fm.last_made = todayStr();
      });
      await this.plugin.mirrorMadeToDailyNote(recipe.title);
      new Notice(`Marked "${recipe.title}" as made!`);
      await this.render();
    };

    const shopBtn = actions.createEl("button", {
      text: this.isPickingShopping ? "🛒 Close list" : "🛒 Add to shopping list",
      cls: `rd-btn ${this.isPickingShopping ? "is-active" : ""}`
    });
    shopBtn.onclick = () => {
      if (ingredients.length === 0) {
        new Notice("No ingredients found under ## Ingredients.");
        return;
      }
      this.isPickingShopping = !this.isPickingShopping;
      if (this.isPickingShopping) {
        this.shoppingPicked.clear();
      }
      this.renderDetail(recipe, detailPane);
    };

    const favBtn = actions.createEl("button", {
      text: recipe.favorite ? "❤️ Favorited" : "🤍 Favorite",
      cls: "rd-btn"
    });
    favBtn.onclick = async () => {
      await this.app.fileManager.processFrontMatter(recipe.file, (fm) => {
        fm.favorite = !fm.favorite;
      });
      await this.render();
    };

    const editBtn = actions.createEl("button", {
      text: this.isEditingDetail ? "Close edit" : "✏️ Edit",
      cls: "rd-btn"
    });
    editBtn.onclick = () => {
      this.isEditingDetail = !this.isEditingDetail;
      this.renderDetail(recipe, detailPane);
    };

    const openBtn = actions.createEl("button", { text: "📝 Note", cls: "rd-btn" });
    openBtn.onclick = () => {
      this.app.workspace.getLeaf(false).openFile(recipe.file);
    };

    // Expandable Shopping List Selection Picker
    if (this.isPickingShopping && ingredients.length > 0) {
      const shopBox = detailPane.createDiv({ cls: "rd-box rd-shop-picker" });
      const shopHead = shopBox.createDiv({ cls: "rd-shop-picker-head" });
      shopHead.createSpan({ text: "Pick ingredients to buy:" });

      const headBtns = shopHead.createDiv({ cls: "rd-row" });
      const allSelected = this.shoppingPicked.size === ingredients.length;
      const toggleAllBtn = headBtns.createEl("button", {
        text: allSelected ? "Clear all" : "Select all",
        cls: "rd-pill"
      });
      toggleAllBtn.onclick = () => {
        if (allSelected) {
          this.shoppingPicked.clear();
        } else {
          ingredients.forEach((_, i) => this.shoppingPicked.add(i));
        }
        this.renderDetail(recipe, detailPane);
      };

      const closeShopBtn = headBtns.createEl("button", {
        text: "✕",
        cls: "rd-close-btn",
        attr: { title: "Close picker" }
      });
      closeShopBtn.onclick = () => {
        this.isPickingShopping = false;
        this.shoppingPicked.clear();
        this.renderDetail(recipe, detailPane);
      };

      const shopUl = shopBox.createEl("ul", { cls: "rd-check-list" });
      ingredients.forEach((line, idx) => {
        const isPicked = this.shoppingPicked.has(idx);
        const li = shopUl.createEl("li", { cls: "rd-check-item" });
        const cb = li.createEl("input", { type: "checkbox" });
        cb.checked = isPicked;
        li.createSpan({ text: this.formatDisplayIngredient(line) });
        li.onclick = () => {
          if (this.shoppingPicked.has(idx)) this.shoppingPicked.delete(idx);
          else this.shoppingPicked.add(idx);
          this.renderDetail(recipe, detailPane);
        };
      });

      const shopFoot = shopBox.createDiv({ cls: "rd-actions" });
      const pickedCount = this.shoppingPicked.size;
      const addSelBtn = shopFoot.createEl("button", {
        text: `🛒 Add selected (${pickedCount})`,
        cls: "rd-btn rd-btn-primary"
      });
      addSelBtn.disabled = pickedCount === 0;
      addSelBtn.onclick = async () => {
        if (this.shoppingPicked.size === 0) return;
        const chosen = ingredients
          .filter((_, idx) => this.shoppingPicked.has(idx))
          .map(l => this.formatDisplayIngredient(l));
        await this.plugin.addToShoppingList(recipe.title, chosen);
        this.isPickingShopping = false;
        this.shoppingPicked.clear();
        this.renderDetail(recipe, detailPane);
      };

      const addAllBtn = shopFoot.createEl("button", {
        text: `Add all (${ingredients.length})`,
        cls: "rd-btn"
      });
      addAllBtn.onclick = async () => {
        const scaled = ingredients.map(l => this.formatDisplayIngredient(l));
        await this.plugin.addToShoppingList(recipe.title, scaled);
        this.isPickingShopping = false;
        this.shoppingPicked.clear();
        this.renderDetail(recipe, detailPane);
      };

      const cleanCheckedBtn = shopFoot.createEl("button", {
        text: "🧹 Clean checked",
        cls: "rd-btn",
        attr: { title: "Remove completed [x] items from shopping list" }
      });
      cleanCheckedBtn.onclick = async () => {
        await this.plugin.cleanCheckedShoppingItems();
      };
    }

    // Quick weekly plan strip
    const dayStrip = detailPane.createDiv({ cls: "rd-day-strip rd-cook-hide" });
    dayStrip.createSpan({ text: "📅 Plan:" });
    const plan = this.plugin.settings.mealPlan || {};
    WEEK_DAYS.forEach(([shortKey]) => {
      const dayArr = Array.isArray(plan[shortKey]) ? plan[shortKey] : [];
      const isPlanned = dayArr.includes(recipe.path);
      const chip = dayStrip.createEl("button", {
        text: shortKey,
        cls: `rd-day-chip ${isPlanned ? "is-planned" : ""}`
      });
      chip.onclick = async () => {
        const cur = Array.isArray(plan[shortKey]) ? [...plan[shortKey]] : [];
        if (isPlanned) {
          plan[shortKey] = cur.filter(p => p !== recipe.path);
        } else {
          cur.push(recipe.path);
          plan[shortKey] = cur;
        }
        this.plugin.settings.mealPlan = plan;
        await this.plugin.saveSettings();
        this.renderDetail(recipe, detailPane);
      };
    });

    // Inline Edit Box
    if (this.isEditingDetail) {
      const editBox = detailPane.createDiv({ cls: "rd-box" });
      let editTitle = recipe.title;
      let editCategory = recipe.category || "";
      let editTime = String(recipe.time || "");
      let editServings = recipe.servings || "";
      let editTags = recipe.tags.join(", ");
      let editImage = recipe.image || "";

      const tIn = editBox.createEl("input", { cls: "rd-input", placeholder: "Title", value: editTitle });
      tIn.oninput = (e) => { editTitle = e.target.value; };

      this.renderCategoryPicker(editBox, editCategory, (val) => { editCategory = val; });

      const r1 = editBox.createDiv({ cls: "rd-row" });
      const tmIn = r1.createEl("input", { cls: "rd-search", placeholder: "Time (min)", value: editTime });
      tmIn.oninput = (e) => { editTime = e.target.value; };
      const svIn = r1.createEl("input", { cls: "rd-search", placeholder: "Servings", value: editServings });
      svIn.oninput = (e) => { editServings = e.target.value; };

      const tgIn = editBox.createEl("input", { cls: "rd-input", placeholder: "Tags (comma separated)", value: editTags });
      tgIn.oninput = (e) => { editTags = e.target.value; };

      const imgRow = editBox.createDiv({ cls: "rd-row" });
      const imIn = imgRow.createEl("input", { cls: "rd-search", placeholder: "Image [[file.jpg]] or URL", value: editImage });
      imIn.oninput = (e) => { editImage = e.target.value; };

      const fileInput = imgRow.createEl("input", {
        type: "file",
        attr: { accept: "image/*" }
      });
      fileInput.style.display = "none";
      fileInput.onchange = async () => {
        const f = fileInput.files && fileInput.files[0];
        if (!f) return;
        const buf = await f.arrayBuffer();
        const savedLink = await this.plugin.saveUploadedImage(buf, f.name, editTitle || recipe.title);
        if (savedLink) {
          editImage = savedLink;
          imIn.value = savedLink;
          new Notice(`Saved photo ${savedLink}`);
        }
      };

      const uploadBtn = imgRow.createEl("button", { text: "📷 Upload photo", cls: "rd-btn" });
      uploadBtn.onclick = () => fileInput.click();

      const saveEditBtn = editBox.createEl("button", { text: "✓ Save changes", cls: "rd-btn rd-btn-primary" });
      saveEditBtn.onclick = async () => {
        const parsedTags = editTags.split(",").map(s => s.trim()).filter(Boolean);
        await this.app.fileManager.processFrontMatter(recipe.file, (fm) => {
          fm.title = editTitle.trim() || recipe.title;
          fm.category = editCategory.trim();
          fm.time = Number(editTime) || 0;
          fm.servings = editServings.trim();
          fm.tags = parsedTags;
          fm.image = editImage.trim();
        });
        this.isEditingDetail = false;
    this.cookMode = false;
        new Notice("Recipe updated!");
        await this.render();
      };
    }

    // Portion scaler + Metric unit converter + Ingredients
    if (ingredients.length > 0) {
      const scaler = detailPane.createDiv({ cls: "rd-scaler rd-cook-hide" });
      scaler.createSpan({ text: "Scale:" });
      [0.5, 1, 1.5, 2].forEach((f) => {
        const b = scaler.createEl("button", {
          text: `${f}x`,
          cls: `rd-pill ${this.scaleFactor === f ? "is-active" : ""}`
        });
        b.onclick = () => {
          this.scaleFactor = f;
          this.renderDetail(recipe, detailPane);
        };
      });

      const customScale = scaler.createEl("input", {
        type: "number",
        cls: "rd-scale-input",
        placeholder: "1.0x",
        value: [0.5, 1, 1.5, 2].includes(this.scaleFactor) ? "" : String(this.scaleFactor),
        attr: { step: "0.25", min: "0.1", max: "20" }
      });
      customScale.onchange = () => {
        const val = parseFloat(customScale.value);
        if (val > 0) {
          this.scaleFactor = val;
          this.renderDetail(recipe, detailPane);
        }
      };

      const metricBtn = scaler.createEl("button", {
        text: "⚖️ Metric",
        cls: `rd-pill ${this.convertMetric ? "is-active" : ""}`,
        attr: { title: "Convert cups, oz, lb and °F to dl, g and °C" }
      });
      metricBtn.onclick = () => {
        this.convertMetric = !this.convertMetric;
        this.renderDetail(recipe, detailPane);
      };

      detailPane.createEl("h4", { text: "Ingredients" });
      const ul = detailPane.createEl("ul", { cls: "rd-check-list" });
      ingredients.forEach((line, idx) => {
        const li = ul.createEl("li", {
          cls: `rd-check-item ${this.checkedIngs.has(idx) ? "is-done" : ""}`
        });
        const cb = li.createEl("input", { type: "checkbox" });
        cb.checked = this.checkedIngs.has(idx);
        li.createSpan({ text: this.formatDisplayIngredient(line) });
        li.onclick = () => {
          const nowDone = !this.checkedIngs.has(idx);
          if (nowDone) this.checkedIngs.add(idx);
          else this.checkedIngs.delete(idx);
          cb.checked = nowDone;
          li.toggleClass("is-done", nowDone);
        };
      });
    }

    if (steps.length > 0) {
      detailPane.createEl("h4", { text: "Instructions" });
      const ol = detailPane.createEl("ul", { cls: "rd-check-list" });
      steps.forEach((step, idx) => {
        const li = ol.createEl("li", {
          cls: `rd-check-item ${this.checkedSteps.has(idx) ? "is-done" : ""}`
        });
        const cb = li.createEl("input", { type: "checkbox" });
        cb.checked = this.checkedSteps.has(idx);
        li.createSpan({ text: `${idx + 1}. ${this.formatDisplayStep(step)}` });
        li.onclick = () => {
          const nowDone = !this.checkedSteps.has(idx);
          if (nowDone) this.checkedSteps.add(idx);
          else this.checkedSteps.delete(idx);
          cb.checked = nowDone;
          li.toggleClass("is-done", nowDone);
        };
      });
    }
    if (prevDetailScroll > 0) {
      detailPane.scrollTop = prevDetailScroll;
      requestAnimationFrame(() => { detailPane.scrollTop = prevDetailScroll; });
    }
  }

  async renderMealPlanner(wrap) {
    const allRecipes = await this.loadRecipes();
    const byPath = new Map(allRecipes.map(r => [r.path, r]));
    const plan = this.plugin.settings.mealPlan || { Mon: [], Tue: [], Wed: [], Thu: [], Fri: [], Sat: [], Sun: [] };

    const bar = wrap.createDiv({ cls: "rd-actions" });
    const shopWeekBtn = bar.createEl("button", {
      text: "🛒 Send week to shopping list",
      cls: "rd-btn rd-btn-primary"
    });
    shopWeekBtn.onclick = async () => {
      const paths = [];
      WEEK_DAYS.forEach(([k]) => {
        (plan[k] || []).forEach(p => { if (!paths.includes(p)) paths.push(p); });
      });
      if (paths.length === 0) {
        new Notice("Your weekly meal plan is empty.");
        return;
      }
      let totalIngs = 0;
      for (const p of paths) {
        const r = byPath.get(p);
        if (!r) continue;
        const txt = await this.app.vault.read(r.file);
        const { ingredients } = parseRecipeSections(txt);
        if (ingredients.length > 0) {
          await this.plugin.addToShoppingList(r.title, ingredients, true);
          totalIngs += ingredients.length;
        }
      }
      new Notice(`Added ${totalIngs} ingredients from ${paths.length} recipes to ${this.plugin.settings.shoppingListPath}!`);
    };

    const cleanListBtn = bar.createEl("button", {
      text: "🧹 Clean checked in shopping list",
      cls: "rd-btn"
    });
    cleanListBtn.onclick = async () => {
      await this.plugin.cleanCheckedShoppingItems();
    };

    const clearBtn = bar.createEl("button", { text: "🗑️ Clear week", cls: "rd-btn" });
    clearBtn.onclick = async () => {
      this.plugin.settings.mealPlan = { Mon: [], Tue: [], Wed: [], Thu: [], Fri: [], Sat: [], Sun: [] };
      await this.plugin.saveSettings();
      this.render();
    };

    const scrollPane = wrap.createDiv({ cls: "rd-grid-pane" });
    const grid = scrollPane.createDiv({ cls: "rd-planner-grid" });

    WEEK_DAYS.forEach(([shortKey, fullName]) => {
      const card = grid.createDiv({ cls: "rd-day-card" });
      const head = card.createDiv({ cls: "rd-day-header" });
      head.createSpan({ text: fullName });

      const randBtn = head.createEl("button", {
        text: "🎲",
        cls: "rd-close-btn",
        attr: { title: `Pick random recipe for ${fullName}` }
      });
      randBtn.onclick = async () => {
        if (allRecipes.length === 0) return;
        const pick = allRecipes[Math.floor(Math.random() * allRecipes.length)];
        const cur = Array.isArray(plan[shortKey]) ? [...plan[shortKey]] : [];
        if (!cur.includes(pick.path)) cur.push(pick.path);
        plan[shortKey] = cur;
        this.plugin.settings.mealPlan = plan;
        await this.plugin.saveSettings();
        this.render();
      };

      const dayList = Array.isArray(plan[shortKey]) ? plan[shortKey] : [];
      dayList.forEach((p) => {
        const r = byPath.get(p);
        if (!r) return;
        const item = card.createDiv({ cls: "rd-day-item" });
        const link = item.createSpan({
          cls: "rd-day-item-link",
          text: `${r.title}${r.time ? ` (${r.time}m)` : ""}`
        });
        link.onclick = () => {
          this.selectedPath = r.path;
          this.activeTab = "library";
          this.render();
        };
        const rm = item.createEl("button", { text: "✕", cls: "rd-close-btn" });
        rm.onclick = async () => {
          plan[shortKey] = dayList.filter(x => x !== p);
          this.plugin.settings.mealPlan = plan;
          await this.plugin.saveSettings();
          this.render();
        };
      });

      if (allRecipes.length > 0) {
        const sel = card.createEl("select", { cls: "rd-select" });
        sel.createEl("option", { value: "", text: "+ Add recipe..." });
        [...allRecipes]
          .sort((a, b) => a.title.localeCompare(b.title))
          .forEach(r => sel.createEl("option", { value: r.path, text: r.title }));
        sel.onchange = async () => {
          if (!sel.value) return;
          const cur = Array.isArray(plan[shortKey]) ? [...plan[shortKey]] : [];
          if (!cur.includes(sel.value)) cur.push(sel.value);
          plan[shortKey] = cur;
          this.plugin.settings.mealPlan = plan;
          await this.plugin.saveSettings();
          this.render();
        };
      }
    });
  }

  renderAddPane(wrap) {
    const pane = wrap.createDiv({ cls: "rd-add-pane" });

    const modeTabs = pane.createDiv({ cls: "rd-pills" });
    [
      ["url", "🌐 Import URL"],
      ["text", "📋 Paste text"],
      ["mealdb", "🍽️ Search TheMealDB"],
      ["manual", "✍️ Add manually"]
    ].forEach(([key, label]) => {
      const b = modeTabs.createEl("button", {
        text: label,
        cls: `rd-pill ${this.addMode === key ? "is-active" : ""}`
      });
      b.onclick = () => {
        this.addMode = key;
        if (key === "manual" && !this.draft) {
          const activeCat = this.filterPill.startsWith("cat:") ? this.filterPill.slice(4) : "";
          this.draft = {
            title: "", time: "", servings: "", category: activeCat, cuisine: "",
            source: "", image: "", tags: [], ingredients: [], steps: []
          };
        }
        this.render();
      };
    });

    if (this.addMode === "url") {
      const box = pane.createDiv({ cls: "rd-box" });
      box.createDiv({ text: "Paste a recipe URL (ICA, Köket, Arla, MatPrat, Serious Eats, etc.):" });
      const row = box.createDiv({ cls: "rd-row" });
      const inp = row.createEl("input", {
        type: "url",
        cls: "rd-search",
        placeholder: "https://...",
        value: this.urlInput
      });
      inp.oninput = (e) => { this.urlInput = e.target.value; };

      const fetchBtn = row.createEl("button", { text: "Fetch recipe", cls: "rd-btn rd-btn-primary" });
      fetchBtn.onclick = async () => {
        if (this.plugin.settings.offlineMode) {
          new Notice("Offline mode is enabled in RecipeDeck settings.");
          return;
        }
        const url = this.urlInput.trim();
        if (!url) return;
        new Notice("Fetching recipe...");
        try {
          const res = await requestUrl({ url });
          const parsed = extractRecipeFromHtml(res.text, url);
          if (!parsed) {
            new Notice("No structured recipe (JSON-LD) found on that page.");
            return;
          }
          this.draft = parsed;
          this.render();
        } catch (err) {
          new Notice("Could not fetch URL: " + err.message);
        }
      };
    }

    if (this.addMode === "text") {
      const box = pane.createDiv({ cls: "rd-box" });
      box.createDiv({ text: "Paste copied recipe text (ingredients + steps) from any webpage, book, or note:" });
      const titleOpt = box.createEl("input", {
        cls: "rd-input",
        placeholder: "Recipe title (optional — uses first line if blank)",
        value: this.rawPasteTitle
      });
      titleOpt.oninput = (e) => { this.rawPasteTitle = e.target.value; };

      const pasteTa = box.createEl("textarea", {
        cls: "rd-textarea",
        placeholder: "Paste ingredients and instructions here..."
      });
      pasteTa.value = this.rawPasteText;
      pasteTa.oninput = (e) => { this.rawPasteText = e.target.value; };

      const parseBtn = box.createEl("button", {
        text: "Parse text into preview",
        cls: "rd-btn rd-btn-primary"
      });
      parseBtn.onclick = () => {
        const parsed = parseRawRecipeText(this.rawPasteText, this.rawPasteTitle);
        if (!parsed) {
          new Notice("Paste some recipe text first.");
          return;
        }
        const activeCat = this.filterPill.startsWith("cat:") ? this.filterPill.slice(4) : "";
        if (activeCat && !parsed.category) parsed.category = activeCat;
        this.draft = parsed;
        this.render();
      };
    }

    if (this.addMode === "mealdb") {
      const box = pane.createDiv({ cls: "rd-box" });
      const row = box.createDiv({ cls: "rd-row" });
      const inp = row.createEl("input", {
        type: "text",
        cls: "rd-search",
        placeholder: "Search TheMealDB (e.g. Pasta, Curry, Chicken)...",
        value: this.mealQuery
      });
      inp.oninput = (e) => { this.mealQuery = e.target.value; };

      const searchBtn = row.createEl("button", { text: "Search", cls: "rd-btn rd-btn-primary" });
      searchBtn.onclick = async () => {
        if (this.plugin.settings.offlineMode) {
          new Notice("Offline mode is enabled.");
          return;
        }
        try {
          const url = `https://www.themealdb.com/api/json/v1/1/search.php?s=${encodeURIComponent(this.mealQuery.trim())}`;
          const res = await requestUrl({ url });
          const data = res.json;
          this.mealResults = (data && data.meals) || [];
          if (this.mealResults.length === 0) new Notice("No meals found.");
          this.render();
        } catch (err) {
          new Notice("TheMealDB error: " + err.message);
        }
      };

      const randBtn = row.createEl("button", { text: "🎲 Random", cls: "rd-btn" });
      randBtn.onclick = async () => {
        if (this.plugin.settings.offlineMode) {
          new Notice("Offline mode is enabled.");
          return;
        }
        try {
          const res = await requestUrl({ url: "https://www.themealdb.com/api/json/v1/1/random.php" });
          const data = res.json;
          this.mealResults = (data && data.meals) || [];
          this.render();
        } catch (err) {
          new Notice("TheMealDB error: " + err.message);
        }
      };

      if (this.mealResults.length > 0) {
        const resGrid = box.createDiv({ cls: "rd-meal-results" });
        this.mealResults.slice(0, 12).forEach((m) => {
          const c = resGrid.createDiv({ cls: "rd-card" });
          c.onclick = () => {
            const ings = [];
            for (let i = 1; i <= 20; i++) {
              const ing = (m[`strIngredient${i}`] || "").trim();
              const meas = (m[`strMeasure${i}`] || "").trim();
              if (ing) ings.push(meas ? `${meas} ${ing}` : ing);
            }
            const steps = (m.strInstructions || "")
              .split(/\r?\n/)
              .map(s => s.trim())
              .filter(Boolean);
            this.draft = {
              title: m.strMeal || "Untitled",
              time: "",
              servings: "",
              category: m.strCategory || "",
              cuisine: m.strArea || "",
              source: m.strSource || m.strYoutube || "",
              image: m.strMealThumb || "",
              tags: [m.strCategory, m.strArea].filter(Boolean).map(s => s.toLowerCase()),
              ingredients: ings,
              steps
            };
            this.render();
          };
          const iw = c.createDiv({ cls: "rd-card-img-wrap" });
          if (m.strMealThumb) iw.createEl("img", { cls: "rd-card-img", attr: { src: m.strMealThumb } });
          const cb = c.createDiv({ cls: "rd-card-body" });
          cb.createDiv({ cls: "rd-card-title", text: m.strMeal });
          cb.createDiv({ cls: "rd-card-meta", text: [m.strCategory, m.strArea].filter(Boolean).join(" • ") });
        });
      }
    }

    if (this.draft) {
      this.renderDraftEditor(pane);
    }
  }

  renderDraftEditor(pane) {
    const d = this.draft;
    const box = pane.createDiv({ cls: "rd-box" });
    box.createEl("h4", { text: "Preview & Edit before creating" });

    const titleIn = box.createEl("input", { cls: "rd-input", placeholder: "Recipe title", value: d.title });
    titleIn.oninput = (e) => { d.title = e.target.value; };

    this.renderCategoryPicker(box, d.category, (val) => { d.category = val; });

    const row1 = box.createDiv({ cls: "rd-row" });
    const timeIn = row1.createEl("input", { cls: "rd-search", placeholder: "Time (minutes)", value: String(d.time || "") });
    timeIn.oninput = (e) => { d.time = e.target.value; };

    const servIn = row1.createEl("input", { cls: "rd-search", placeholder: "Servings (e.g. 4)", value: d.servings || "" });
    servIn.oninput = (e) => { d.servings = e.target.value; };

    const tagsIn = box.createEl("input", {
      cls: "rd-input",
      placeholder: "Tags (comma separated, e.g. dinner, pasta, quick)",
      value: (d.tags || []).join(", ")
    });
    tagsIn.oninput = (e) => {
      d.tags = e.target.value.split(",").map(s => s.trim()).filter(Boolean);
    };

    const imgRow = box.createDiv({ cls: "rd-row" });
    const imgIn = imgRow.createEl("input", { cls: "rd-search", placeholder: "Image URL or [[file.jpg]] (optional)", value: d.image || "" });
    imgIn.oninput = (e) => { d.image = e.target.value; };

    const fileInput = imgRow.createEl("input", { type: "file", attr: { accept: "image/*" } });
    fileInput.style.display = "none";
    fileInput.onchange = async () => {
      const f = fileInput.files && fileInput.files[0];
      if (!f) return;
      const buf = await f.arrayBuffer();
      const savedLink = await this.plugin.saveUploadedImage(buf, f.name, d.title || "recipe");
      if (savedLink) {
        d.image = savedLink;
        imgIn.value = savedLink;
        new Notice(`Saved photo ${savedLink}`);
      }
    };
    const upBtn = imgRow.createEl("button", { text: "📷 Upload photo", cls: "rd-btn" });
    upBtn.onclick = () => fileInput.click();

    box.createDiv({ text: "Ingredients (one per line):" });
    const ingTa = box.createEl("textarea", { cls: "rd-textarea" });
    ingTa.value = (d.ingredients || []).join("\n");
    ingTa.oninput = (e) => {
      d.ingredients = e.target.value.split("\n").map(s => s.trim()).filter(Boolean);
    };

    box.createDiv({ text: "Instructions (one step per line):" });
    const stepTa = box.createEl("textarea", { cls: "rd-textarea" });
    stepTa.value = (d.steps || []).join("\n");
    stepTa.oninput = (e) => {
      d.steps = e.target.value.split("\n").map(s => s.trim()).filter(Boolean);
    };

    const btnRow = box.createDiv({ cls: "rd-actions" });
    const saveBtn = btnRow.createEl("button", { text: "✓ Create recipe note", cls: "rd-btn rd-btn-primary" });
    saveBtn.onclick = async () => {
      if (!d.title.trim()) {
        new Notice("Please enter a recipe title.");
        return;
      }
      const created = await this.plugin.createRecipeNote(d);
      if (created) {
        this.draft = null;
        this.rawPasteText = "";
        this.rawPasteTitle = "";
        this.selectedPath = created.path;
        this.activeTab = "library";
        await this.render();
      }
    };

    const clearBtn = btnRow.createEl("button", { text: "Cancel", cls: "rd-btn" });
    clearBtn.onclick = () => {
      this.draft = null;
      this.render();
    };
  }
}

class RecipeDeckSettingTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
  }

  display() {
    const { containerEl } = this;
    containerEl.empty();

    new Setting(containerEl).setName("Folders & files").setHeading();

    new Setting(containerEl)
      .setName("Recipes folder")
      .setDesc("Folder where recipe notes are stored.")
      .addText(t => t
        .setPlaceholder("Recipes")
        .setValue(this.plugin.settings.recipesFolder)
        .onChange(async (v) => {
          this.plugin.settings.recipesFolder = v.trim() || "Recipes";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Images folder")
      .setDesc("Folder where downloaded or uploaded recipe photos are saved.")
      .addText(t => t
        .setPlaceholder("Attachments/Recipes")
        .setValue(this.plugin.settings.imagesFolder)
        .onChange(async (v) => {
          this.plugin.settings.imagesFolder = v.trim() || "Attachments/Recipes";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Shopping list note")
      .setDesc("Markdown file where ingredients are appended.")
      .addText(t => t
        .setPlaceholder("Shopping List.md")
        .setValue(this.plugin.settings.shoppingListPath)
        .onChange(async (v) => {
          this.plugin.settings.shoppingListPath = v.trim() || "Shopping List.md";
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl).setName("Custom categories").setHeading();

    let newCatVal = "";
    new Setting(containerEl)
      .setName("Add category pill")
      .setDesc("Appears on the filter bar in My Recipes (matches both the category property and tags).")
      .addText(t => t
        .setPlaceholder("e.g. Surdeg, Jästbak, Sötdeg")
        .onChange((v) => { newCatVal = v; }))
      .addButton(b => b
        .setButtonText("Add")
        .setCta()
        .onClick(async () => {
          const name = newCatVal.trim();
          if (!name) return;
          const list = Array.isArray(this.plugin.settings.customCategories)
            ? [...this.plugin.settings.customCategories]
            : [];
          if (!list.some(c => c.toLowerCase() === name.toLowerCase())) {
            list.push(name);
            this.plugin.settings.customCategories = list;
            await this.plugin.saveSettings();
            this.display();
          }
        }));

    const cats = Array.isArray(this.plugin.settings.customCategories)
      ? this.plugin.settings.customCategories
      : [];

    cats.forEach((cat, idx) => {
      const s = new Setting(containerEl).setName(cat);
      if (idx > 0) {
        s.addExtraButton(btn => btn
          .setIcon("up-chevron-glyph")
          .setTooltip("Move up")
          .onClick(async () => {
            const arr = [...cats];
            [arr[idx - 1], arr[idx]] = [arr[idx], arr[idx - 1]];
            this.plugin.settings.customCategories = arr;
            await this.plugin.saveSettings();
            this.display();
          }));
      }
      if (idx < cats.length - 1) {
        s.addExtraButton(btn => btn
          .setIcon("down-chevron-glyph")
          .setTooltip("Move down")
          .onClick(async () => {
            const arr = [...cats];
            [arr[idx + 1], arr[idx]] = [arr[idx], arr[idx + 1]];
            this.plugin.settings.customCategories = arr;
            await this.plugin.saveSettings();
            this.display();
          }));
      }
      s.addExtraButton(btn => btn
        .setIcon("trash")
        .setTooltip("Remove category")
        .onClick(async () => {
          this.plugin.settings.customCategories = cats.filter((_, i) => i !== idx);
          await this.plugin.saveSettings();
          this.display();
        }));
    });

    new Setting(containerEl).setName("Daily Note mirroring").setHeading();

    new Setting(containerEl)
      .setName("Mirror \"Mark as made\" to Daily Note")
      .setDesc("Log cooked meals automatically in today's Daily Note.")
      .addToggle(t => t
        .setValue(this.plugin.settings.mirrorToDailyNote)
        .onChange(async (v) => {
          this.plugin.settings.mirrorToDailyNote = v;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Daily notes folder")
      .setDesc("Leave blank to use Obsidian's core Daily Notes folder.")
      .addText(t => t
        .setPlaceholder("20 Dagbok & Logg/Dagbok")
        .setValue(this.plugin.settings.dailyNotesFolder)
        .onChange(async (v) => {
          this.plugin.settings.dailyNotesFolder = v.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Daily note heading")
      .setDesc("Optional heading to insert meals under (e.g. ### Dinner). Appends at bottom if blank.")
      .addText(t => t
        .setPlaceholder("### Dinner")
        .setValue(this.plugin.settings.dailyNoteHeading)
        .onChange(async (v) => {
          this.plugin.settings.dailyNoteHeading = v.trim();
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl).setName("Network & offline").setHeading();

    new Setting(containerEl)
      .setName("Download images locally")
      .setDesc("Save recipe photos inside your vault for offline access (auto-compressed <= 50 KB).")
      .addToggle(t => t
        .setValue(this.plugin.settings.downloadImages)
        .onChange(async (v) => {
          this.plugin.settings.downloadImages = v;
          await this.plugin.saveSettings();
        }));

    new Setting(containerEl)
      .setName("Offline mode")
      .setDesc("Disable all outgoing web requests (URL import and TheMealDB).")
      .addToggle(t => t
        .setValue(this.plugin.settings.offlineMode)
        .onChange(async (v) => {
          this.plugin.settings.offlineMode = v;
          await this.plugin.saveSettings();
        }));
  }
}

module.exports = class RecipeDeckPlugin extends Plugin {
  async onload() {
    this.settings = Object.assign({}, DEFAULT_SETTINGS, await this.loadData());
    if (!this.settings.mealPlan) {
      this.settings.mealPlan = { Mon: [], Tue: [], Wed: [], Thu: [], Fri: [], Sat: [], Sun: [] };
    }
    if (!Array.isArray(this.settings.customCategories)) {
      this.settings.customCategories = [];
    }

    this.registerView(VIEW_TYPE_RECIPEDECK, (leaf) => new RecipeDeckView(leaf, this));

    this.addRibbonIcon("utensils", "Open RecipeDeck", () => this.activateView());

    this.addCommand({
      id: "open-recipedeck",
      name: "Open recipe library",
      callback: () => this.activateView()
    });

    this.addSettingTab(new RecipeDeckSettingTab(this.app, this));
  }

  onunload() {}

  async saveSettings() {
    await this.saveData(this.settings);
  }

  async activateView() {
    const { workspace } = this.app;
    let leaf = workspace.getLeavesOfType(VIEW_TYPE_RECIPEDECK)[0];
    if (!leaf) {
      leaf = workspace.getLeaf("tab");
      await leaf.setViewState({ type: VIEW_TYPE_RECIPEDECK, active: true });
    }
    workspace.revealLeaf(leaf);
  }

  async ensureFolder(folderPath) {
    const parts = folderPath.replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
    let cur = "";
    for (const p of parts) {
      cur = cur ? `${cur}/${p}` : p;
      if (!this.app.vault.getAbstractFileByPath(cur)) {
        await this.app.vault.createFolder(cur);
      }
    }
  }

  async saveUploadedImage(arrayBuffer, origName, baseName) {
    try {
      const folder = (this.settings.imagesFolder || "Attachments/Recipes").replace(/^\/+|\/+$/g, "");
      await this.ensureFolder(folder);
      const { buffer, ext } = await compressImageBuffer(arrayBuffer, 51200, 600);
      const safeBase = sanitizeFileName(baseName);
      let fileName = `${safeBase}.${ext}`;
      let fullPath = `${folder}/${fileName}`;
      let idx = 2;
      while (this.app.vault.getAbstractFileByPath(fullPath)) {
        fileName = `${safeBase}-${idx++}.${ext}`;
        fullPath = `${folder}/${fileName}`;
      }
      await this.app.vault.createBinary(fullPath, buffer);
      return `[[${fileName}]]`;
    } catch (err) {
      new Notice("Image upload failed: " + err.message);
      return "";
    }
  }

  async downloadImage(url, baseName) {
    if (!url || !/^https?:\/\//i.test(url)) return url || "";
    if (!this.settings.downloadImages || this.settings.offlineMode) return url;
    try {
      const res = await requestUrl({ url });
      const folder = this.settings.imagesFolder.replace(/^\/+|\/+$/g, "");
      await this.ensureFolder(folder);
      const { buffer, ext } = await compressImageBuffer(res.arrayBuffer, 51200, 600);
      const fileName = `${sanitizeFileName(baseName)}.${ext}`;
      const fullPath = `${folder}/${fileName}`;
      if (!this.app.vault.getAbstractFileByPath(fullPath)) {
        await this.app.vault.createBinary(fullPath, buffer);
      }
      return `[[${fileName}]]`;
    } catch (_) {
      return url;
    }
  }

  async createRecipeNote(draft) {
    const folder = this.settings.recipesFolder.replace(/^\/+|\/+$/g, "");
    await this.ensureFolder(folder);

    const safeTitle = sanitizeFileName(draft.title);
    let notePath = `${folder}/${safeTitle}.md`;
    let counter = 2;
    while (this.app.vault.getAbstractFileByPath(notePath)) {
      notePath = `${folder}/${safeTitle} (${counter++}).md`;
    }

    const imageField = await this.downloadImage(draft.image, safeTitle);
    const yamlTags = (draft.tags || []).map(t => `  - ${t}`).join("\n");

    const lines = [
      "---",
      "type: recipe",
      `title: "${draft.title.replace(/"/g, '\\"')}"`,
      `image: "${imageField}"`,
      `time: ${Number(draft.time) || 0}`,
      `servings: "${String(draft.servings || "").replace(/"/g, '\\"')}"`,
      `category: "${String(draft.category || "").replace(/"/g, '\\"')}"`,
      `cuisine: "${String(draft.cuisine || "").replace(/"/g, '\\"')}"`,
      `source: "${String(draft.source || "").replace(/"/g, '\\"')}"`,
      "favorite: false",
      "made_count: 0",
      'last_made: ""',
      yamlTags ? `tags:\n${yamlTags}` : "tags: []",
      "---",
      "",
      `# ${draft.title}`,
      "",
      "## Ingredients",
      ...(draft.ingredients && draft.ingredients.length
        ? draft.ingredients.map(i => `- ${i}`)
        : ["- "]),
      "",
      "## Instructions",
      ...(draft.steps && draft.steps.length
        ? draft.steps.map((s, idx) => `${idx + 1}. ${s}`)
        : ["1. "]),
      ""
    ];

    const file = await this.app.vault.create(notePath, lines.join("\n"));
    new Notice(`Created "${draft.title}"!`);
    return file;
  }

  async addToShoppingList(recipeTitle, ingredients, silent = false) {
    const path = this.settings.shoppingListPath.trim() || "Shopping List.md";
    const block = `\n### ${recipeTitle}\n` + ingredients.map(i => `- [ ] ${i}`).join("\n") + "\n";
    let file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      const parent = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "";
      if (parent) await this.ensureFolder(parent);
      file = await this.app.vault.create(path, `# Shopping List\n${block}`);
    } else if (file instanceof TFile) {
      await this.app.vault.append(file, block);
    }
    if (!silent) {
      new Notice(`Added ${ingredients.length} ingredients to ${path}`);
    }
  }

  async cleanCheckedShoppingItems() {
    const path = this.settings.shoppingListPath.trim() || "Shopping List.md";
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!(file instanceof TFile)) {
      new Notice(`Could not find ${path}`);
      return;
    }
    const content = await this.app.vault.read(file);
    const lines = content.split("\n");
    let removedCount = 0;
    const filtered = lines.filter((line) => {
      if (/^\s*[-*]\s*\[[xX]\]\s*/.test(line)) {
        removedCount++;
        return false;
      }
      return true;
    });

    // Drop empty ### Recipe headings that no longer have any unchecked items
    const finalLines = [];
    for (let i = 0; i < filtered.length; i++) {
      if (/^###\s+/.test(filtered[i])) {
        let j = i + 1;
        while (j < filtered.length && filtered[j].trim() === "") j++;
        if (j >= filtered.length || /^#+\s+/.test(filtered[j])) {
          continue;
        }
      }
      finalLines.push(filtered[i]);
    }

    const cleaned = finalLines.join("\n").replace(/\n{3,}/g, "\n\n").trimEnd() + "\n";
    await this.app.vault.modify(file, cleaned);
    new Notice(removedCount > 0
      ? `Removed ${removedCount} checked item(s) from ${path}`
      : "No checked items to clean.");
  }

  async mirrorMadeToDailyNote(recipeTitle) {
    if (!this.settings.mirrorToDailyNote) return;
    try {
      const now = new Date();
      const yyyy = String(now.getFullYear());
      const mm = String(now.getMonth() + 1).padStart(2, "0");
      const dd = String(now.getDate()).padStart(2, "0");

      const coreDaily = this.app.internalPlugins?.plugins?.["daily-notes"]?.instance?.options || {};
      const fmt = (this.settings.dailyNoteFormat || coreDaily.format || "YYYY-MM-DD").trim();
      const formatted = typeof window.moment === "function"
        ? window.moment(now).format(fmt)
        : fmt.replace(/YYYY/g, yyyy).replace(/MM/g, mm).replace(/DD/g, dd);

      const baseName = formatted.split("/").pop();
      const folder = (this.settings.dailyNotesFolder || coreDaily.folder || "").replace(/^\/+|\/+$/g, "");
      const allMd = this.app.vault.getMarkdownFiles();

      let file = null;
      if (folder) {
        const matches = allMd.filter(f => f.basename === baseName && f.path.startsWith(folder + "/"));
        matches.sort((a, b) => b.path.split("/").length - a.path.split("/").length);
        file = matches[0] || null;
      }
      if (!file) {
        file = allMd.find(f => f.basename === baseName) || null;
      }
      if (!file) {
        let targetDir = folder;
        if (folder) {
          const yearPrefix = `${folder}/${yyyy}/`;
          const monthSibling = allMd.find(f => {
            if (!f.path.startsWith(yearPrefix)) return false;
            const rel = f.path.slice(yearPrefix.length);
            const sub = rel.split("/")[0] || "";
            return sub.startsWith(mm + " ") || sub === mm;
          });
          if (monthSibling && monthSibling.parent) {
            targetDir = monthSibling.parent.path;
          }
        }
        const relPath = formatted.includes("/") ? formatted : (targetDir ? `${targetDir}/${baseName}` : baseName);
        const fullPath = relPath.endsWith(".md") ? relPath : `${relPath}.md`;
        const parentDir = fullPath.includes("/") ? fullPath.slice(0, fullPath.lastIndexOf("/")) : "";
        if (parentDir) await this.ensureFolder(parentDir);
        file = await this.app.vault.create(fullPath, `# ${baseName}\n\n`);
      }

      const entry = `- 🍽️ [[${recipeTitle}]]`;
      const content = await this.app.vault.read(file);
      const updated = insertUnderHeading(content, this.settings.dailyNoteHeading || "", entry);
      await this.app.vault.modify(file, updated);
    } catch (err) {
      console.error("RecipeDeck: Could not mirror to Daily Note:", err);
    }
  }
};