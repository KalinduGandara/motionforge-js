(function () {
  function escHtml(s) {
    return String(s)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;");
  }

  function renderHookHtml(raw) {
    const parts = String(raw || "").split("**");
    return parts
      .map(function (p, i) {
        const safe = escHtml(p);
        return i % 2 === 1 ? '<span class="kl-shorts-accent">' + safe + "</span>" : safe;
      })
      .join("");
  }

  function mountChapter(rootEl, payload) {
    var aspect = payload.aspect || "16:9";
    var accent = payload.accentColor || "#38BDF8";
    var dur = Number(payload.durationSec || 20);
    var trans = Number(payload.transitionSec || 0.3);
    var chapterIndex = Number(payload.chapterIndex || 1);
    var totalChapters = Number(payload.totalChapters || 1);

    var stage = document.createElement("div");
    stage.className = "kl-stage";
    stage.setAttribute("data-aspect", aspect);
    stage.style.setProperty("--kl-accent", accent);

    // 1. Video layer (no CSS filter, muted playsinline, timing controlled by HyperFrames)
    var videoWrap = document.createElement("div");
    videoWrap.className = "kl-video-wrap";
    videoWrap.setAttribute("data-layout-allow-overflow", "");

    var vid = document.createElement("video");
    vid.id = payload.id + "-vid";
    vid.className = "kl-video";
    vid.src = payload.videoSrc;
    vid.muted = true;
    vid.playsInline = true;
    vid.setAttribute("muted", "");
    vid.setAttribute("playsinline", "");
    videoWrap.appendChild(vid);
    stage.appendChild(videoWrap);

    var climaxFrame = document.createElement("div");
    climaxFrame.className = "kl-climax-frame";
    stage.appendChild(climaxFrame);

    var tl = window.gsap.timeline({ paused: true });

    // Smooth entry / exit transitions (zero dead pauses!)
    if (chapterIndex > 1 && trans > 0) {
      tl.fromTo(
        stage,
        { opacity: 0, scale: 0.975 },
        { opacity: 1, scale: 1, duration: trans, ease: "power2.out" },
        0
      );
    } else {
      tl.set(stage, { opacity: 1, scale: 1 }, 0);
    }

    if (aspect === "16:9") {
      var card = document.createElement("div");
      card.className = "kl-chapter-card";

      var eyebrow = document.createElement("div");
      eyebrow.className = "kl-chapter-eyebrow";
      eyebrow.setAttribute("data-layout-ignore", "");
      eyebrow.textContent =
        "CHAPTER " +
        String(chapterIndex).padStart(2, "0") +
        " / " +
        String(totalChapters).padStart(2, "0");

      var titleEl = document.createElement("div");
      titleEl.className = "kl-chapter-title";
      titleEl.textContent = payload.title || "Kinetic Loops";

      card.appendChild(eyebrow);
      card.appendChild(titleEl);
      stage.appendChild(card);

      // Gentle entrance and settle to 0.35 opacity after 3.2s so physics stays hero
      tl.fromTo(
        card,
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 0.36, ease: "power3.out" },
        0.06
      );
      if (dur > 4.2) {
        tl.to(card, { opacity: 0.38, duration: 0.6, ease: "power2.out" }, 3.4);
      }

      // Bottom Precision Chapter Rail + Live Fill Gauge
      var railWrap = document.createElement("div");
      railWrap.className = "kl-rail-wrap";

      var segs = document.createElement("div");
      segs.className = "kl-rail-segments";
      var activeFillEl = null;
      for (var s = 1; s <= totalChapters; s++) {
        var seg = document.createElement("div");
        seg.className = "kl-rail-seg" + (s < chapterIndex ? " kl-rail-seg-done" : "");
        if (s === chapterIndex) {
          var fill = document.createElement("div");
          fill.className = "kl-rail-seg-fill";
          seg.appendChild(fill);
          activeFillEl = fill;
        }
        segs.appendChild(seg);
      }

      var gaugeBox = document.createElement("div");
      gaugeBox.className = "kl-gauge-box";

      var labelChanges = Array.isArray(payload.labelChanges) ? payload.labelChanges : [];
      var gaugeLabel = document.createElement("div");
      gaugeLabel.className = "kl-gauge-label";
      gaugeLabel.setAttribute("data-layout-ignore", "");
      gaugeLabel.textContent =
        labelChanges.length > 0 && labelChanges[0].label
          ? labelChanges[0].label
          : payload.metricLabel || "FILL 100%";

      var gaugeBar = document.createElement("div");
      gaugeBar.className = "kl-gauge-bar";
      var gaugeFill = document.createElement("div");
      gaugeFill.className = "kl-gauge-fill";
      gaugeBar.appendChild(gaugeFill);

      gaugeBox.appendChild(gaugeLabel);
      gaugeBox.appendChild(gaugeBar);
      railWrap.appendChild(segs);
      railWrap.appendChild(gaugeBox);
      stage.appendChild(railWrap);

      if (labelChanges.length > 0) {
        tl.set(gaugeLabel, { textContent: labelChanges[0].label }, 0);
        for (var lc = 1; lc < labelChanges.length; lc++) {
          var chItem = labelChanges[lc];
          tl.set(gaugeLabel, { textContent: chItem.label }, Math.max(0, Number(chItem.timeSec || 0)));
        }
      }

      if (activeFillEl) {
        tl.fromTo(
          activeFillEl,
          { scaleX: 0 },
          { scaleX: 1, duration: Math.max(0.2, dur), ease: "none" },
          0
        );
      }

      // Deterministic telemetry keyframes for live fill gauge
      var metrics = Array.isArray(payload.perFrameMetrics) ? payload.perFrameMetrics : [];
      if (metrics.length >= 2) {
        var step = Math.max(1, Math.floor(metrics.length / 24));
        tl.set(gaugeFill, { scaleX: Math.max(0.02, Number(metrics[0].fillRatio || 0)) }, 0);
        for (var idx = step; idx < metrics.length; idx += step) {
          var prev = metrics[idx - step];
          var cur = metrics[idx];
          var segDur = Math.max(0.05, Number(cur.timeSec) - Number(prev.timeSec));
          tl.to(
            gaugeFill,
            {
              scaleX: Math.max(0.02, Math.min(1, Number(cur.fillRatio || 0))),
              duration: segDur,
              ease: "none",
            },
            Number(prev.timeSec)
          );
        }
        var last = metrics[metrics.length - 1];
        tl.to(
          gaugeFill,
          { scaleX: Math.min(1, Number(last.fillRatio || 1)), duration: 0.15, ease: "power1.out" },
          Math.max(0, Number(last.timeSec) - 0.15)
        );
      } else {
        tl.fromTo(gaugeFill, { scaleX: 0.04 }, { scaleX: 1, duration: dur, ease: "none" }, 0);
      }
    } else if (!payload.channelFrame) {
      // 9:16 Vertical Shorts Safe-Zone Layout
      var topBox = document.createElement("div");
      topBox.className = "kl-shorts-top";
      var hookEl = document.createElement("div");
      hookEl.className = "kl-shorts-hook";
      hookEl.innerHTML = renderHookHtml(payload.hook || payload.title);
      topBox.appendChild(hookEl);
      stage.appendChild(topBox);

      var botBox = document.createElement("div");
      botBox.className = "kl-shorts-bottom";
      var pill = document.createElement("div");
      pill.className = "kl-shorts-pill";
      pill.textContent = payload.metricLabel || "SIMULATED IN CODE";
      var wm = document.createElement("div");
      wm.className = "kl-shorts-watermark";
      wm.setAttribute("data-layout-ignore", "");
      wm.textContent = "@KineticLoops";
      botBox.appendChild(pill);
      botBox.appendChild(wm);
      stage.appendChild(botBox);

      tl.fromTo(
        topBox,
        { opacity: 0, y: 12 },
        { opacity: 1, y: 0, duration: 0.32, ease: "power3.out" },
        0
      );
      var pillAt = Math.max(0.25, Math.min(dur - 0.5, Number(payload.climaxTimeSec || dur * 0.85) - 0.25));
      tl.fromTo(
        pill,
        { autoAlpha: 0, y: 10 },
        { autoAlpha: 1, y: 0, duration: 0.35, ease: "power2.out" },
        pillAt
      );
    }

    // Subtle climax zoom + border pulse in final 1.5s
    if (payload.climaxTimeSec != null && dur > 2.0) {
      var zoomStart = Math.max(0.5, Math.min(dur - 0.6, Number(payload.climaxTimeSec) - 1.2));
      tl.fromTo(
        videoWrap,
        { scale: 1 },
        { scale: 1.022, duration: Math.max(0.4, dur - zoomStart), ease: "power1.inOut" },
        zoomStart
      );
      tl.fromTo(
        climaxFrame,
        { opacity: 0 },
        { opacity: 0.55, duration: 0.25, ease: "power2.out" },
        Math.max(0, Number(payload.climaxTimeSec) - 0.05)
      );
    }

    // Smooth exit when followed by another chapter or the branded outro
    var exitDur = payload.hasOutro && chapterIndex === totalChapters
      ? Number(payload.outroTransitionSec || 0.35)
      : trans;
    if ((chapterIndex < totalChapters || payload.hasOutro) && exitDur > 0 && dur > exitDur * 2) {
      tl.to(
        stage,
        { opacity: 0, scale: 1.02, duration: exitDur, ease: "power2.in" },
        dur - exitDur
      );
    }

    rootEl.appendChild(stage);
    return tl;
  }

  function hexToRgba(hex, alpha) {
    var clean = String(hex || "#38BDF8").replace("#", "");
    if (clean.length === 3) {
      clean = clean[0] + clean[0] + clean[1] + clean[1] + clean[2] + clean[2];
    }
    var n = parseInt(clean.slice(0, 6), 16);
    if (isNaN(n)) return "rgba(56, 189, 248, " + alpha + ")";
    return "rgba(" + ((n >> 16) & 255) + ", " + ((n >> 8) & 255) + ", " + (n & 255) + ", " + alpha + ")";
  }

  function mountOutro(rootEl, payload) {
    var aspect = payload.aspect || "9:16";
    var accent = payload.accentColor || "#38BDF8";
    var dur = Number(payload.durationSec || 2.4);
    var trans = Number(payload.transitionSec || 0.35);

    var stage = document.createElement("div");
    stage.className = "kl-outro-stage";
    stage.setAttribute("data-aspect", aspect);
    stage.style.setProperty("--kl-accent", accent);
    stage.style.setProperty("--kl-accent-soft", hexToRgba(accent, 0.32));

    var halo = document.createElement("div");
    halo.className = "kl-outro-halo";
    stage.appendChild(halo);

    var border = document.createElement("div");
    border.className = "kl-outro-border";
    stage.appendChild(border);

    var card = document.createElement("div");
    card.className = "kl-outro-card";

    var emblem = document.createElement("div");
    emblem.className = "kl-outro-emblem";
    var ringOuter = document.createElement("div");
    ringOuter.className = "kl-outro-ring-outer";
    var ringInner = document.createElement("div");
    ringInner.className = "kl-outro-ring-inner";
    var orbit = document.createElement("div");
    orbit.className = "kl-outro-orbit";
    var dot = document.createElement("div");
    dot.className = "kl-outro-dot";
    orbit.appendChild(dot);
    var core = document.createElement("div");
    core.className = "kl-outro-core";
    emblem.appendChild(ringOuter);
    emblem.appendChild(ringInner);
    emblem.appendChild(orbit);
    emblem.appendChild(core);

    var eyebrow = document.createElement("div");
    eyebrow.className = "kl-outro-eyebrow";
    eyebrow.textContent = payload.eyebrow || "SIMULATED IN CODE";

    var brand = document.createElement("div");
    brand.className = "kl-outro-brand";
    brand.textContent = "KINETIC LOOPS";

    var handle = document.createElement("div");
    handle.className = "kl-outro-handle";
    handle.textContent = "@KineticLoops";

    var divider = document.createElement("div");
    divider.className = "kl-outro-divider";

    var cta = document.createElement("div");
    cta.className = "kl-outro-cta";
    cta.textContent =
      payload.ctaText ||
      (aspect === "9:16" ? "FOLLOW FOR MORE SIMULATIONS" : "SUBSCRIBE FOR MORE SIMULATIONS");

    card.appendChild(emblem);
    card.appendChild(eyebrow);
    card.appendChild(brand);
    card.appendChild(handle);
    card.appendChild(divider);
    card.appendChild(cta);
    stage.appendChild(card);

    var tl = window.gsap.timeline({ paused: true });

    tl.fromTo(stage, { opacity: 0 }, { opacity: 1, duration: trans, ease: "power2.out" }, 0);
    tl.fromTo(
      halo,
      { scale: 0.72, opacity: 0.25 },
      { scale: 1.08, opacity: 1, duration: dur, ease: "sine.inOut" },
      0
    );
    tl.fromTo(
      card,
      { opacity: 0, y: 26, scale: 0.94 },
      { opacity: 1, y: 0, scale: 1, duration: 0.48, ease: "power3.out" },
      0.08
    );
    tl.fromTo(
      emblem,
      { scale: 0.7, opacity: 0 },
      { scale: 1, opacity: 1, duration: 0.52, ease: "back.out(1.4)" },
      0.12
    );
    tl.fromTo(
      orbit,
      { rotation: -35 },
      { rotation: 325, duration: dur, ease: "none" },
      0
    );
    tl.fromTo(
      cta,
      { opacity: 0, y: 12 },
      { opacity: 1, y: 0, duration: 0.4, ease: "power2.out" },
      0.34
    );

    if (dur > 0.7) {
      tl.to(stage, { opacity: 0, duration: 0.28, ease: "power2.in" }, dur - 0.28);
    }

    rootEl.appendChild(stage);
    return tl;
  }

  window.KineticAtelier = {
    mountChapter: mountChapter,
    mountOutro: mountOutro,
  };
})();
