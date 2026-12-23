// Runs the browser script against a small stand-in for the composer's DOM
import { readFileSync } from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { describe, expect, it } from "vitest";

const source = readFileSync(path.join(import.meta.dirname, "composer.js"), "utf8");

function element(extra = {}) {
  const listeners = {};
  const classes = new Set();
  return {
    value: "",
    textContent: "",
    style: {},
    dataset: {},
    scrollHeight: 0,
    listeners,
    addEventListener: (type, fn) => (listeners[type] = fn),
    replaceChildren: () => {},
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, on) => (on ? classes.add(c) : classes.delete(c)),
      contains: (c) => classes.has(c),
    },
    ...extra,
  };
}

// A submit button with its own label, as views/index.pug renders them
function button(text) {
  const label = element({ textContent: text });
  return element({ disabled: false, label, querySelector: () => label });
}

// A photo slot: a file input, its alt text and the warning
function photoSlot() {
  const parts = {
    "[data-photo-file]": element({ files: [] }),
    "[data-photo-alt]": element(),
    "[data-alt-warning]": element({ hidden: true }),
  };
  return element({ parts, querySelector: (selector) => parts[selector] });
}

function composer(counterData = [], { ai = false, photos = [] } = {}) {
  const els = {
    "#note": element(),
    "#title": element(),
    "#tags": element(),
    "[data-publish]": button("Publish"),
    "[data-count]": element(),
    "[data-chips]": element(),
  };
  if (ai) els["[data-suggest]"] = button("Suggest title & tags");
  const counters = counterData.map((dataset) => element({ dataset }));
  const submitted = [];
  const form = element({
    dataset: { ai: ai ? "on" : "off" },
    querySelector: (selector) => els[selector] || null,
    querySelectorAll: (selector) =>
      ({ "[data-counter]": counters, "[data-photo]": photos })[selector] || [],
    requestSubmit: (submitter) => submitted.push(submitter),
  });
  const document = {
    querySelector: (selector) => (selector === "[data-composer]" ? form : null),
    createElement: () => element(),
  };
  const window = element();
  vm.runInNewContext(source, { document, window, Intl });
  const type = (text) => {
    els["#note"].value = text;
    els["#note"].listeners.input();
  };
  const fill = (field, text) => {
    els[field].value = text;
    els[field].listeners.input();
  };
  // Returns whether the submit was stopped
  const submit = (submitter) => {
    let stopped = false;
    form.listeners.submit({ submitter, preventDefault: () => (stopped = true) });
    return stopped;
  };
  return {
    type,
    fill,
    submit,
    submitted,
    form,
    window,
    publish: els["[data-publish]"],
    suggest: els["[data-suggest]"],
    count: els["[data-count]"],
    counters,
  };
}

describe("composer actions", () => {
  it("without AI has only Publish, which publishes with an empty title and tags", () => {
    const c = composer();
    expect(c.suggest).toBeUndefined();
    expect(c.submit(c.publish)).toBe(false);
    expect(c.publish.label.textContent).toBe("Publishing…");
    expect(c.publish.classList.contains("is-busy")).toBe(true);
    // A disabled button's action isn't sent, so the pressed button stays enabled
    expect(c.publish.disabled).toBe(false);
  });

  it("with AI offers Suggest until both fields are filled in, and never relabels Publish", () => {
    const c = composer([], { ai: true });
    expect(c.suggest.disabled).toBe(false);
    c.fill("#title", "A title");
    expect(c.suggest.disabled).toBe(false);
    c.fill("#tags", "a b");
    expect(c.suggest.disabled).toBe(true);
    c.fill("#title", " ");
    expect(c.suggest.disabled).toBe(false);
    expect(c.publish.label.textContent).toBe("Publish");
    expect(c.suggest.label.textContent).toBe("Suggest title & tags");
  });

  it("shows which action is running and stops a second submit", () => {
    const c = composer([], { ai: true });
    expect(c.submit(c.suggest)).toBe(false);
    expect(c.suggest.label.textContent).toBe("Thinking…");
    expect(c.suggest.classList.contains("is-busy")).toBe(true);
    expect(c.publish.label.textContent).toBe("Publish");
    expect(c.submit(c.publish)).toBe(true);

    // Back from the bfcache, both buttons work again
    c.window.listeners.pageshow();
    expect(c.suggest.label.textContent).toBe("Suggest title & tags");
    expect(c.suggest.classList.contains("is-busy")).toBe(false);
    expect(c.submit(c.publish)).toBe(false);
    expect(c.publish.label.textContent).toBe("Publishing…");
  });

  it("publishes with ⌘↵", () => {
    const c = composer([], { ai: true });
    c.form.listeners.keydown({ key: "Enter", metaKey: true });
    expect(c.submitted).toEqual([c.publish]);
  });
});

describe("composer photos", () => {
  it("warns about a chosen photo without alt text, and never stops the submit", () => {
    const slot = photoSlot();
    const c = composer([], { photos: [slot] });
    const file = slot.parts["[data-photo-file]"];
    const alt = slot.parts["[data-photo-alt]"];
    const warning = slot.parts["[data-alt-warning]"];

    file.files = [{ name: "IMG_0001.jpg" }];
    file.listeners.change();
    expect(warning.hidden).toBe(false);
    expect(c.submit(c.publish)).toBe(false);

    alt.value = "A cat on a wall";
    alt.listeners.input();
    expect(warning.hidden).toBe(true);

    alt.value = " ";
    alt.listeners.input();
    expect(warning.hidden).toBe(false);

    file.files = [];
    file.listeners.change();
    expect(warning.hidden).toBe(true);
  });
});

// The data attributes views/index.pug renders from util/postLimits.js
const MASTODON = { counter: "Mastodon", limit: "450", unit: "characters" };
const BLUESKY = { counter: "Bluesky", limit: "300", unit: "graphemes" };

describe("composer counters", () => {
  it("updates the plain count alone when no network is connected", () => {
    const { type, count, counters } = composer([]);
    type("Hello");
    expect(count.textContent).toBe("5 characters");
    expect(counters).toEqual([]);
  });

  it("counts each network as the user types, an emoji as one Bluesky grapheme", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("👍🏽🇬🇷 hello");
    const [mastodon, bluesky] = counters;
    expect(mastodon.textContent).toBe("Mastodon 14 / 450");
    expect(bluesky.textContent).toBe("Bluesky 8 / 300");
    expect(bluesky.classList.contains("is-over")).toBe(false);
  });

  it("counts line breaks as the form submits them (CRLF) for Mastodon", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("a\nb");
    expect(counters[0].textContent).toBe("Mastodon 4 / 450");
    expect(counters[1].textContent).toBe("Bluesky 3 / 300");
  });

  it("warns past a limit and clears the warning when the note is short again", () => {
    const { type, counters } = composer([MASTODON, BLUESKY]);
    type("😀".repeat(301));
    const [mastodon, bluesky] = counters;
    expect(mastodon.textContent).toBe("Mastodon 602 / 450 · will be shortened");
    expect(mastodon.classList.contains("is-over")).toBe(true);
    expect(bluesky.textContent).toBe("Bluesky 301 / 300 · will be shortened");
    expect(bluesky.classList.contains("is-over")).toBe(true);

    type("😀".repeat(300));
    expect(bluesky.textContent).toBe("Bluesky 300 / 300");
    expect(bluesky.classList.contains("is-over")).toBe(false);
  });
});
