(() => {
  const PREFIX = "p:";
  const store = chrome.storage.local;
  const pageKey = `${location.pathname}${location.search}`;
  const lastSave = new WeakMap();
  const pendingResume = new WeakSet();
  const resumedAudios = new WeakSet();
  const savedMarks = new Map();
  const silenceState = new WeakMap();
  const SILENCE_THRESHOLD = 0.005;
  let autoplayEnabled = true;
  let skipSilenceEnabled = false;
  let savedVolume = null;
  let volumeSaveTimer = null;
  let sleepTimer = null;
  let sleepAtEnd = false;
  let setSleepStatus = () => {};

  const clampVolume = (v) => Math.min(1, Math.max(0, Math.round(v * 100) / 100));

  const applyVolume = (vol, sourceAudio = null) => {
    for (const a of document.querySelectorAll("audio")) {
      if (a !== sourceAudio && Math.abs(a.volume - vol) > 0.001) {
        a.volume = vol;
      }
    }
  };

  const prefsReady = new Promise((resolve) =>
    store.get(null, (local) => {
      if (typeof local?.volume === "number" && Number.isFinite(local.volume)) {
        savedVolume = clampVolume(local.volume);
      }
      if (local?.migratedFromSync || !chrome.storage.sync) {
        autoplayEnabled = local?.autoplay !== false;
        skipSilenceEnabled = local?.skipSilence === true;
        resolve(autoplayEnabled);
        return;
      }
      chrome.storage.sync.get(null, (syncAll) => {
        const patch = { migratedFromSync: true };
        for (const [k, v] of Object.entries(syncAll || {})) {
          if ((k.startsWith(PREFIX) || k === "autoplay") && !(k in (local || {}))) {
            patch[k] = v;
          }
        }
        autoplayEnabled = ("autoplay" in patch ? patch.autoplay : local?.autoplay) !== false;
        skipSilenceEnabled = local?.skipSilence === true;
        store.set(patch, () => resolve(autoplayEnabled));
      });
    })
  );

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.autoplay) {
      autoplayEnabled = changes.autoplay.newValue !== false;
      const cb = document.getElementById("mca-autoplay");
      if (cb) cb.checked = autoplayEnabled;
    }
    if (changes.skipSilence) {
      skipSilenceEnabled = changes.skipSilence.newValue === true;
      const cb = document.getElementById("mca-skip-silence");
      if (cb) cb.checked = skipSilenceEnabled;
    }
    if (changes.volume && typeof changes.volume.newValue === "number" && Number.isFinite(changes.volume.newValue)) {
      savedVolume = clampVolume(changes.volume.newValue);
      applyVolume(savedVolume);
    }
  });

  const fmtTime = (s) => {
    const t = Math.max(0, Math.floor(s));
    const h = Math.floor(t / 3600);
    const m = Math.floor((t % 3600) / 60);
    const sec = String(t % 60).padStart(2, "0");
    return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${sec}` : `${m}:${sec}`;
  };

  const getSectionForAudio = (audio) => {
    if (!audio?.id) return null;
    const btn = document.querySelector(
      `section[aria-label="Reproductor de audio"] button[onclick*="getElementById('${audio.id}')"]`
    );
    return (
      btn?.closest('section[aria-label="Reproductor de audio"]') ||
      audio.parentElement?.querySelector('section[aria-label="Reproductor de audio"]') ||
      null
    );
  };

  const getFocusedAudio = (target) => {
    const section = target?.closest?.('section[aria-label="Reproductor de audio"]');
    if (!section) return null;

    const btn = section.querySelector("button[onclick]");
    const id = btn?.getAttribute("onclick")?.match(/getElementById\('([^']+)'\)/)?.[1];
    if (id) return document.getElementById(id);

    return section.parentElement?.querySelector("audio") || null;
  };

  const getProgressList = () =>
    prefsReady.then(
      () =>
        new Promise((resolve) =>
          store.get(null, (all) => {
            const items = Object.entries(all || {})
              .filter(([k]) => k.startsWith(PREFIX))
              .map(([, v]) => v);
            resolve(items.sort((a, b) => b.ts - a.ts));
          })
        )
    );

  const saveProgress = (audio, finished = false) => {
    if (!audio?.id || pendingResume.has(audio) || !Number.isFinite(audio.duration) || audio.duration < 10) return;
    const key = `${PREFIX}${pageKey}#${audio.id}`;

    if (finished || audio.currentTime >= audio.duration - 15) {
      if (audios[audios.length - 1] === audio) {
        const pagePrefix = `${PREFIX}${pageKey}#`;
        savedMarks.clear();
        store.get(null, (all) => {
          const keys = Object.keys(all || {}).filter((k) => k.startsWith(pagePrefix));
          if (keys.length) store.remove(keys);
        });
      } else {
        savedMarks.delete(audio.id);
        store.remove(key);
      }
      return;
    }

    if (audio.currentTime < 5) {
      savedMarks.delete(audio.id);
      store.remove(key);
      return;
    }

    store.set({
      [key]: {
        url: pageKey,
        id: audio.id,
        title: document.title.replace(/\s*\|\s*Audiocinemateca$/i, ""),
        time: Math.floor(audio.currentTime),
        duration: Math.floor(audio.duration),
        ts: Date.now(),
      },
    });
  };

  // --- Atajos de teclado (solo con foco dentro de un reproductor) ---
  const audios = Array.from(document.querySelectorAll("audio"));
  prefsReady.then(() => {
    if (savedVolume !== null) applyVolume(savedVolume);
  });

  const resumeAudio = (audio, forceLoad = true) => {
    if (!audio?.id || resumedAudios.has(audio)) return;
    const saved = savedMarks.get(audio.id);
    if (!saved || saved.time <= 0) return;
    resumedAudios.add(audio);

    const applySeek = () => {
      pendingResume.delete(audio);
      if (saved.time > 0 && saved.time < (audio.duration || Infinity) - 5) {
        audio.currentTime = saved.time;
      }
    };

    if (audio.readyState >= 1) {
      applySeek();
    } else {
      pendingResume.add(audio);
      audio.addEventListener("loadedmetadata", applySeek, { once: true });
      if (forceLoad) {
        audio.preload = "metadata";
        audio.load();
      }
    }
  };

  const jumpToAudio = (current, delta) => {
    const idx = audios.indexOf(current);
    const target = idx >= 0 ? audios[idx + delta] : null;
    if (!target) return;
    if (!current.paused) current.pause();
    const section = getSectionForAudio(target);
    const focusTarget = section?.querySelector("button");
    focusTarget?.scrollIntoView({ block: "center" });
    focusTarget?.focus();
    resumeAudio(target, true);
    target.play().catch(() => {});
  };

  document.addEventListener("keydown", (e) => {
    if (e.altKey || e.metaKey || (e.ctrlKey && e.shiftKey)) return;

    const audio = getFocusedAudio(e.target);
    if (!audio) return;

    const key = e.key.toLowerCase();

    if (key === "arrowleft" || key === "arrowright") {
      const step = e.ctrlKey ? 30 : e.shiftKey ? 60 : 5;
      e.preventDefault();
      audio.currentTime =
        key === "arrowleft"
          ? Math.max(0, audio.currentTime - step)
          : Math.min(audio.duration || Infinity, audio.currentTime + step);
      return;
    }

    if (e.ctrlKey) return;

    if (e.shiftKey && (key === "n" || key === "p")) {
      e.preventDefault();
      jumpToAudio(audio, key === "n" ? 1 : -1);
    } else if (e.code === "Space" || key === "k") {
      e.preventDefault();
      audio.paused ? audio.play() : audio.pause();
    } else if (key === "j") {
      e.preventDefault();
      audio.currentTime = Math.max(0, audio.currentTime - 10);
    } else if (key === "l") {
      e.preventDefault();
      audio.currentTime = Math.min(audio.duration || Infinity, audio.currentTime + 10);
    } else if (key === "arrowup") {
      e.preventDefault();
      audio.volume = Math.min(1, Math.round((audio.volume + 0.05) * 100) / 100);
    } else if (key === "arrowdown") {
      e.preventDefault();
      audio.volume = Math.max(0, Math.round((audio.volume - 0.05) * 100) / 100);
    } else if (key === "m") {
      audio.muted = !audio.muted;
    } else if (/^[0-9]$/.test(key) && Number.isFinite(audio.duration)) {
      e.preventDefault();
      audio.currentTime = (Number(key) / 10) * audio.duration;
    }
  });

  // --- Guardado de progreso + un solo reproductor a la vez + reproducción automática ---

  const getSilenceEntry = (audio) => {
    let entry = silenceState.get(audio);
    if (!entry) {
      entry = { startScanned: false, endScanned: false, totalSize: null, endAt: null, endTriggered: false };
      silenceState.set(audio, entry);
    }
    return entry;
  };

  const parseTotalSize = (res) => {
    const cr = res.headers.get("content-range");
    const m = cr && cr.match(/\/(\d+)$/);
    return m ? Number(m[1]) : null;
  };

  const decodeRange = async (audio, rangeHeader, entry) => {
    const src = audio.currentSrc || audio.src;
    if (!src) return null;
    if (new URL(src, location.href).origin !== location.origin) return null;
    const res = await fetch(src, { headers: { Range: rangeHeader } });
    if (res.status !== 206) {
      console.warn(`[mca] Range ${rangeHeader} respondió ${res.status}`);
      return null;
    }
    const total = parseTotalSize(res);
    if (entry && total) entry.totalSize = total;
    const buf = await res.arrayBuffer();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return null;
    const ctx = new AudioCtx();
    try {
      return await ctx.decodeAudioData(buf);
    } finally {
      ctx.close().catch(() => {});
    }
  };

  const getTotalSize = async (audio, entry) => {
    if (entry.totalSize) return entry.totalSize;
    const src = audio.currentSrc || audio.src;
    if (!src || new URL(src, location.href).origin !== location.origin) return null;
    const res = await fetch(src, { headers: { Range: "bytes=0-0" } });
    const total = parseTotalSize(res);
    if (total) entry.totalSize = total;
    return total;
  };

  const isWindowSilent = (decoded, startSample, endSample) => {
    const channels = decoded.numberOfChannels;
    for (let c = 0; c < channels; c++) {
      const data = decoded.getChannelData(c);
      let sum = 0;
      let count = 0;
      for (let i = startSample; i < endSample; i += 8) {
        const v = data[i];
        sum += v * v;
        count++;
      }
      if (count > 0 && Math.sqrt(sum / count) > SILENCE_THRESHOLD) return false;
    }
    return true;
  };

  const scanStartSilence = async (audio) => {
    const entry = getSilenceEntry(audio);
    if (entry.startScanned || !skipSilenceEnabled || pendingResume.has(audio) || audio.currentTime >= 12) return;
    if (!(audio.currentSrc || audio.src)) return;
    entry.startScanned = true;
    try {
      const decoded = await decodeRange(audio, "bytes=0-262143", entry);
      if (!decoded || !skipSilenceEnabled || audio.paused) return;
      const win = Math.max(1, Math.floor(decoded.sampleRate * 0.05));
      for (let i = 0; i < decoded.length; i += win) {
        const end = Math.min(decoded.length, i + win);
        if (!isWindowSilent(decoded, i, end)) {
          const startSec = i / decoded.sampleRate;
          if (startSec > 0.5 && startSec <= 15 && audio.currentTime < startSec - 0.3) {
            audio.currentTime = startSec;
          }
          break;
        }
      }
    } catch (err) {
      console.warn("[mca] Error al escanear silencio inicial:", err);
    }
  };

  const scanEndSilence = async (audio) => {
    const entry = getSilenceEntry(audio);
    if (entry.endScanned || !skipSilenceEnabled || !Number.isFinite(audio.duration) || audio.duration <= 30) return;
    if (audio.duration - audio.currentTime > 180) return;
    if (!(audio.currentSrc || audio.src)) return;
    entry.endScanned = true;
    try {
      const total = await getTotalSize(audio, entry);
      if (!total) return;
      const startByte = Math.max(0, total - 3145728);
      const decoded = await decodeRange(audio, `bytes=${startByte}-${total - 1}`, entry);
      if (!decoded) return;
      const win = Math.max(1, Math.floor(decoded.sampleRate * 0.05));
      let lastSound = decoded.length;
      for (let i = decoded.length - win; i >= 0; i -= win) {
        if (!isWindowSilent(decoded, i, Math.min(decoded.length, i + win))) {
          lastSound = Math.min(decoded.length, i + win);
          break;
        }
        lastSound = i;
      }
      const tailSilence = (decoded.length - lastSound) / decoded.sampleRate;
      if (tailSilence >= 5) {
        entry.endAt = audio.duration - tailSilence + 0.5;
        if (skipSilenceEnabled && !entry.endTriggered && !audio.paused && audio.currentTime >= entry.endAt) {
          entry.endTriggered = true;
          handleAudioFinished(audio, true);
        }
      }
    } catch (err) {
      console.warn("[mca] Error al escanear silencio final:", err);
    }
  };

  const handleAudioFinished = (audio, finished = false) => {
    const entry = silenceState.get(audio);
    if (!audio.paused) audio.pause();
    audio.currentTime = 0;
    if (entry) entry.endTriggered = false;
    saveProgress(audio, finished);

    if (sleepAtEnd) {
      sleepAtEnd = false;
      const sel = document.getElementById("mca-sleep");
      if (sel) sel.value = "";
      setSleepStatus("", "Temporizador finalizado al terminar el audio.");
      return;
    }

    if (!autoplayEnabled || audios.indexOf(audio) >= audios.length - 1) {
      return;
    }

    jumpToAudio(audio, 1);
  };

  document.addEventListener(
    "play",
    (e) => {
      if (!(e.target instanceof HTMLAudioElement)) return;
      if (savedVolume !== null && Math.abs(e.target.volume - savedVolume) > 0.001) {
        e.target.volume = savedVolume;
      }
      for (const a of audios) {
        if (a !== e.target && !a.paused) a.pause();
      }
      resumeAudio(e.target, false);
      if (skipSilenceEnabled) {
        scanStartSilence(e.target);
        scanEndSilence(e.target);
      }
    },
    true
  );

  document.addEventListener(
    "volumechange",
    (e) => {
      if (!(e.target instanceof HTMLAudioElement)) return;
      const vol = clampVolume(e.target.volume);
      if (savedVolume !== null && Math.abs(vol - savedVolume) < 0.001) return;
      savedVolume = vol;
      applyVolume(savedVolume, e.target);
      clearTimeout(volumeSaveTimer);
      volumeSaveTimer = setTimeout(() => {
        volumeSaveTimer = null;
        store.set({ volume: savedVolume });
      }, 150);
    },
    true
  );

  document.addEventListener(
    "timeupdate",
    (e) => {
      const audio = e.target;
      if (!(audio instanceof HTMLAudioElement)) return;
      if (skipSilenceEnabled) {
        const entry = getSilenceEntry(audio);
        if (!entry.endScanned) scanEndSilence(audio);
        if (entry.endAt && !entry.endTriggered && audio.currentTime >= entry.endAt) {
          entry.endTriggered = true;
          handleAudioFinished(audio, true);
          return;
        }
      }
      const now = Date.now();
      if (now - (lastSave.get(audio) || 0) < 5000) return;
      lastSave.set(audio, now);
      saveProgress(audio);
    },
    true
  );

  document.addEventListener(
    "pause",
    (e) => {
      if (e.target instanceof HTMLAudioElement) saveProgress(e.target);
    },
    true
  );

  document.addEventListener(
    "ended",
    (e) => {
      const audio = e.target;
      if (!(audio instanceof HTMLAudioElement)) return;
      handleAudioFinished(audio, true);
    },
    true
  );

  window.addEventListener("pagehide", () => {
    if (volumeSaveTimer) {
      clearTimeout(volumeSaveTimer);
      volumeSaveTimer = null;
      if (savedVolume !== null) store.set({ volume: savedVolume });
    }
    const active = audios.find((a) => !a.paused);
    if (active) saveProgress(active);
  });

  // --- Opciones de reproducción (autoplay + temporizador) y auto-retomar ---
  if (audios.length) {
    const bar = document.createElement("section");
    bar.setAttribute("aria-label", "Opciones de reproducción");

    const autoLabel = document.createElement("label");
    const autoCheck = document.createElement("input");
    autoCheck.type = "checkbox";
    autoCheck.id = "mca-autoplay";
    autoCheck.checked = autoplayEnabled;
    autoCheck.addEventListener("change", () => {
      autoplayEnabled = autoCheck.checked;
      store.set({ autoplay: autoplayEnabled });
    });
    autoLabel.append(autoCheck, " Reproducción automática");

    const skipLabel = document.createElement("label");
    const skipCheck = document.createElement("input");
    skipCheck.type = "checkbox";
    skipCheck.id = "mca-skip-silence";
    skipCheck.checked = skipSilenceEnabled;
    skipCheck.addEventListener("change", () => {
      skipSilenceEnabled = skipCheck.checked;
      store.set({ skipSilence: skipSilenceEnabled });
      if (skipSilenceEnabled) {
        const active = audios.find((a) => !a.paused);
        if (active) scanEndSilence(active);
      }
    });
    skipLabel.append(skipCheck, " Omitir silencios");

    const sleepLabel = document.createElement("label");
    sleepLabel.htmlFor = "mca-sleep";
    sleepLabel.textContent = " Temporizador ";

    const sleepSelect = document.createElement("select");
    sleepSelect.id = "mca-sleep";
    for (const [val, text] of [
      ["", "Desactivado"],
      ["15", "15 minutos"],
      ["30", "30 minutos"],
      ["45", "45 minutos"],
      ["60", "1 hora"],
      ["90", "1 hora y 30 min"],
      ["end", "Al terminar este audio"],
    ]) {
      const opt = document.createElement("option");
      opt.value = val;
      opt.textContent = text;
      sleepSelect.appendChild(opt);
    }

    const sleepInfo = document.createElement("span");
    const sleepNotice = document.createElement("span");
    sleepNotice.setAttribute("role", "status");

    setSleepStatus = (info, announce) => {
      sleepInfo.textContent = info ? ` ${info}` : "";
      sleepNotice.textContent = announce ? ` ${announce}` : "";
    };

    sleepSelect.addEventListener("change", () => {
      if (sleepTimer) {
        clearTimeout(sleepTimer);
        sleepTimer = null;
      }
      sleepAtEnd = false;

      const val = sleepSelect.value;
      if (!val) {
        setSleepStatus("", "Temporizador desactivado.");
        return;
      }
      if (val === "end") {
        sleepAtEnd = true;
        setSleepStatus("Se detiene al terminar este audio.", "Temporizador activado: al terminar este audio.");
        return;
      }

      const mins = Number(val);
      const endTime = new Date(Date.now() + mins * 60000);
      const hh = String(endTime.getHours()).padStart(2, "0");
      const mm = String(endTime.getMinutes()).padStart(2, "0");
      setSleepStatus(`Se pausa a las ${hh}:${mm}.`, `Temporizador activado: ${mins} minutos.`);
      sleepTimer = setTimeout(() => {
        sleepTimer = null;
        for (const a of audios) {
          if (!a.paused) a.pause();
        }
        sleepSelect.value = "";
        setSleepStatus("", "Temporizador finalizado: reproducción pausada.");
      }, mins * 60000);
    });

    bar.append(autoLabel, " ", skipLabel, " ", sleepLabel, sleepSelect, sleepInfo, sleepNotice);
    const h2 = Array.from(document.querySelectorAll("h2")).find((el) =>
      /reproducci[oó]n y descarga/i.test(el.textContent || "")
    );
    const heading = h2 || document.querySelector("#main h1, main h1, h1");
    if (heading) {
      heading.after(bar);
    } else {
      const main = document.querySelector("#main, main, [role='main']");
      (main || document.body).prepend(bar);
    }

    Promise.all([prefsReady, getProgressList()]).then(([, items]) => {
      autoCheck.checked = autoplayEnabled;
      skipCheck.checked = skipSilenceEnabled;
      for (const item of items) {
        if (item.url === pageKey) savedMarks.set(item.id, item);
      }
      const latest = items.find((item) => item.url === pageKey);
      if (!latest) return;

      const audio = document.getElementById(latest.id);
      if (!audio) return;

      const section = getSectionForAudio(audio);
      const playBtn = section?.querySelector("button");
      playBtn?.scrollIntoView({ block: "center" });
      playBtn?.focus();

      resumeAudio(audio, true);
      if (autoplayEnabled) audio.play().catch(() => {});
    });
  }

  // --- Sección "Continuar viendo" en el inicio ---
  if (location.pathname === "/") {
    getProgressList().then((items) => {
      const section = document.createElement("nav");
      section.className = "block block-menu";
      section.setAttribute("aria-label", "Continuar viendo");
      const heading = document.createElement("h2");
      heading.textContent = "Continuar viendo";
      const notice = document.createElement("p");
      notice.setAttribute("role", "status");
      const list = document.createElement("ul");
      const actions = document.createElement("div");

      const fileInput = document.createElement("input");
      fileInput.type = "file";
      fileInput.accept = ".json,application/json";
      fileInput.hidden = true;

      let expanded = false;
      let current = items;

      const isValidItem = (x) =>
        x &&
        typeof x.url === "string" &&
        x.url.startsWith("/") &&
        typeof x.id === "string" &&
        x.id.length > 0 &&
        typeof x.title === "string" &&
        Number.isFinite(x.time) &&
        x.time >= 0 &&
        Number.isFinite(x.duration) &&
        x.duration > 0 &&
        Number.isFinite(x.ts);

      const render = (statusMsg = "") => {
        list.textContent = "";
        actions.textContent = "";
        notice.textContent = statusMsg;

        const seen = new Set();
        const latestPerTitle = [];
        for (const x of current) {
          if (seen.has(x.url)) continue;
          seen.add(x.url);
          latestPerTitle.push(x);
        }

        const visible = expanded ? latestPerTitle : latestPerTitle.slice(0, 5);
        for (const item of visible) {
          const li = document.createElement("li");
          const a = document.createElement("a");
          a.href = item.url;
          const ep = item.id.startsWith("reproductor")
            ? ` (${item.id.replace("reproductor", "")})`
            : "";
          a.textContent = `${item.title}${ep} — ${fmtTime(item.time)} / ${fmtTime(item.duration)}`;

          const rm = document.createElement("button");
          rm.type = "button";
          rm.textContent = "Quitar";
          rm.setAttribute("aria-label", `Quitar ${item.title} de continuar viendo`);
          rm.addEventListener("click", () => {
            const keys = current
              .filter((x) => x.url === item.url)
              .map((x) => `${PREFIX}${x.url}#${x.id}`);
            store.remove(keys, () => {
              current = current.filter((x) => x.url !== item.url);
              render();
            });
          });

          li.append(a, " ", rm);
          list.appendChild(li);
        }

        if (latestPerTitle.length > 5) {
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.textContent = expanded
            ? "Mostrar menos"
            : `Ver todos (${latestPerTitle.length})`;
          toggle.addEventListener("click", () => {
            expanded = !expanded;
            render();
          });
          actions.append(toggle, " ");
        }

        if (current.length) {
          const exp = document.createElement("button");
          exp.type = "button";
          exp.textContent = "Exportar historial";
          exp.addEventListener("click", () => {
            const blob = new Blob(
              [JSON.stringify({ version: 1, items: current }, null, 2)],
              { type: "application/json" }
            );
            const url = URL.createObjectURL(blob);
            const link = document.createElement("a");
            link.href = url;
            link.download = "audiocinemateca-historial.json";
            link.click();
            setTimeout(() => URL.revokeObjectURL(url), 1000);
            notice.textContent = "Historial exportado.";
          });
          actions.append(exp, " ");
        }

        const imp = document.createElement("button");
        imp.type = "button";
        imp.textContent = "Importar historial";
        imp.addEventListener("click", () => fileInput.click());
        actions.append(imp);

        if (current.length) {
          const clear = document.createElement("button");
          clear.type = "button";
          clear.textContent = "Limpiar historial";
          clear.addEventListener("click", () => {
            const keys = current.map((x) => `${PREFIX}${x.url}#${x.id}`);
            store.remove(keys, () => {
              current = [];
              render("Historial limpiado.");
            });
          });
          actions.append(" ", clear);
        }
      };

      fileInput.addEventListener("change", async () => {
        const file = fileInput.files?.[0];
        fileInput.value = "";
        if (!file) return;
        try {
          const parsed = JSON.parse(await file.text());
          const raw = Array.isArray(parsed) ? parsed : parsed?.items;
          if (!Array.isArray(raw)) throw new Error("invalid");

          const existing = new Map(current.map((x) => [`${PREFIX}${x.url}#${x.id}`, x]));
          const patch = {};
          let imported = 0;

          for (const item of raw) {
            if (!isValidItem(item)) continue;
            const key = `${PREFIX}${item.url}#${item.id}`;
            const prev = existing.get(key);
            if (!prev || item.ts > prev.ts) {
              patch[key] = item;
              existing.set(key, item);
              imported++;
            }
          }

          if (!imported) {
            notice.textContent = "No había marcas nuevas para importar.";
            return;
          }

          store.set(patch, () => {
            current = Array.from(existing.values()).sort((a, b) => b.ts - a.ts);
            render(`Se importaron ${imported} marcas.`);
          });
        } catch {
          notice.textContent = "El archivo no es un historial válido.";
        }
      });

      render();
      section.append(heading, notice, list, actions, fileInput);

      const corto = document.getElementById("block-menu-menu-cortometrajes");
      const featured = document.querySelector(".region.region-featured");
      if (corto) {
        corto.after(section);
      } else if (featured) {
        featured.appendChild(section);
      } else {
        const main = document.querySelector("main, [role='main']");
        if (main) main.prepend(section);
        else document.body.prepend(section);
      }
    });
  }

  // --- Inicio de sesión automático ---
  const AUTO_LOGIN_KEY = "autoLogin";
  const LOGIN_ATTEMPT_KEY = "mca:autoLoginAt";
  const MANUAL_LOGOUT_KEY = "mca:manualLogout";

  const loginForm = document.querySelector("#user-login-form, #user-login");
  if (loginForm) {
    const nameInput = loginForm.querySelector('input[name="name"]');
    const passInput = loginForm.querySelector('input[name="pass"]');
    const submitBtn = loginForm.querySelector('input[type="submit"], button[type="submit"]');

    if (nameInput && passInput) {
      const wrap = document.createElement("div");
      const label = document.createElement("label");
      const check = document.createElement("input");
      check.type = "checkbox";
      check.id = "mca-autologin";
      label.append(check, " Recordar cuenta e iniciar sesión automáticamente");

      const forgetBtn = document.createElement("button");
      forgetBtn.type = "button";
      forgetBtn.textContent = "Olvidar cuenta";
      forgetBtn.hidden = true;

      const status = document.createElement("span");
      status.setAttribute("role", "status");

      wrap.append(label, " ", forgetBtn, " ", status);
      if (submitBtn?.parentElement) {
        submitBtn.parentElement.before(wrap);
      } else {
        loginForm.appendChild(wrap);
      }

      const submitForm = () => {
        if (submitBtn && typeof loginForm.requestSubmit === "function") {
          loginForm.requestSubmit(submitBtn);
        } else if (submitBtn) {
          submitBtn.click();
        } else {
          loginForm.submit();
        }
      };

      let submitting = false;

      forgetBtn.addEventListener("click", () => {
        store.remove(AUTO_LOGIN_KEY, () => {
          check.checked = false;
          forgetBtn.hidden = true;
          nameInput.value = "";
          passInput.value = "";
          sessionStorage.removeItem(LOGIN_ATTEMPT_KEY);
          status.textContent = "Cuenta olvidada.";
        });
      });

      loginForm.addEventListener("submit", (e) => {
        if (submitting) return;
        sessionStorage.removeItem(MANUAL_LOGOUT_KEY);
        const name = nameInput.value.trim();
        const pass = passInput.value;

        e.preventDefault();
        submitting = true;
        const done = () => submitForm();

        if (check.checked && name && pass) {
          sessionStorage.removeItem(LOGIN_ATTEMPT_KEY);
          store.set({ [AUTO_LOGIN_KEY]: { name, pass } }, done);
        } else {
          store.remove(AUTO_LOGIN_KEY, done);
        }
      });

      store.get(AUTO_LOGIN_KEY, (data) => {
        const creds = data?.[AUTO_LOGIN_KEY];
        if (!creds?.name || !creds?.pass) return;

        check.checked = true;
        forgetBtn.hidden = false;

        const hasError = Boolean(document.querySelector(".messages.error, .messages--error"));
        const lastAttempt = Number(sessionStorage.getItem(LOGIN_ATTEMPT_KEY) || 0);
        const recentAttempt = Date.now() - lastAttempt < 15000;
        const manualLogout = sessionStorage.getItem(MANUAL_LOGOUT_KEY) === "1";

        if (manualLogout) return;
        if (hasError || recentAttempt) {
          status.textContent = "No se pudo iniciar sesión automáticamente. Revisá tus datos.";
          return;
        }

        nameInput.value = creds.name;
        passInput.value = creds.pass;
        sessionStorage.setItem(LOGIN_ATTEMPT_KEY, String(Date.now()));
        submitting = true;
        submitForm();
      });
    }
  } else {
    sessionStorage.removeItem(LOGIN_ATTEMPT_KEY);
    const logoutLink = document.querySelector('a[href*="logout"]');
    if (logoutLink) {
      logoutLink.addEventListener("click", () => {
        sessionStorage.setItem(MANUAL_LOGOUT_KEY, "1");
      });

      store.get(AUTO_LOGIN_KEY, (data) => {
        const creds = data?.[AUTO_LOGIN_KEY];
        if (!creds?.name || !creds?.pass) return;

        const forgetBtn = document.createElement("button");
        forgetBtn.type = "button";
        forgetBtn.textContent = "Olvidar cuenta guardada";
        forgetBtn.addEventListener("click", () => {
          store.remove(AUTO_LOGIN_KEY, () => {
            forgetBtn.remove();
          });
        });
        logoutLink.after(" ", forgetBtn);
      });
    }
  }
})();
