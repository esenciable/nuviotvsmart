// Stale-config guard: the portal retires hosts and a retired one answers
// `portal200001` to EVERY client. Before the guard, every failing call opened
// its own recovery round (three rounds in four seconds were measured on the
// device). The guard opens ONE window per client: the first detection carries
// the attempt, every call inside the window fails immediately with the typed
// error and never touches the portal, and the window reopens after the TTL or
// when the config/hosts change. Time is INJECTED — no Date.now() in the paths
// under test. No network in any test.
import test from "node:test";
import assert from "node:assert/strict";

import { createMagisCrypto } from "../js/core/magis/magisCrypto.js";
import { createMagisPortal, MagisPortalError } from "../js/core/magis/magisPortal.js";
import { createMagisSession, MAGIS_SN_SALT } from "../js/core/magis/magisSession.js";
import {
  MAGIS_STALE_CONFIG_CODE,
  MAGIS_STALE_CONFIG_GUARDED_USER_TEXT,
  MAGIS_STALE_CONFIG_USER_TEXT,
  MAGIS_STALE_CONFIG_WINDOW_MS,
  MagisStaleConfigError,
  createStaleConfigGuard,
  describeMagisFailure
} from "../js/core/magis/magisStaleConfig.js";

const CONFIG = {
  hosts: ["retired.example", "retired2.example"],
  appId: "com.android.msandroid",
  apkVersion: "49902",
  apkVerHeader: "43404",
  spkgVer: "2025-08-07 05:40:11_36_16_",
  threeDesKeyHex: "e7af1ed7de1ffddd7bd3fe37ebdffde9ef3fe1ae39edfeb8"
};
const crypto = createMagisCrypto({ threeDesKeyHex: CONFIG.threeDesKeyHex });

function retiredTransport({ calls = [] } = {}) {
  const transport = async ({ host, path }) => {
    calls.push({ host, path });
    return {
      status: 200,
      bodyText: JSON.stringify({
        returnCode: MAGIS_STALE_CONFIG_CODE,
        errorMessage: "版本已停止使用"
      })
    };
  };
  return { transport, calls };
}

function okTransport({ calls = [], answer = { userId: "u1", userToken: "ut1", snToken: "tok" } } = {}) {
  const transport = async ({ host, path }) => {
    calls.push({ host, path });
    return { status: 200, bodyText: JSON.stringify({ returnCode: "", data: crypto.encryptPayload(answer) }) };
  };
  return { transport, calls };
}

test("guard: two calls inside the window run ONE recovery and the second fails fast", async () => {
  let clock = 1_000_000;
  const { transport, calls } = retiredTransport();
  const portal = createMagisPortal({ config: CONFIG, transport, now: () => clock });

  await assert.rejects(
    () => portal.call("v3/snToken", {}),
    (error) => {
      assert.ok(error instanceof MagisStaleConfigError, "the stale answer is the typed error");
      assert.equal(error.returnCode, MAGIS_STALE_CONFIG_CODE);
      assert.equal(error.guarded, false, "the first detection is the one that may recover");
      assert.equal(error.userMessage, MAGIS_STALE_CONFIG_USER_TEXT);
      return true;
    }
  );
  assert.equal(calls.length, 1, "the first detection hits the portal once");

  clock += 4_000;
  await assert.rejects(
    () => portal.call("v3/snToken", {}),
    (error) => {
      assert.ok(error instanceof MagisStaleConfigError);
      assert.equal(error.guarded, true, "inside the window the guard is active");
      assert.equal(error.userMessage, MAGIS_STALE_CONFIG_GUARDED_USER_TEXT);
      assert.match(error.userMessage, /desactualizado/);
      assert.match(error.userMessage, /reintentar|reintentará/);
      assert.equal(error.retryAfterMs, MAGIS_STALE_CONFIG_WINDOW_MS - 4_000);
      return true;
    }
  );
  assert.equal(calls.length, 1, "the guarded call never touches the portal");
});

test("guard: past the TTL the portal is attempted again", async () => {
  let clock = 5_000_000;
  const { transport, calls } = retiredTransport();
  const portal = createMagisPortal({ config: CONFIG, transport, now: () => clock });

  await assert.rejects(() => portal.call("v3/snToken", {}), () => true);
  assert.equal(calls.length, 1);

  clock += MAGIS_STALE_CONFIG_WINDOW_MS;
  await assert.rejects(
    () => portal.call("v3/snToken", {}),
    (error) => error.guarded === false && error.retryAfterMs === MAGIS_STALE_CONFIG_WINDOW_MS
  );
  assert.equal(calls.length, 2, "an expired window allows exactly one new attempt");
});

test("guard: a different config/hosts inside the window allows a new attempt", async () => {
  let clock = 9_000_000;
  const { transport, calls } = retiredTransport();
  const config = { ...CONFIG, hosts: [...CONFIG.hosts] };
  const portal = createMagisPortal({ config, transport, now: () => clock });

  await assert.rejects(() => portal.call("v3/snToken", {}), () => true);
  assert.equal(calls.length, 1);

  config.hosts = ["fresh.example"];
  await assert.rejects(
    () => portal.call("v3/snToken", {}),
    (error) => {
      assert.equal(error.guarded, false, "new hosts reopen the attempt");
      return true;
    }
  );
  assert.equal(calls.length, 2);
  assert.equal(calls[1].host, "fresh.example", "the retry talks to the new host");
});

test("guard: the window is per client, not a process-wide switch", async () => {
  let clock = 11_000_000;
  const now = () => clock;
  const first = retiredTransport();
  const second = retiredTransport();
  const a = createMagisPortal({ config: CONFIG, transport: first.transport, now });
  const b = createMagisPortal({ config: CONFIG, transport: second.transport, now });

  await assert.rejects(() => a.call("v3/snToken", {}), () => true);
  await assert.rejects(
    () => b.call("v3/snToken", {}),
    (error) => error.guarded === false
  );
  assert.equal(second.calls.length, 1, "another client is not blocked by someone else's window");
});

test("guard: an injected guard is shared by every portal of the app client", async () => {
  let clock = 13_000_000;
  const guard = createStaleConfigGuard({ now: () => clock });
  const first = retiredTransport();
  const second = retiredTransport();
  const a = createMagisPortal({ config: CONFIG, transport: first.transport, now: () => clock, staleGuard: guard });
  const b = createMagisPortal({ config: CONFIG, transport: second.transport, now: () => clock, staleGuard: guard });

  await assert.rejects(() => a.call("v3/snToken", {}), () => true);
  clock += 1_000;
  await assert.rejects(
    () => b.call("v3/snToken", {}),
    (error) => error.guarded === true
  );
  assert.equal(second.calls.length, 0, "the shared window blocks a rebuilt portal too");
});

test("guard: an ordinary portal error neither opens the window nor becomes the stale copy", async () => {
  let clock = 15_000_000;
  const calls = [];
  const transport = async ({ host, path }) => {
    calls.push({ host, path });
    return { status: 200, bodyText: JSON.stringify({ returnCode: "aaa100027", errorMessage: "expired" }) };
  };
  const portal = createMagisPortal({ config: CONFIG, transport, now: () => clock });

  await assert.rejects(
    () => portal.call("v3/snToken", {}),
    (error) => {
      assert.ok(error instanceof MagisPortalError);
      assert.equal(error.name, "MagisPortalError");
      assert.equal(error.returnCode, "aaa100027");
      return true;
    }
  );
  assert.equal(describeMagisFailure(await rejectionOf(() => portal.call("v3/snToken", {}))).includes("desactualizado"), false);
  assert.equal(calls.length, 2, "an expired token keeps the existing retry path open");
  const second = await rejectionOf(() => portal.call("v3/snToken", {}));
  assert.equal(second.guarded, undefined, "the stale window never opened");
  assert.equal(describeMagisFailure(second).includes("desactualizado"), false);
});

// Preserve: the happy path and the failover between hosts still behave exactly
// as measured — the guard only reads its own window.
test("preserve: the happy path still mints a session and returns the decrypted payload", async () => {
  let clock = 17_000_000;
  const calls = [];
  const transport = async ({ host, path }) => {
    calls.push({ host, path });
    const answer = path === "v3/snToken" ? { snToken: "tok123" } : { userId: "u1", userToken: "ut1" };
    return { status: 200, bodyText: JSON.stringify({ returnCode: "", data: crypto.encryptPayload(answer) }) };
  };
  const portal = createMagisPortal({ config: CONFIG, transport, now: () => clock });
  const stored = [];
  const session = createMagisSession({
    portal,
    config: CONFIG,
    persistence: { load: () => null, save: (state) => stored.push(state), clear: () => {} },
    random: () => 0.5
  });

  const state = await session.getOrCreate();
  assert.equal(state.userToken, "ut1");
  assert.equal(state.sn, crypto.md5Hex("tok123" + MAGIS_SN_SALT));
  assert.equal(calls.length, 2);
  assert.equal(calls[0].host, CONFIG.hosts[0]);
});

test("preserve: transport errors still fail over to the next host", async () => {
  let clock = 19_000_000;
  const seen = [];
  const transport = async ({ host }) => {
    seen.push(host);
    if (host === CONFIG.hosts[0]) throw new Error("socket hang up");
    return { status: 200, bodyText: JSON.stringify({ returnCode: "", data: crypto.encryptPayload({ ok: true }) }) };
  };
  const portal = createMagisPortal({ config: CONFIG, transport, now: () => clock });
  assert.deepEqual(await portal.call("v3/snToken", {}), { ok: true });
  assert.deepEqual(seen, [CONFIG.hosts[0], CONFIG.hosts[1]]);
});

test("message: describeMagisFailure turns the retired-host answer into readable copy", () => {
  assert.equal(
    describeMagisFailure({ returnCode: MAGIS_STALE_CONFIG_CODE, errorMessage: "版本已停止使用" }),
    MAGIS_STALE_CONFIG_USER_TEXT
  );
  assert.equal(
    describeMagisFailure(new MagisStaleConfigError({ guarded: true })),
    MAGIS_STALE_CONFIG_GUARDED_USER_TEXT
  );
  assert.equal(
    describeMagisFailure(new Error("Magis portal error portal200001: 版本已停止使用")).includes("版本已停止使用"),
    false,
    "the raw measured answer never reaches the user"
  );
  assert.equal(describeMagisFailure(new Error("portal unreachable")), "portal unreachable");
  assert.equal(describeMagisFailure("no cdn answered"), "no cdn answered");
});

async function rejectionOf(fn) {
  try {
    await fn();
    return null;
  } catch (error) {
    return error;
  }
}
