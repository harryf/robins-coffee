// The public site's script (with when.js, its date logic). No framework. It fills the "open now" pill
// from the hours data the build embedded in the page.

// Theme switch: coffee colours or cocktail colours, kept for this visit only, so the
// next visit follows the clock again.
(function () {
  var root = document.documentElement;
  document.querySelectorAll("[data-theme-switch]").forEach(function (button) {
    var show = function () { button.setAttribute("aria-checked", String(root.dataset.theme !== "day")); };
    button.hidden = false;
    show();
    button.addEventListener("click", function () {
      root.dataset.theme = root.dataset.theme === "day" ? "night" : "day";
      try { sessionStorage.setItem("theme", root.dataset.theme); } catch (e) {}
      var bar = document.querySelector('meta[name="theme-color"]');
      if (bar) bar.content = bar.getAttribute("data-" + root.dataset.theme);
      // The home page puts its sections in the order of the new theme (home.liquid).
      if (window.robinsArrange) window.robinsArrange();
      show();
    });
  });
})();

// Looks chooser (a review branch only): one button per look in tokens.json, plus Day and
// Night. The look is kept in localStorage so it follows from page to page; the head
// script in base.liquid applies it before first paint.
(function () {
  var root = document.documentElement;
  var box = document.querySelector("[data-looks]");
  if (!box) return;
  var picks = box.querySelectorAll("[data-look-pick]");
  var themes = box.querySelectorAll("[data-looks-theme]");
  var note = box.querySelector("[data-looks-note]");
  var fold = box.querySelector("[data-looks-fold]");
  var theSwitch = document.querySelector("[data-theme-switch]");
  var show = function () {
    var look = root.dataset.look || picks[0].getAttribute("data-look-pick");
    picks.forEach(function (b) {
      var on = b.getAttribute("data-look-pick") === look;
      b.setAttribute("aria-pressed", String(on));
      if (on) note.textContent = b.getAttribute("data-note");
    });
    var theme = root.dataset.theme === "day" ? "day" : "night";
    themes.forEach(function (b) { b.setAttribute("aria-pressed", String(b.getAttribute("data-looks-theme") === theme)); });
    var bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.content = getComputedStyle(root).getPropertyValue("--c-bg").trim();
  };
  picks.forEach(function (b) {
    b.addEventListener("click", function () {
      root.dataset.look = b.getAttribute("data-look-pick");
      try { localStorage.setItem("look", root.dataset.look); } catch (e) {}
      show();
    });
  });
  // Day and Night press the header switch, so the page does all it does on a switch.
  themes.forEach(function (b) {
    b.addEventListener("click", function () { if (b.getAttribute("aria-pressed") !== "true" && theSwitch) theSwitch.click(); });
  });
  if (theSwitch) theSwitch.addEventListener("click", show);
  var folded = false;
  try { folded = sessionStorage.getItem("looks-folded") === "1"; } catch (e) {}
  var foldTo = function (on) {
    folded = on;
    box.classList.toggle("is-folded", on);
    fold.setAttribute("aria-expanded", String(!on));
    try { sessionStorage.setItem("looks-folded", on ? "1" : "0"); } catch (e) {}
  };
  fold.addEventListener("click", function () { foldTo(!folded); });
  foldTo(folded);
  box.hidden = false;
  show();
})();

// Language menu: the language picked is kept for later visits (the head script of an
// English page reads it); a click outside or Escape closes the menu.
(function () {
  document.querySelectorAll("[data-langs]").forEach(function (menu) {
    menu.querySelectorAll("[data-lang]").forEach(function (link) {
      link.addEventListener("click", function () {
        try { localStorage.setItem("lang", link.getAttribute("data-lang")); } catch (e) {}
      });
    });
    document.addEventListener("click", function (e) { if (menu.open && !menu.contains(e.target)) menu.open = false; });
    menu.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu.open) { menu.open = false; menu.querySelector("summary").focus(); }
    });
  });
})();

(function () {
  var hoursEl = document.getElementById("hours-data");
  var i18nEl = document.getElementById("i18n-data");
  if (!hoursEl || !i18nEl) return;
  var hours = JSON.parse(hoursEl.textContent);
  var t = JSON.parse(i18nEl.textContent);

  // Zürich wall clock, whatever the visitor's own time zone is.
  function zurichNow(dayOffset) {
    var parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Zurich", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hour12: false }).formatToParts(new Date(Date.now() + dayOffset * 864e5));
    var p = {};
    parts.forEach(function (x) { p[x.type] = x.value; });
    return { date: p.year + "-" + p.month + "-" + p.day, day: p.weekday.slice(0, 2).toLowerCase(), minutes: (+p.hour % 24) * 60 + +p.minute };
  }
  function rule(date, day) {
    var ex = (hours.exceptions || []).filter(function (e) { return String(e.date).slice(0, 10) === date; })[0];
    if (ex) return ex.closed ? null : ex;
    return (hours.regular || []).filter(function (r) { return r.days.indexOf(day) !== -1 && !r.closed; })[0] || null;
  }
  function mins(hhmm) { var a = hhmm.split(":"); return +a[0] * 60 + +a[1]; }

  // Is the bar open? Pure: takes the hours data and two clock readings.
  // A day that closes after midnight (Friday until 02:00) still counts in the small
  // hours of the next day, so yesterday's rule is checked first.
  function openState(now, yesterday) {
    var y = rule(yesterday.date, yesterday.day);
    if (y && y.close && mins(y.close) <= mins(y.open) && now.minutes < mins(y.close)) return { open: true, until: y.close };
    var today = rule(now.date, now.day);
    if (!today) return { open: false, closed: true };
    var from = mins(today.open);
    // No closing time ("until late") counts as open until midnight.
    var to = today.close ? mins(today.close) : 24 * 60;
    if (to <= from) to += 24 * 60;
    if (now.minutes >= from && now.minutes < to) return { open: true, until: today.close };
    if (now.minutes < from) return { open: false, opens: today.open };
    return { open: false, closed: true };
  }
  function stateText(s) {
    if (s.open && (s.until === "00:00" || s.until === "24:00")) return t.open_until_midnight;
    if (s.open) return s.until ? t.open_until.replace("{time}", s.until) : t.open_now + ", " + t.until_late;
    return s.opens ? t.opens_at.replace("{time}", s.opens) : t.closed_today;
  }
  window.robinsOpenState = openState; // so the logic can be checked from the console

  var state = openState(zurichNow(0), zurichNow(-1));
  document.querySelectorAll("[data-open-pill]").forEach(function (el) {
    el.querySelector("[data-open-text]").textContent = stateText(state);
    el.classList.toggle("is-open", state.open);
    el.hidden = false;
  });

  // Events are baked in at build time (at least once a day). In between, an event
  // that has ended is taken off the page here.
  document.querySelectorAll(".event[data-end]").forEach(function (el) {
    if (new Date(el.getAttribute("data-end")).getTime() < Date.now()) el.hidden = true;
  });
  // Which day each event is on, by the Zürich clock, comes from when.js (tested there).
  var W = window.robinsWhen, clock = Date.now();
  var times = function (el) { return { start: el.getAttribute("data-start"), end: el.getAttribute("data-end"), allDay: el.hasAttribute("data-all-day") }; };

  // Events page: today and the next six days move up into "This week", in their order,
  // so no event is listed twice; a month left with nothing goes. Without JavaScript the
  // page stays the plain month list.
  document.querySelectorAll("[data-week]").forEach(function (week) {
    if (!W) return;
    var list = week.querySelector("[data-week-list]");
    document.querySelectorAll("[data-month] .event[data-start]").forEach(function (el) {
      var day = el.hidden ? "over" : W.eventDay(times(el), clock);
      if (day === "today" || day === "tomorrow" || day === "week") list.appendChild(el);
    });
    week.hidden = !list.children.length;
    document.querySelectorAll("[data-month]").forEach(function (month) { month.hidden = !month.querySelector(".event:not([hidden])"); });
  });

  // An event of today (or on right now) gets a "Today" mark, one of tomorrow "Tomorrow".
  document.querySelectorAll(".event[data-start]").forEach(function (el) {
    var when = el.querySelector(".event__when");
    var day = W && !el.hidden && when ? W.eventDay(times(el), clock) : "";
    if (day !== "today" && day !== "tomorrow") return;
    var mark = document.createElement("span");
    mark.className = "event__mark event__mark--" + day;
    mark.textContent = t[day];
    when.prepend(mark);
    el.classList.add("is-" + day);
  });

  // Home page hero: "Tonight", "Today" or "Tomorrow" for the event when.js picks, with
  // "and N more" on a busy day. The build wrote every candidate hidden; nothing today
  // or tomorrow leaves them all hidden.
  document.querySelectorAll("[data-promos]").forEach(function (box) {
    var items = Array.prototype.slice.call(box.querySelectorAll("[data-promo]"));
    var pick = W ? W.promo(items.map(times), clock) : null;
    if (!pick) return;
    var promo = items[pick.index];
    promo.querySelector("[data-promo-when]").textContent = t[pick.when];
    if (pick.more) {
      var more = promo.querySelector("[data-promo-more]");
      more.textContent = pick.more === 1 ? t.promo_more_one : t.promo_more.replace("{n}", pick.more);
      more.hidden = false;
    }
    promo.hidden = box.hidden = false;
    // The line is the way in, so the hero's own button steps aside.
    var hero = box.closest(".hero");
    if (hero) hero.classList.add("has-promo");
  });

  // 404 page: when the address names a language, that language's block goes first.
  document.querySelectorAll("[data-notfound] [data-lang]").forEach(function (block) {
    if (location.pathname.indexOf("/" + block.getAttribute("data-lang") + "/") >= 0) block.parentNode.prepend(block);
  });

  // Ticker: the whole strip is the button that pauses and restarts the moving text.
  // It runs from the start on every device, also one that asks for reduced motion.
  var calm = window.matchMedia && matchMedia("(prefers-reduced-motion: reduce)").matches;
  document.querySelectorAll("[data-ticker]").forEach(function (ticker) {
    ticker.addEventListener("click", function () {
      ticker.setAttribute("aria-pressed", String(ticker.classList.toggle("is-paused")));
    });
  });

  // Style guide: what this device and browser report, for chasing a "works here, not there".
  document.querySelectorAll("[data-device-report]").forEach(function (out) {
    var view = document.querySelector(".ticker__view");
    var x = function () { return view ? view.getBoundingClientRect().left : 0; };
    var can = function (rule) { return window.CSS && CSS.supports ? CSS.supports(rule) : false; };
    var before = x();
    // Measured again every second, so the answer is about now and not about the moment
    // the page loaded (a page in a background tab does not move anything).
    var report = function () {
      var cs = view ? getComputedStyle(view) : null;
      var now = x();
      var facts = [
        ["Reduce Motion asked for", calm ? "yes" : "no"],
        ["Page in front", document.visibilityState === "visible" ? "yes" : "no"],
        ["Ticker animation", cs ? cs.animationName + ", " + cs.animationDuration + ", " + cs.animationPlayState : "no ticker on this page"],
        ["Ticker moved in the last second", view ? (Math.abs(now - before) > 0.5 ? "yes" : "no") : "no ticker on this page"],
        ["color-mix", can("color: color-mix(in srgb, red 50%, blue)") ? "yes" : "no"],
        ["overflow: clip", can("overflow: clip") ? "yes" : "no"],
        ["svh units", can("height: 1svh") ? "yes" : "no"],
        ["translate property", can("translate: 1px 0") ? "yes" : "no"],
        ["Window", window.innerWidth + " x " + window.innerHeight + ", pixel ratio " + window.devicePixelRatio],
        ["Browser", navigator.userAgent]
      ];
      before = now;
      out.textContent = "";
      facts.forEach(function (f) {
        var dt = document.createElement("dt"), dd = document.createElement("dd");
        dt.textContent = f[0];
        dd.textContent = f[1];
        out.appendChild(dt);
        out.appendChild(dd);
      });
    };
    setInterval(report, 1000);
  });

  // Lightbox. Every moment photo and event picture is a plain link to its largest JPEG; here a click
  // opens it in a native <dialog> instead (which traps focus, closes on Esc and makes
  // the page behind inert). Previous and next stay inside the photo's own grid.
  // A browser without <dialog> keeps the plain links.
  var photoLinks = document.querySelectorAll("a[data-lightbox]");
  if (photoLinks.length && window.HTMLDialogElement && HTMLDialogElement.prototype.showModal) {
    var el = function (tag, cls, parent) { var n = document.createElement(tag); n.className = cls; parent.appendChild(n); return n; };
    var button = function (parent, label, sign, onClick) {
      var b = el("button", "lightbox__btn", parent);
      b.type = "button"; b.textContent = sign; b.setAttribute("aria-label", label);
      b.addEventListener("click", onClick);
      return b;
    };
    var dialog = el("dialog", "lightbox on-photo", document.body);
    dialog.setAttribute("aria-label", t.lightbox_label);
    button(el("div", "lightbox__top", dialog), t.lightbox_close, "×", function () { shut(); });
    var stage = el("div", "lightbox__stage", dialog);
    var bar = el("div", "lightbox__bar", dialog);
    var prev = button(bar, t.lightbox_prev, "‹", function () { step(-1); });
    var caption = el("p", "lightbox__caption", bar);
    caption.setAttribute("aria-live", "polite");
    var next = button(bar, t.lightbox_next, "›", function () { step(1); });
    var group = [], at = 0;

    var show = function (i) {
      at = (i + group.length) % group.length;
      // A moment's link shows the photo it holds; an event's link holds a square cut, so
      // it names the whole picture's size and its own alt text (data-width, data-alt).
      var link = group[at], thumb = link.querySelector("img"), card = link.closest("figure, .event");
      var w = link.getAttribute("data-width") || thumb.getAttribute("width"), h = link.getAttribute("data-height") || thumb.getAttribute("height");
      var box = stage.getBoundingClientRect();
      var img = new Image();
      img.alt = link.getAttribute("data-alt") || thumb.alt;
      img.width = w;
      img.height = h;
      // The width the photo will really take on this screen, so the browser picks the
      // smallest file that is sharp enough (a phone never loads the widest one).
      img.sizes = Math.max(1, Math.round(Math.min(box.width, box.height * w / h))) + "px";
      img.srcset = link.getAttribute("data-srcset");
      img.src = link.href;
      stage.replaceChildren(img);
      // A drink's photo has a caption but no day.
      var time = card.querySelector("time");
      caption.replaceChildren(card.querySelector(".moment__caption, .event__title").textContent, " ", time ? time.cloneNode(true) : "");
    };
    var step = function (by) { if (group.length > 1) show(at + by); };

    photoLinks.forEach(function (link) {
      link.addEventListener("click", function (event) {
        // A click with a modifier key still opens the JPEG in a new tab or window.
        if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        group = Array.prototype.slice.call((link.closest("[data-lightbox-group]") || document).querySelectorAll("a[data-lightbox]"));
        prev.hidden = next.hidden = group.length < 2;
        document.documentElement.classList.add("is-lightbox-open");
        dialog.showModal();
        show(group.indexOf(link));
      });
    });
    // Every way out ends here: the close button, a click beside the photo, Esc (the
    // dialog's "cancel") and the dialog's own "close". Runs once per opening.
    var shut = function () {
      var root = document.documentElement;
      if (!root.classList.contains("is-lightbox-open")) return;
      root.classList.remove("is-lightbox-open");
      if (dialog.open) dialog.close();
      stage.replaceChildren();
      group[at].focus(); // back to the photo that was last shown
    };
    dialog.addEventListener("cancel", function (event) { event.preventDefault(); shut(); });
    dialog.addEventListener("close", shut);
    dialog.addEventListener("keydown", function (event) {
      if (event.key === "ArrowLeft") step(-1);
      if (event.key === "ArrowRight") step(1);
    });
    stage.addEventListener("click", function (event) { if (event.target === stage) shut(); });
    var touchX = null;
    stage.addEventListener("touchstart", function (event) { touchX = event.touches.length === 1 ? event.touches[0].clientX : null; }, { passive: true });
    stage.addEventListener("touchend", function (event) {
      if (touchX === null) return;
      var dx = event.changedTouches[0].clientX - touchX;
      touchX = null;
      if (Math.abs(dx) > 50) step(dx < 0 ? 1 : -1);
    }, { passive: true });
  }

  // Contact form. There is no server behind this site yet, so "send" writes the
  // email for the visitor: it opens their mail app with everything filled in.
  // (See docs/decisions/2026-11-15-contact-form.md.)
  document.querySelectorAll("[data-contact-form]").forEach(function (form) {
    form.addEventListener("submit", function (event) {
      event.preventDefault();
      var f = form.elements;
      var lines = [f.message.value.trim(), "", f.name.value.trim()];
      if (f.phone.value.trim()) lines.push(f.phone.value.trim());
      var link = form.querySelector("[data-mailto]");
      if (!link) { link = document.createElement("a"); link.setAttribute("data-mailto", ""); link.hidden = true; form.appendChild(link); }
      link.href = "mailto:" + form.dataset.to + "?subject=" + encodeURIComponent(form.dataset.subject) + "&body=" + encodeURIComponent(lines.join("\n"));
      link.click();
    });
  });
})();

// The dock on the home page: "find us" is a section of this page, so while it is in the
// middle of the screen the dock's mark moves from home to that place (aria-current says
// "location" there) and back when it leaves. The styles follow aria-current.
(function () {
  var dock = document.querySelector("[data-dock-spy]");
  var part = dock && document.getElementById(dock.getAttribute("data-dock-spy"));
  var home = dock && dock.querySelector('[data-dock="home"]');
  var place = dock && dock.querySelector('[data-dock="' + dock.getAttribute("data-dock-spy") + '"]');
  if (!part || !home || !place || !("IntersectionObserver" in window)) return;
  new IntersectionObserver(function (entries) {
    var there = entries[entries.length - 1].isIntersecting;
    if (there) { home.removeAttribute("aria-current"); place.setAttribute("aria-current", "location"); }
    else { place.removeAttribute("aria-current"); home.setAttribute("aria-current", "page"); }
  }, { rootMargin: "-45% 0px -45% 0px" }).observe(part);
})();
