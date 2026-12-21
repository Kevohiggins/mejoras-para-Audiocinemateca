(() => {
  const PREFIX = "p:";
  const pageKey = `${location.pathname}${location.search}`;
  const lastSave = new WeakMap();
  const pendingResume = new WeakSet();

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
  document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.altKey || e.metaKey) return;

    const audio = getFocusedAudio(e.target);
    if (!audio) return;

    const key = e.key.toLowerCase();
    const step = e.shiftKey ? 30 : 10;

    if (e.code === "Space" || key === "k") {
      e.preventDefault();
      audio.paused ? audio.play() : audio.pause();
    } else if (key === "arrowleft" || key === "j") {
      e.preventDefault();
      audio.currentTime = Math.max(0, audio.currentTime - step);
    } else if (key === "arrowright" || key === "l") {
      e.preventDefault();
      audio.currentTime = Math.min(
        audio.duration || Infinity,
        audio.currentTime + step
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
  const audios = Array.from(document.querySelectorAll("audio"));

  document.addEventListener(
    "play",
    (e) => {
      if (!(e.target instanceof HTMLAudioElement)) return;
      for (const a of audios) {
        if (a !== e.target && !a.paused) a.pause();
      }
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

      const idx = audios.indexOf(audio);
      const next = idx >= 0 ? audios[idx + 1] : null;
      if (!next) return;

      const section = getSectionForAudio(next);
      const focusTarget = section?.querySelector("button");
      focusTarget?.scrollIntoView({ block: "center" });
      focusTarget?.focus();
      next.play().catch(() => {});
    },
    true
  );

  window.addEventListener("pagehide", () => {
    const active = audios.find((a) => !a.paused);
    if (active) saveProgress(active);
  });

  // --- Auto-retomar en la página de la peli/serie ---
  if (audios.length) {
    getProgressList().then((items) => {
      const latest = items.find((item) => item.url === pageKey);
      if (!latest) return;

      const audio = document.getElementById(latest.id);
      if (!audio) return;

      const section = getSectionForAudio(audio);
      const playBtn = section?.querySelector("button");
      playBtn?.scrollIntoView({ block: "center" });
      playBtn?.focus();

      let seeked = false;
      const applySeek = () => {
        pendingResume.delete(audio);
        if (seeked) return;
        if (latest.time > 0 && latest.time < (audio.duration || Infinity) - 5) {
          audio.currentTime = latest.time;
          seeked = true;
        }
      };

      if (audio.readyState >= 1) {
        applySeek();
      } else {
        pendingResume.add(audio);
        audio.addEventListener("loadedmetadata", applySeek, { once: true });
        audio.preload = "metadata";
        audio.load();
      }

      audio.play().catch(() => {});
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
          notice.textContent = `Tenés ${current.length} títulos guardados (cerca del límite de 512). Te recomendamos quitar algunos o limpiar el historial.`;
        }

        const visible = expanded ? current : current.slice(0, 5);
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
            chrome.storage.sync.remove(`${PREFIX}${item.url}#${item.id}`, () => {
              current = current.filter(
                (x) => !(x.url === item.url && x.id === item.id)
              );
              render();
            });
          });

          li.append(a, " ", rm);
          list.appendChild(li);
        }

        if (current.length > 5) {
          const toggle = document.createElement("button");
          toggle.type = "button";
          toggle.textContent = expanded
            ? "Mostrar menos"
            : `Ver todos (${current.length})`;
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
