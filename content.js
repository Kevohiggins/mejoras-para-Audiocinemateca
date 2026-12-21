(() => {
  const PREFIX = "p:";
  const pageKey = `${location.pathname}${location.search}`;
  const lastSave = new WeakMap();
  const pendingResume = new WeakSet();
  const resumedAudios = new WeakSet();
  const savedMarks = new Map();
  let autoplayEnabled = true;
  let sleepTimer = null;
  let sleepAtEnd = false;
  let setSleepStatus = () => {};

  const prefsReady = new Promise((resolve) =>
    chrome.storage.sync.get("autoplay", (res) => {
      autoplayEnabled = res?.autoplay !== false;
      resolve(autoplayEnabled);
    })
  );

  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area === "sync" && changes.autoplay) {
      autoplayEnabled = changes.autoplay.newValue !== false;
      const cb = document.getElementById("mca-autoplay");
      if (cb) cb.checked = autoplayEnabled;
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
    new Promise((resolve) =>
      chrome.storage.sync.get(null, (all) => {
        const items = Object.entries(all || {})
          .filter(([k]) => k.startsWith(PREFIX))
          .map(([, v]) => v);
        resolve(items.sort((a, b) => b.ts - a.ts));
      })
    );

  const saveProgress = (audio) => {
    if (!audio?.id || pendingResume.has(audio) || !Number.isFinite(audio.duration) || audio.duration < 10) return;
    const key = `${PREFIX}${pageKey}#${audio.id}`;

    if (audio.currentTime >= audio.duration - 15 || audio.currentTime < 5) {
      chrome.storage.sync.remove(key);
      return;
    }

    const data = {
      [key]: {
        url: pageKey,
        id: audio.id,
        title: document.title.replace(/\s*\|\s*Audiocinemateca$/i, ""),
        time: Math.floor(audio.currentTime),
        duration: Math.floor(audio.duration),
        ts: Date.now(),
      },
    };

    chrome.storage.sync.set(data, () => {
      if (!chrome.runtime.lastError) return;
      getProgressList().then((items) => {
        const oldest = items.slice(-10).map((x) => `${PREFIX}${x.url}#${x.id}`);
        if (oldest.length) {
          chrome.storage.sync.remove(oldest, () => chrome.storage.sync.set(data));
        }
      });
    });
  };

  // --- Atajos de teclado (solo con foco dentro de un reproductor) ---
  const audios = Array.from(document.querySelectorAll("audio"));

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
      const step = e.ctrlKey ? 30 : e.shiftKey ? 60 : 10;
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
      audio.currentTime = Math.max(0, audio.currentTime - (e.shiftKey ? 60 : 10));
    } else if (key === "l") {
      e.preventDefault();
      audio.currentTime = Math.min(
        audio.duration || Infinity,
        audio.currentTime + (e.shiftKey ? 60 : 10)
      );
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

  document.addEventListener(
    "play",
    (e) => {
      if (!(e.target instanceof HTMLAudioElement)) return;
      for (const a of audios) {
        if (a !== e.target && !a.paused) a.pause();
      }
      resumeAudio(e.target, false);
    },
    true
  );

  document.addEventListener(
    "timeupdate",
    (e) => {
      const audio = e.target;
      if (!(audio instanceof HTMLAudioElement)) return;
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
      saveProgress(audio);

      if (sleepAtEnd) {
        sleepAtEnd = false;
        const sel = document.getElementById("mca-sleep");
        if (sel) sel.value = "";
        setSleepStatus("", "Temporizador finalizado al terminar el audio.");
        return;
      }

      if (!autoplayEnabled) return;

      jumpToAudio(audio, 1);
    },
    true
  );

  window.addEventListener("pagehide", () => {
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
      chrome.storage.sync.set({ autoplay: autoplayEnabled });
    });
    autoLabel.append(autoCheck, " Reproducción automática");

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

    bar.append(autoLabel, " ", sleepLabel, sleepSelect, sleepInfo, sleepNotice);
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
      if (!items.length) return;

      const section = document.createElement("nav");
      section.className = "block block-menu";
      section.setAttribute("aria-label", "Continuar viendo");
      const heading = document.createElement("h2");
      heading.textContent = "Continuar viendo";
      const notice = document.createElement("p");
      notice.setAttribute("role", "status");
      const list = document.createElement("ul");
      const actions = document.createElement("div");
      let expanded = false;
      let current = items;

      const render = () => {
        list.textContent = "";
        actions.textContent = "";
        notice.textContent = "";
        if (!current.length) {
          section.remove();
          return;
        }
        if (current.length >= 450) {
          notice.textContent = `Tenés ${current.length} marcas guardadas (cerca del límite de 512). Te recomendamos quitar algunos títulos o limpiar el historial.`;
        }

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
            chrome.storage.sync.remove(keys, () => {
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
          actions.appendChild(toggle);
        }

        const clear = document.createElement("button");
        clear.type = "button";
        clear.textContent = "Limpiar historial";
        clear.addEventListener("click", () => {
          const keys = current.map((x) => `${PREFIX}${x.url}#${x.id}`);
          chrome.storage.sync.remove(keys, () => {
            current = [];
            render();
          });
        });
        actions.append(" ", clear);
      };

      render();
      section.append(heading, notice, list, actions);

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
})();
