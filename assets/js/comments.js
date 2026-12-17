(function () {
  "use strict";

  var CONTEXT_LEN = 32;

  var root = document.querySelector("[data-comments]");
  if (!root) return;

  // Higher weight = more likely to show.
  var HINTS = [
    { text: "", weight: 50 },
    { text: "i love you, still", weight: 1 },
    { text: "Sometimes our selections may surprise us.", weight: 1 },
    { text: "Click and drag. Click and draaaaaaag.", weight: 1 },
    { text: "Have you tried turning it back off and on again?", weight: 1 },
    { text: "All your base are belong to us.", weight: 1 },
    { text: "https://youtu.be/xchmB7-fKSE?si=UxJkUmVazZJBMgCa", weight: 1 },
    { text: "https://qntm.org/mmacevedo", weight: 1 }
  ];

  function pickWeighted(items) {
    var total = items.reduce(function (sum, item) { return sum + item.weight; }, 0);
    var roll = Math.random() * total;
    for (var i = 0; i < items.length; i++) {
      roll -= items[i].weight;
      if (roll < 0) return items[i].text;
    }
    return items[items.length - 1].text;
  }

  var hintEl = root.querySelector(".comments-hint");
  if (hintEl) {
    // A page's `comment_hints` frontmatter (strings, equal weight) replaces the global pool.
    var pageHints = [];
    try {
      var parsed = JSON.parse(hintEl.getAttribute("data-hints") || "[]");
      if (Array.isArray(parsed)) {
        pageHints = parsed
          .filter(function (t) { return typeof t === "string"; })
          .map(function (t) { return { text: t, weight: 1 }; });
      }
    } catch (e) { /* malformed attribute: fall back to the global pool */ }
    hintEl.textContent = pickWeighted(pageHints.length ? pageHints : HINTS);
  }

  var article = document.querySelector(".entry-content");
  if (!article) return;

  var apiBase = root.getAttribute("data-api-base") || "";
  var postSlug = root.getAttribute("data-post-slug") || location.pathname;

  var popover = root.querySelector("[data-comment-popover]");
  var popoverTrigger = root.querySelector("[data-comment-trigger]");
  var formDialog = root.querySelector("[data-comment-form-dialog]");
  var form = root.querySelector("[data-comment-form]");
  var formQuote = root.querySelector("[data-comment-form-quote]");
  var formStatus = root.querySelector("[data-comment-form-status]");
  var formCancel = root.querySelector("[data-comment-form-cancel]");
  var formSubmit = form.querySelector('button[type="submit"]');
  var threadPopover = root.querySelector("[data-comment-thread-popover]");
  var threadList = root.querySelector("[data-comment-thread-list]");
  var threadClose = root.querySelector("[data-comment-thread-close]");
  var threadReply = root.querySelector("[data-comment-thread-reply]");

  var pendingSelection = null; // { quote, prefix, suffix, rect }
  var allComments = []; // every comment loaded/posted for this page
  var commentsById = Object.create(null);
  var marksByCommentId = Object.create(null); // comment id -> every <mark> segment it covers
  var hoveredCommentId = null;
  var currentThreadMark = null; // the <mark> the thread popover is currently showing

  // --- text-offset <-> DOM range helpers -----------------------------

  function textOffsetOf(container, node, offset) {
    var range = document.createRange();
    range.selectNodeContents(container);
    range.setEnd(node, offset);
    return range.toString().length;
  }

  function rangeFromOffsets(container, start, end) {
    var walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
    var nodes = [];
    var node;
    while ((node = walker.nextNode())) nodes.push(node);

    var pos = 0, startNode, startOffset, endNode, endOffset;
    for (var i = 0; i < nodes.length; i++) {
      var len = nodes[i].nodeValue.length;
      var nodeStart = pos, nodeEnd = pos + len;

      if (startNode === undefined) {
        // When the target sits exactly on the boundary between two nodes,
        // prefer the start of the next node over the end of this one --
        // otherwise, if this node is inside a previously-wrapped <mark>
        // (from an adjacent, already-rendered comment highlight), the
        // range's start ends up nested inside that mark instead of just
        // after it.
        if (start < nodeEnd || (start === nodeEnd && i === nodes.length - 1)) {
          startNode = nodes[i];
          startOffset = start - nodeStart;
        }
      }
      if (endNode === undefined && end <= nodeEnd) {
        endNode = nodes[i];
        endOffset = end - nodeStart;
      }
      pos = nodeEnd;
      if (startNode !== undefined && endNode !== undefined) break;
    }
    if (startNode === undefined || endNode === undefined) return null;
    var range = document.createRange();
    range.setStart(startNode, startOffset);
    range.setEnd(endNode, endOffset);
    return range;
  }

  // Walks up from a node to its nearest block-level (or list-item/table-cell)
  // ancestor, e.g. the specific <p> or <li> it lives in -- not just the
  // nearest direct child of the article. Falls back to the article itself if
  // nothing block-level is found before reaching it.
  function closestBlockAncestor(node) {
    var el = node.nodeType === 1 ? node : node.parentElement;
    while (el && el !== article) {
      var display = getComputedStyle(el).display;
      if (display === "block" || display === "list-item" || display === "table-cell" || display === "table-row") {
        return el;
      }
      el = el.parentElement;
    }
    return article;
  }

  // A <mark> is inline (phrasing) content and can't validly contain block
  // elements like <p>, <li>, or <figure>. If a range's two ends live in
  // different blocks -- even nested ones, like two separate footnote <li>s,
  // not just two direct children of the article -- wrapping it in one
  // <mark> would nest a block inside an inline element, which browsers
  // can't lay out cleanly; it shows up as a stray paragraph break where the
  // mark starts.
  function rangeSpansMultipleBlocks(range) {
    return closestBlockAncestor(range.startContainer) !== closestBlockAncestor(range.endContainer);
  }

  // Range#cloneContents returns a bare Text node (no ancestor wrapping) when
  // start and end fall in the same text node -- e.g. selecting "world" out
  // of "Hello, <em>world</em>!" -- so that case is rebuilt manually here.
  function cloneSingleTextNodeRange(range) {
    var text = range.startContainer.nodeValue.slice(range.startOffset, range.endOffset);
    var node = document.createTextNode(text);
    var current = range.startContainer.parentNode;
    while (current && current !== article) {
      var display = getComputedStyle(current).display;
      if (display === "block" || display === "list-item" || display === "table-cell" || display === "table-row") break;
      var clone = current.cloneNode(false);
      clone.appendChild(node);
      node = clone;
      current = current.parentNode;
    }
    var frag = document.createDocumentFragment();
    frag.appendChild(node);
    return frag;
  }

  // Serializes a range's contents to HTML, preserving inline formatting
  // (bold, italic, code, links) so a quote looks like it does in the
  // article. Strips comment-highlight <mark> wrappers and attributes other
  // than <a href>.
  function quoteHTMLFrom(range) {
    var div = document.createElement("div");
    var isSingleTextNode = range.startContainer === range.endContainer && range.startContainer.nodeType === 3;
    div.appendChild(isSingleTextNode ? cloneSingleTextNodeRange(range) : range.cloneContents());
    div.querySelectorAll("mark.comment-highlight").forEach(function (mark) {
      var parent = mark.parentNode;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    });
    div.querySelectorAll("*").forEach(function (el) {
      Array.from(el.attributes).forEach(function (attr) {
        if (el.tagName === "A" && attr.name === "href") return;
        el.removeAttribute(attr.name);
      });
    });
    return div.innerHTML;
  }

  // Builds quote HTML for an already-rendered comment highlight, spanning
  // every segment it covers (in case it was split by overlapping comments).
  function quoteHTMLForCommentId(id) {
    var marks = marksByCommentId[id];
    if (!marks || !marks.length) return null;
    var range = document.createRange();
    range.setStartBefore(marks[0]);
    range.setEndAfter(marks[marks.length - 1]);
    return quoteHTMLFrom(range);
  }

  // Locates a comment's anchor text in the current article text, preferring
  // an exact prefix+quote+suffix match and falling back to a bare match of
  // the quote alone if the surrounding text has since changed.
  function resolveAnchor(fullText, c) {
    if (!c.quote) return null;
    var needle = (c.prefix || "") + c.quote + (c.suffix || "");
    var idx = fullText.indexOf(needle);
    if (idx !== -1) {
      var start = idx + (c.prefix || "").length;
      return { start: start, end: start + c.quote.length };
    }
    var bareIdx = fullText.indexOf(c.quote);
    if (bareIdx === -1) return null;
    return { start: bareIdx, end: bareIdx + c.quote.length };
  }

  // --- rendering comments as highlights -------------------------------
  //
  // Comments can have overlapping anchors (two people highlighting
  // overlapping or identical passages). To render that without corrupting
  // the article markup, the article is fully unwrapped back to plain text
  // and then re-partitioned into non-overlapping segments based on the
  // union of every comment's start/end offsets. Each segment becomes a
  // single <mark>, tagged with every comment that covers it -- so clicking
  // anywhere in an overlap shows every comment anchored there.
  //
  // Each segment also gets a "primary" comment -- the most recently posted
  // one covering it -- and marksByCommentId records every segment each
  // comment touches, so hovering any one segment of a comment's range can
  // highlight that comment's full extent as a single cohesive block instead
  // of just the fragment under the cursor.

  function renderAll() {
    article.querySelectorAll("mark.comment-highlight").forEach(function (mark) {
      var parent = mark.parentNode;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
    });
    article.normalize();

    commentsById = Object.create(null);
    allComments.forEach(function (c) { commentsById[c.id] = c; });
    marksByCommentId = Object.create(null);
    hoveredCommentId = null;

    var fullText = article.textContent;
    var anchored = [];
    allComments.forEach(function (c) {
      var pos = resolveAnchor(fullText, c);
      if (!pos) return;
      var testRange = rangeFromOffsets(article, pos.start, pos.end);
      if (!testRange || rangeSpansMultipleBlocks(testRange)) return;
      anchored.push({ comment: c, start: pos.start, end: pos.end });
    });
    if (!anchored.length) {
      buildThreads([]);
      return;
    }

    var bounds = [];
    anchored.forEach(function (a) { bounds.push(a.start, a.end); });
    bounds = Array.from(new Set(bounds)).sort(function (a, b) { return a - b; });

    for (var i = 0; i < bounds.length - 1; i++) {
      var segStart = bounds[i];
      var segEnd = bounds[i + 1];
      if (segStart >= segEnd) continue;

      var covering = anchored.filter(function (a) {
        return a.start <= segStart && a.end >= segEnd;
      });
      if (!covering.length) continue;

      var range = rangeFromOffsets(article, segStart, segEnd);
      if (!range) continue;

      var mostRecentFirst = covering.slice().sort(function (a, b) {
        return new Date(b.comment.created_at) - new Date(a.comment.created_at);
      });

      var mark = document.createElement("mark");
      mark.className = "comment-highlight";
      mark.dataset.commentIds = covering.map(function (a) { return a.comment.id; }).join(",");
      mark.dataset.primaryCommentId = mostRecentFirst[0].comment.id;
      try {
        range.surroundContents(mark);
      } catch (e) {
        // Segments are non-overlapping by construction, so this shouldn't
        // normally trigger; kept as a safety net.
        var frag = range.extractContents();
        mark.appendChild(frag);
        range.insertNode(mark);
      }

      covering.forEach(function (a) {
        (marksByCommentId[a.comment.id] = marksByCommentId[a.comment.id] || []).push(mark);
      });
    }

    buildThreads(anchored);
  }

  // --- comment navigator ------------------------------------------------
  //
  // Steps through threads rather than individual comments. Each thread is
  // represented by the first highlight of its oldest comment.

  var nav = root.querySelector("[data-comment-nav]");
  var navLabel = root.querySelector("[data-comment-nav-label]");
  var navPrev = root.querySelector("[data-comment-nav-prev]");
  var navNext = root.querySelector("[data-comment-nav-next]");
  var threads = []; // [{ mark, commentIds }]
  var currentThreadIndex = -1;

  // Put nav right before the article to make it easier to tab-navigate to it.
  article.parentNode.insertBefore(nav, article);

  // Clicking "Comments" collapses the box and back. Remembered in localStorage.
  var NAV_MINIMIZED_KEY = "comment-nav-minimized";
  var navToggle = nav.querySelector("[data-comment-nav-toggle]"); // not root: nav has been moved out of it

  function setNavMinimized(minimized) {
    nav.classList.toggle("is-minimized", minimized);
    navToggle.textContent = minimized ? "📜" : "Comments";
    navToggle.setAttribute("aria-expanded", minimized ? "false" : "true");
  }

  try { setNavMinimized(localStorage.getItem(NAV_MINIMIZED_KEY) === "on"); } catch (e) { /* storage blocked: stay expanded */ }

  navToggle.addEventListener("click", function (e) {
    e.stopPropagation();
    var minimized = !nav.classList.contains("is-minimized");
    setNavMinimized(minimized);
    try { localStorage.setItem(NAV_MINIMIZED_KEY, minimized ? "on" : "off"); } catch (err) { /* this page only */ }
  });

  function updateNav() {
    // Entry pages only
    nav.hidden = threads.length === 0 || !document.querySelector(".entry-heading");
    navLabel.textContent = (currentThreadIndex === -1 ? "–" : currentThreadIndex + 1) + " of " + threads.length;
  }

  function buildThreads(anchored) {
    var byAnchor = Object.create(null);
    anchored.forEach(function (a) {
      var key = a.start + ":" + a.end;
      (byAnchor[key] = byAnchor[key] || { start: a.start, comments: [] }).comments.push(a.comment);
    });
    threads = Object.keys(byAnchor)
      .map(function (key) { return byAnchor[key]; })
      .sort(function (a, b) { return a.start - b.start; })
      .map(function (group) {
        var oldest = group.comments.slice().sort(function (a, b) {
          return new Date(a.created_at) - new Date(b.created_at);
        })[0];
        return {
          mark: marksByCommentId[oldest.id][0],
          commentIds: group.comments.map(function (c) { return String(c.id); })
        };
      });
    currentThreadIndex = -1;
    updateNav();
  }

  function goToThread(index) {
    index = (index + threads.length) % threads.length;
    var thread = threads[index];
    // Instant, not smooth: showThreadFor() positions the popover from the
    // mark's rect, which would be stale mid-scroll.
    var rect = thread.mark.getBoundingClientRect();
    // Put it a quarter of the way down the screen
    window.scrollBy({ top: rect.top + rect.height / 2 - window.innerHeight * 0.25, behavior: "instant" });
    showThreadFor(thread.mark, index);
  }

  function stepThread(delta) {
    if (!threads.length) return;
    if (currentThreadIndex === -1) goToThread(delta > 0 ? 0 : threads.length - 1);
    else goToThread(currentThreadIndex + delta);
  }

  [[navPrev, -1], [navNext, 1]].forEach(function (pair) {
    pair[0].addEventListener("click", function (e) {
      // Same reason as the reaction controls: don't let the document-level
      // click handler read this as an outside click and close the thread.
      e.stopPropagation();
      stepThread(pair[1]);
    });
  });

  // Highlights every segment belonging to the given comment as one group;
  // pass null to clear. No-ops if the group is already the one showing.
  function setHoverGroup(commentId) {
    if (commentId === hoveredCommentId) return;
    if (hoveredCommentId) {
      (marksByCommentId[hoveredCommentId] || []).forEach(function (m) {
        m.classList.remove("is-hovered");
      });
    }
    hoveredCommentId = commentId;
    if (hoveredCommentId) {
      (marksByCommentId[hoveredCommentId] || []).forEach(function (m) {
        m.classList.add("is-hovered");
      });
    }
  }

  // --- popovers ---------------------------------------------------------

  // Touch devices show their own selection menu above, so move our button below on mobile.
  var isTouchDevice = !!(window.matchMedia && window.matchMedia("(pointer: coarse)").matches);

  function positionAt(el, rect, anchorEdge) {
    var y = anchorEdge === "bottom" ? rect.bottom : rect.top;
    el.style.top = window.scrollY + y + "px";
    el.style.left = window.scrollX + rect.left + rect.width / 2 + "px";
  }

  // Clamp thread popover and form dialog so they don't extend the page to the right
  function clampIntoViewport(el) {
    var margin = parseFloat(getComputedStyle(document.documentElement).fontSize); // 1rem in px
    var min = window.scrollX + margin;
    var max = window.scrollX + document.documentElement.clientWidth - el.offsetWidth - margin;
    var left = parseFloat(el.style.left) || 0;
    el.style.left = Math.max(min, Math.min(left, max)) + "px";
  }

  function hidePopover() {
    popover.hidden = true;
  }

  function hideForm() {
    formDialog.hidden = true;
    form.reset();
    formStatus.textContent = "";
    delete formStatus.dataset.state;
    formSubmit.disabled = false;
  }

  function hideThread() {
    threadPopover.hidden = true;
    currentThreadIndex = -1;
    updateNav();
  }

  function hideAll() {
    hidePopover();
    hideForm();
    hideThread();
  }

  function showThreadFor(mark, threadIndex) {
    currentThreadMark = mark;

    // The navigator passes its own index. Working it out from the mark isn't
    // reliable there: where comments overlap, a thread's first mark can be
    // "primary" to a newer comment from a different thread.
    if (typeof threadIndex === "number") {
      currentThreadIndex = threadIndex;
    } else {
      var primaryId = mark.dataset.primaryCommentId;
      currentThreadIndex = threads.findIndex(function (t) { return t.commentIds.indexOf(primaryId) !== -1; });
    }
    updateNav();

    var ids = (mark.dataset.commentIds || "").split(",").filter(Boolean);
    var comments = ids.map(function (id) { return commentsById[id]; }).filter(Boolean);
    comments.sort(function (a, b) { return new Date(a.created_at) - new Date(b.created_at); });

    threadList.innerHTML = "";
    comments.forEach(function (c) {
      var li = document.createElement("li");
      var author = document.createElement("span");
      author.className = "comment-author";
      author.textContent = c.author_name;
      var time = document.createElement("span");
      time.className = "comment-time";
      time.textContent = formatTime(c.created_at);
      var body = document.createElement("p");
      body.className = "comment-body";
      // One block per line, so CSS can space them. Empty lines are skipped.
      c.body.split("\n").forEach(function (line) {
        if (!line) return;
        var lineEl = document.createElement("span");
        lineEl.className = "comment-line";
        lineEl.textContent = line;
        body.appendChild(lineEl);
      });
      var reactionsEl = document.createElement("div");
      reactionsEl.className = "comment-reactions";
      reactionsEl.dataset.reactionsFor = c.id;
      renderReactions(reactionsEl, c);
      li.appendChild(author);
      li.appendChild(time);
      li.appendChild(body);
      li.appendChild(reactionsEl);
      threadList.appendChild(li);
    });
    threadPopover.hidden = false;
    positionAt(threadPopover, mark.getBoundingClientRect());
    clampIntoViewport(threadPopover);
  }

  // --- emoji reactions ----------------------------------------------------
  //
  // Counts live on the server, and which ones this browser has added lives in localStorage,
  // so it can show them as pressed and take them back.
  // There's no account to dedupe against, so this is best-effort.
  // Keep REACTIONS in sync with functions/_lib/reactions.js.

  var REACTIONS = [
    { emoji: "👍", label: "thumbs up" },
    { emoji: "💖", label: "heart" },
    { emoji: "😆", label: "laughing" },
    { emoji: "😢", label: "sad" },
    { emoji: "👀", label: "eyes" },
    { emoji: "🎉", label: "party popper" },
    { emoji: "🎨", label: "artist palette" }
  ];
  var MAX_DISPLAY_COUNT = 99;
  var REACTED_STORAGE_KEY = "comment-reactions";
  var reactionsInFlight = Object.create(null); // "<commentId>|<emoji>" while a request is out

  function loadReacted() {
    try {
      var stored = JSON.parse(localStorage.getItem(REACTED_STORAGE_KEY));
      if (stored && typeof stored === "object" && !Array.isArray(stored)) return stored;
    } catch (e) { /* unavailable or corrupt: start fresh */ }
    return {};
  }

  var reacted = loadReacted(); // comment id -> [emoji, ...] this browser has added

  function saveReacted() {
    try { localStorage.setItem(REACTED_STORAGE_KEY, JSON.stringify(reacted)); } catch (e) { /* in-memory only */ }
  }

  function hasReacted(commentId, emoji) {
    return Array.isArray(reacted[commentId]) && reacted[commentId].indexOf(emoji) !== -1;
  }

  function setReacted(commentId, emoji, on) {
    var list = (Array.isArray(reacted[commentId]) ? reacted[commentId] : []).filter(function (e) { return e !== emoji; });
    if (on) list.push(emoji);
    if (list.length) reacted[commentId] = list;
    else delete reacted[commentId];
    saveReacted();
  }

  function formatReactionCount(n) {
    return n > MAX_DISPLAY_COUNT ? MAX_DISPLAY_COUNT + "+" : String(n);
  }

  function reactionButton(className, emoji, text, ariaLabel, pressed) {
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = className;
    btn.dataset.emoji = emoji;
    btn.textContent = text;
    btn.setAttribute("aria-label", ariaLabel);
    btn.setAttribute("aria-pressed", pressed ? "true" : "false");
    return btn;
  }

  // (Re)builds the pills, the "+☺" button and the picker for one comment.
  // Preserves whether the picker was open, since this also runs after every
  // optimistic update.
  function renderReactions(el, c) {
    var pickerOpen = el.classList.contains("is-picking");
    var counts = c.reactions || {};
    el.textContent = "";

    // First in DOM order so that, where it sits in the flow (accessibility
    // mode), keyboard order matches its visual place before the pills.
    var add = document.createElement("button");
    add.type = "button";
    add.className = "reaction-add";
    add.textContent = "+😀";
    add.setAttribute("aria-label", "Add a reaction");
    add.setAttribute("aria-haspopup", "true");
    add.setAttribute("aria-expanded", pickerOpen ? "true" : "false");
    el.appendChild(add);

    REACTIONS.forEach(function (r) {
      var n = counts[r.emoji];
      if (!(n > 0)) return;
      var mine = hasReacted(c.id, r.emoji);
      el.appendChild(reactionButton(
        "reaction-pill",
        r.emoji,
        r.emoji + " " + formatReactionCount(n),
        r.label + ", " + n + (n === 1 ? " reaction" : " reactions") + (mine ? ", including yours" : ""),
        mine
      ));
    });

    var picker = document.createElement("span");
    picker.className = "reaction-picker";
    picker.setAttribute("role", "group");
    picker.setAttribute("aria-label", "Choose a reaction");
    picker.hidden = !pickerOpen;
    REACTIONS.forEach(function (r) {
      picker.appendChild(reactionButton("reaction-option", r.emoji, r.emoji, r.label, hasReacted(c.id, r.emoji)));
    });
    el.appendChild(picker);
  }

  function setPickerOpen(el, open) {
    el.classList.toggle("is-picking", open);
    el.querySelector(".reaction-picker").hidden = !open;
    el.querySelector(".reaction-add").setAttribute("aria-expanded", open ? "true" : "false");
  }

  function refreshReactions(commentId) {
    var el = threadList.querySelector('[data-reactions-for="' + commentId + '"]');
    if (!el || !commentsById[commentId]) return;

    // Rebuilding drops keyboard focus, so remember what had it and re-find it.
    var active = el.contains(document.activeElement) ? document.activeElement : null;
    var selector = active && (active.dataset.emoji
      ? "." + active.className.split(" ")[0] + '[data-emoji="' + active.dataset.emoji + '"]'
      : ".reaction-add");
    renderReactions(el, commentsById[commentId]);
    if (selector) (el.querySelector(selector) || el.querySelector(".reaction-add")).focus();
  }

  function adjustCount(c, emoji, delta) {
    c.reactions = c.reactions || {};
    c.reactions[emoji] = Math.max((c.reactions[emoji] || 0) + delta, 0);
    if (!c.reactions[emoji]) delete c.reactions[emoji];
  }

  // Adds the reaction if this browser hasn't yet, otherwise takes it back.
  // Updates optimistically, then trusts the server's count (or rolls back).
  function toggleReaction(c, emoji) {
    var key = c.id + "|" + emoji;
    if (reactionsInFlight[key]) return;
    reactionsInFlight[key] = true;

    var adding = !hasReacted(c.id, emoji);
    setReacted(c.id, emoji, adding);
    adjustCount(c, emoji, adding ? 1 : -1);
    refreshReactions(c.id);

    fetch(apiBase + "/api/reactions", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ comment_id: c.id, emoji: emoji, action: adding ? "add" : "remove" })
    })
      .then(function (res) {
        if (!res.ok) throw new Error("request failed");
        return res.json();
      })
      .then(function (result) {
        if (typeof result.count === "number") {
          c.reactions = c.reactions || {};
          if (result.count > 0) c.reactions[emoji] = result.count;
          else delete c.reactions[emoji];
        }
      })
      .catch(function () {
        setReacted(c.id, emoji, !adding);
        adjustCount(c, emoji, adding ? -1 : 1);
      })
      .then(function () {
        delete reactionsInFlight[key];
        refreshReactions(c.id);
      });
  }

  threadList.addEventListener("click", function (e) {
    var control = e.target.closest(".reaction-pill, .reaction-option, .reaction-add");
    if (!control) return;
    // Re-rendering detaches the clicked button, which would make the
    // document-level click handler below think the click was outside the
    // thread popover and close it.
    e.stopPropagation();

    var el = control.closest(".comment-reactions");
    var c = commentsById[el.dataset.reactionsFor];
    if (!c) return;

    if (control.classList.contains("reaction-add")) {
      setPickerOpen(el, !el.classList.contains("is-picking"));
      return;
    }

    var emoji = control.dataset.emoji;
    var fromPicker = control.classList.contains("reaction-option");
    if (fromPicker) setPickerOpen(el, false);
    toggleReaction(c, emoji);

    // The picker just closed, so its button is hidden; focus "+☺" instead
    // (refreshReactions keeps focus on a clicked pill, or falls back to it
    // when that pill disappeared).
    if (fromPicker) el.querySelector(".reaction-add").focus();
  });

  threadList.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var el = e.target.closest(".comment-reactions.is-picking");
    if (!el) return;
    e.stopPropagation();
    setPickerOpen(el, false);
    el.querySelector(".reaction-add").focus();
  });

  function formatTime(iso) {
    var d = new Date(iso);
    if (isNaN(d.getTime())) return "";
    return d.toLocaleString(undefined, {
      year: "numeric", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit"
    });
  }

  // Opens the comment form pre-filled with a given anchor (either a live
  // text selection, or -- when replying from a thread popover -- the anchor
  // of whichever comment is primary for that highlight).
  function openCommentForm(info) {
    pendingSelection = info;
    if (info.quoteHTML) formQuote.innerHTML = info.quoteHTML;
    else formQuote.textContent = info.quote;
    positionAt(formDialog, info.rect);
    hidePopover();
    hideThread();
    formDialog.hidden = false;
    clampIntoViewport(formDialog);
    form.querySelector("#comment-name").focus();
  }

  // --- selection handling -------------------------------------------

  function currentSelectionInfo() {
    var sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) return null;
    var range = sel.getRangeAt(0);
    if (!article.contains(range.commonAncestorContainer)) return null;
    if (rangeSpansMultipleBlocks(range)) return null;

    var startOffset = textOffsetOf(article, range.startContainer, range.startOffset);
    var endOffset = textOffsetOf(article, range.endContainer, range.endOffset);
    if (endOffset <= startOffset) return null;

    var fullText = article.textContent;
    var rawQuote = fullText.slice(startOffset, endOffset);
    var quote = rawQuote.trim();
    if (!quote) return null;

    // Keep offsets in sync with the trimmed quote so prefix/suffix line up
    // exactly with it when re-anchoring later.
    startOffset += rawQuote.indexOf(quote);
    endOffset = startOffset + quote.length;

    var trimmedRange = rangeFromOffsets(article, startOffset, endOffset);

    return {
      quote: quote,
      quoteHTML: trimmedRange ? quoteHTMLFrom(trimmedRange) : null,
      prefix: fullText.slice(Math.max(0, startOffset - CONTEXT_LEN), startOffset),
      suffix: fullText.slice(endOffset, endOffset + CONTEXT_LEN),
      rect: range.getBoundingClientRect()
    };
  }

  function showPopoverForCurrentSelection() {
    if (!formDialog.hidden) return; // don't interrupt an open form
    var info = currentSelectionInfo();
    if (!info) {
      hidePopover();
      return;
    }
    pendingSelection = info;
    popover.classList.toggle("is-below", isTouchDevice);
    positionAt(popover, info.rect, isTouchDevice ? "bottom" : "top");
    popover.hidden = false;
  }

  document.addEventListener("mouseup", showPopoverForCurrentSelection);

  // Use "selectionchange" to capture touch device selection. This fires
  // throughout that drag (and on mouse selections too), so debounce it and
  // treat a pause as the selection having settled.
  var selectionChangeTimer = null;
  document.addEventListener("selectionchange", function () {
    clearTimeout(selectionChangeTimer);
    selectionChangeTimer = setTimeout(showPopoverForCurrentSelection, 250);
  });

  popoverTrigger.addEventListener("click", function () {
    if (!pendingSelection) return;
    openCommentForm(pendingSelection);
  });

  formCancel.addEventListener("click", hideForm);

  article.addEventListener("click", function (e) {
    var mark = e.target.closest("mark.comment-highlight");
    if (mark) {
      e.stopPropagation();
      showThreadFor(mark);
    }
  });

  article.addEventListener("mouseover", function (e) {
    var mark = e.target.closest("mark.comment-highlight");
    setHoverGroup(mark ? mark.dataset.primaryCommentId : null);
  });

  article.addEventListener("mouseout", function (e) {
    var to = e.relatedTarget;
    if (to && to.closest && to.closest("mark.comment-highlight")) return; // mouseover on the new mark will take over
    setHoverGroup(null);
  });

  document.addEventListener("click", function (e) {
    if (e.target.closest("mark.comment-highlight")) return;

    // A left-click text selection ends with a native "click" event fired on
    // mouseup's target; without this check that click immediately dismisses
    // the popover this same interaction just opened.
    var sel = window.getSelection();
    var hasActiveSelection = sel && !sel.isCollapsed && article.contains(sel.anchorNode);

    if (!root.contains(e.target) && !article.contains(e.target)) {
      hideAll();
    } else if (!hasActiveSelection && !popover.contains(e.target) && !formDialog.contains(e.target) && e.target !== popoverTrigger) {
      hidePopover();
    }
    if (!threadPopover.contains(e.target)) hideThread();
  });

  threadClose.addEventListener("click", hideThread);

  threadReply.addEventListener("click", function () {
    if (!currentThreadMark) return;
    var primary = commentsById[currentThreadMark.dataset.primaryCommentId];
    if (!primary) return;
    openCommentForm({
      quote: primary.quote,
      quoteHTML: quoteHTMLForCommentId(primary.id),
      prefix: primary.prefix,
      suffix: primary.suffix,
      rect: currentThreadMark.getBoundingClientRect()
    });
  });

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (!pendingSelection) return;

    var data = new FormData(form);
    var payload = {
      post_slug: postSlug,
      name: (data.get("name") || "").toString().trim(),
      body: (data.get("body") || "").toString().trim(),
      website: (data.get("website") || "").toString(), // honeypot
      quote: pendingSelection.quote,
      prefix: pendingSelection.prefix,
      suffix: pendingSelection.suffix
    };

    if (!payload.name || !payload.body) return;

    formStatus.textContent = "Posting…";
    delete formStatus.dataset.state;
    formSubmit.disabled = true;

    fetch(apiBase + "/api/comments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    })
      .then(function (res) {
        if (!res.ok) throw new Error("request failed");
        return res.json();
      })
      .then(function (created) {
        formStatus.textContent = "Thank you for commenting!";
        formStatus.dataset.state = "success";
        allComments.push(created);
        renderAll();
        window.getSelection().removeAllRanges();
        setTimeout(hideForm, 2000);
      })
      .catch(function () {
        formStatus.textContent = "Something went wrong. Please try again :(";
        formStatus.dataset.state = "error";
        formSubmit.disabled = false;
      });
  });

  // --- initial load -----------------------------------------------------

  fetch(apiBase + "/api/comments?slug=" + encodeURIComponent(postSlug))
    .then(function (res) { return res.ok ? res.json() : []; })
    .then(function (comments) {
      if (Array.isArray(comments) && comments.length) {
        allComments = allComments.concat(comments);
        renderAll();
      }
    })
    .catch(function () { /* comments are non-critical; fail silently */ });

  // This initial fetch/renderAll() above normally runs moments after page
  // load. On an encrypted post, `article` (.entry-content) is still empty
  // at that point -- nothing has been unlocked yet -- so every comment
  // fails to anchor and renderAll() silently no-ops. Nothing re-triggers it
  // once the real text shows up, so existing comments would otherwise never
  // appear. encrypted-post.js calls this once it reveals the decrypted
  // content.
  window.refreshCommentHighlights = renderAll;
})();
