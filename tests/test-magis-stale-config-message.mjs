// Visible stale-config message: the retired-host answer must reach the panel as
// readable copy — never the raw measured `版本已停止使用`, never an empty list and
// never a generic connection error. It is checked at the two seams the screens
// read: the repository `detail` and the panels themselves (Live TV + Deportes).
import test from "node:test";
import assert from "node:assert/strict";

import {
  MAGIS_STALE_CONFIG_CODE,
  MAGIS_STALE_CONFIG_GUARDED_USER_TEXT,
  MAGIS_STALE_CONFIG_USER_TEXT,
  MagisStaleConfigError
} from "../js/core/magis/magisStaleConfig.js";
import { createLiveRepository } from "../js/data/repository/liveRepository.js";
import { createLiveScreenMethods02 } from "../js/ui/screens/live/liveScreenMethods-02-render.js";
import { createSportsScreenMethods02 } from "../js/ui/screens/sports/sportsScreenMethods-02-render.js";

const CATEGORIES = [{ columnId: 101, name: "News", code: "news", free: true }];
const RAW_DETAIL = "Magis portal error portal200001: 版本已停止使用";

// The repository's stale recovery drops the persisted session, and LocalStore
// reads `localStorage` directly: install the minimal storage the browser/TV
// always has so the recovery path runs exactly as it does on the device.
const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear()
};

function staleError({ guarded = false } = {}) {
  return new MagisStaleConfigError({ errorMessage: "版本已停止使用", guarded });
}

function failingLiveClient(error) {
  return {
    async listCategories() {
      throw error;
    },
    async listChannels() {
      throw error;
    },
    async resolveChannel() {
      throw error;
    }
  };
}

test("repository: a stale-host failure becomes readable copy in the detail", async () => {
  const repository = createLiveRepository({ live: failingLiveClient(staleError()) });
  const categories = await repository.listCategories({});
  assert.equal(categories.status, "error");
  assert.ok(categories.detail.includes(MAGIS_STALE_CONFIG_USER_TEXT), categories.detail);
  assert.equal(categories.detail.includes("版本已停止使用"), false);

  const channels = await repository.listChannels({ columnId: 101 });
  assert.equal(channels.status, "error");
  assert.equal(channels.detail, MAGIS_STALE_CONFIG_USER_TEXT);

  const resolved = await repository.resolveChannel("magis:live:cnn");
  assert.equal(resolved.status, "error");
  assert.equal(resolved.detail, MAGIS_STALE_CONFIG_USER_TEXT);
});

test("repository: an active guard says the service is outdated and will be retried", async () => {
  const repository = createLiveRepository({ live: failingLiveClient(staleError({ guarded: true })) });
  const categories = await repository.listCategories({});
  assert.equal(categories.status, "error");
  assert.ok(categories.detail.includes(MAGIS_STALE_CONFIG_GUARDED_USER_TEXT), categories.detail);
  assert.match(categories.detail, /desactualizado/);
  assert.match(categories.detail, /reintentar/);
  assert.equal(categories.detail.includes("版本已停止使用"), false);
});

test("repository: an ordinary failure keeps its own detail (no re-wording)", async () => {
  const repository = createLiveRepository({
    live: failingLiveClient(new Error("portal unreachable"))
  });
  const categories = await repository.listCategories({});
  assert.equal(categories.status, "error");
  assert.ok(categories.detail.includes("portal unreachable"));
});

test("repository: the stale recovery runs ONCE per guard window and the retry uses the rebuilt client", async () => {
  let built = 0;
  const buildClient = async () => {
    built += 1;
    const first = built === 1;
    return {
      live: {
        async listCategories() {
          if (first) throw staleError();
          return CATEGORIES;
        },
        async listChannels() {
          return [];
        },
        async resolveChannel() {
          return { url: "https://media.invalid/a.m3u8", headers: {} };
        }
      },
      refreshSession: async () => {}
    };
  };
  const repository = createLiveRepository({ createClient: buildClient });
  const categories = await repository.listCategories({});
  assert.equal(categories.status, "success", "the single retry talks to the rebuilt client");
  assert.equal(categories.data.length, CATEGORIES.length);
  assert.equal(built, 2, "the recovery rebuilt the client exactly once");
});

test("repository: a guarded failure inside the window fails fast with no second rebuild", async () => {
  let built = 0;
  const buildClient = async () => {
    built += 1;
    return {
      live: {
        async listCategories() {
          throw staleError({ guarded: true });
        },
        async listChannels() {
          throw staleError({ guarded: true });
        },
        async resolveChannel() {
          throw staleError({ guarded: true });
        }
      },
      refreshSession: async () => {}
    };
  };
  const repository = createLiveRepository({ createClient: buildClient });
  const first = await repository.listCategories({});
  const second = await repository.listChannels({ columnId: 101 });
  assert.ok(first.detail.includes(MAGIS_STALE_CONFIG_GUARDED_USER_TEXT), first.detail);
  assert.equal(second.detail, MAGIS_STALE_CONFIG_GUARDED_USER_TEXT);
  assert.equal(built, 1, "the guard blocks every further recovery inside the window");
});

test("Live panel: the stale-config copy reaches the channel-list detail", () => {
  const screen = createLiveScreenMethods02();
  screen.categoriesLoading = false;
  screen.categoriesError = RAW_DETAIL;
  const categoriesHtml = screen.renderChannelList();
  assert.match(categoriesHtml, /live-panel-error/);
  assert.ok(categoriesHtml.includes(MAGIS_STALE_CONFIG_USER_TEXT));
  assert.equal(categoriesHtml.includes("版本已停止使用"), false);

  screen.categoriesError = "";
  screen.channelsLoading = false;
  screen.channelsError = RAW_DETAIL;
  const channelsHtml = screen.renderChannelList();
  assert.ok(channelsHtml.includes(MAGIS_STALE_CONFIG_USER_TEXT));
  assert.equal(channelsHtml.includes("版本已停止使用"), false);
});

test("Live panel: a non-Magis panel error is shown as-is", () => {
  const screen = createLiveScreenMethods02();
  screen.categoriesLoading = false;
  screen.categoriesError = "premiumtv: playlist unreachable";
  const html = screen.renderChannelList();
  assert.ok(html.includes("premiumtv: playlist unreachable"));
});

function sportsScreen(state = {}) {
  const screen = createSportsScreenMethods02();
  const container = {
    innerHTML: "",
    querySelectorAll: () => [],
    querySelector: () => null
  };
  Object.assign(screen, {
    container,
    loading: false,
    error: "",
    notice: "",
    sourcePicker: null,
    sections: [],
    finishedExpanded: false,
    scheduleEvents: [],
    dayChips: [],
    dayKey: "0",
    focusZone: "header",
    headerRow: 0,
    headerIndex: 7,
    rowIndex: 0,
    ...state
  });
  return { screen, container };
}

test("Sports panel: the stale-config copy reaches the list error detail", () => {
  const { screen, container } = sportsScreen({ error: RAW_DETAIL });
  screen.render({ preserveFocus: false });
  assert.match(container.innerHTML, /sports-state is-error/);
  assert.ok(container.innerHTML.includes(MAGIS_STALE_CONFIG_USER_TEXT));
  assert.equal(container.innerHTML.includes("版本已停止使用"), false);
});

test("Sports panel: the active guard copy reaches the list error detail", () => {
  const { screen, container } = sportsScreen({
    error: new MagisStaleConfigError({ guarded: true })
  });
  screen.render({ preserveFocus: false });
  assert.match(container.innerHTML, /sports-state is-error/);
  assert.ok(container.innerHTML.includes(MAGIS_STALE_CONFIG_GUARDED_USER_TEXT));
});

test("Sports panel: the stale-config copy reaches the notice detail of a failed resolve", () => {
  const { screen, container } = sportsScreen({
    notice: `${"No hay señal para este partido"}: ${RAW_DETAIL}`
  });
  screen.render({ preserveFocus: false });
  assert.match(container.innerHTML, /sports-notice/);
  assert.ok(container.innerHTML.includes(MAGIS_STALE_CONFIG_USER_TEXT));
});

test("Sports panel: a load error with a portal code never renders the raw measured answer", () => {
  const { screen, container } = sportsScreen({
    error: `junk ${MAGIS_STALE_CONFIG_CODE} 版本已停止使用`
  });
  screen.render({ preserveFocus: false });
  assert.ok(container.innerHTML.includes(MAGIS_STALE_CONFIG_USER_TEXT));
  assert.equal(container.innerHTML.includes("版本已停止使用"), false);
});
