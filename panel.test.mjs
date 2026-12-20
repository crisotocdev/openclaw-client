import assert from "node:assert/strict";
import test from "node:test";
import { command, parseHelp, parseStatus, verify } from "./api.ts";
import { fromHelp, loadCatalog, policy } from "./catalog.ts";
import { emptyHistory, migrateHistory, readHistory, record } from "./history.ts";

test("V3 conserva argumentos, distingue variantes y registra el último resultado", () => {
  const line = 'PS Get-Process "A  b"';
  let h = record(emptyHistory(), ' ps   Get-Process "A  b" ', true, 1);
  h = record(h, "PS Get-Process", true, 2);
  h = record(h, line, false, 3);
  assert.deepEqual(h.recent, [line, "PS Get-Process"]);
  assert.deepEqual(h.stats[0], {
    id: line, commandLine: line, command: "PS", argument: 'Get-Process "A  b"',
    count: 2, lastUsedAt: 3, lastResultOk: false,
  });
  assert.deepEqual(readHistory(JSON.stringify(h)), h);
});

test("listas antiguas y V2 conservan comandos fuera del catálogo, orden y contadores", () => {
  const old = readHistory('["ping","PING","PS Get-Process"]');
  assert.deepEqual(old.recent, ["PING", "PS Get-Process"]);
  const h = readHistory(JSON.stringify({
    stats: [{ command: "custom", count: 4, lastUsedAt: 8 },
      { command: "CUSTOM", count: 3, lastUsedAt: 10 }],
    recent: ["PING", "custom"],
  }));
  assert.equal(h.stats[0].count, 7);
  assert.equal(h.stats[0].lastUsedAt, 10);
  assert.equal(h.stats[0].lastResultOk, null);
  assert.deepEqual(h.recent, ["PING", "CUSTOM"]);
});

test("la clave anterior solo se elimina después de persistir V3", async () => {
  const keys = new Map([["old", '["PING"]']]);
  const store = {
    getItem: async key => keys.get(key) ?? null,
    setItem: async () => { throw new Error("sin espacio"); },
    removeItem: async key => keys.delete(key),
  };
  await assert.rejects(migrateHistory(store, "new", "old"), /sin espacio/);
  assert.equal(keys.get("old"), '["PING"]');
  store.setItem = async (key, val) => keys.set(key, val);
  await migrateHistory(store, "new", "old");
  assert.equal(keys.has("old"), false);
  assert.equal(JSON.parse(keys.get("new")).version, 3);
  for (const raw of ["{", '{"stats":[{}],"recent":[]}', '{"version":4,"stats":[],"recent":[]}']) {
    keys.set("new", raw);
    await assert.rejects(migrateHistory(store, "new", "old"));
    assert.equal(keys.get("new"), raw);
  }
});

test("HELP, roles, confirmación y fallback del adaptador opcional", async () => {
  const help = parseHelp('{"user":["ping","PING"],"admin":["ps","NOTA"]}');
  const items = await loadCatalog(async () => help, async () => { throw new Error("404"); });
  assert.deepEqual(items, fromHelp(help));
  assert.equal(policy("ping", items).confirm, false);
  assert.equal(policy("ps", items).sensitive, true);
  assert.equal(policy("NOTA", items).confirm, true);
  assert.equal(policy("unknown", items).confirm, true);
  const structured = [{ ...items[0], requiresConfirmation: true }];
  const result = await loadCatalog(() => assert.fail(), async () => structured);
  assert.equal(policy("PING", result).confirm, true);
});

test("STATUS parcial y formatos anidados inválidos", () => {
  assert.deepEqual(parseStatus('{"cpu":0,"uptime":"2h"}'), { cpu: 0, uptime: "2h" });
  assert.throws(() => parseStatus('{"cpu":"?"}'), { kind: "invalid" });
  assert.throws(() => parseHelp('{"user":[]}'), { kind: "invalid" });
});

const base = "https://example.invalid/";
const token = "test";
test("contratos POST y variantes de verificación", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url, options.method, JSON.parse(options.body)]);
    return Response.json(calls.length === 1 ? { response: "TOKEN_OK" } : { ok: true, response: "PONG" });
  });
  await verify(base, { token });
  await verify(base, { token });
  const data = await command(base, { token, message: "PING" });
  assert.equal(data.response, "PONG");
  assert.deepEqual(calls[0], [base + "auth/verify", "POST", { token }]);
  assert.deepEqual(calls[2], [base + "cmd", "POST", { token, message: "PING" }]);
});

for (const [status, kind] of [[401, "unauthorized"], [403, "forbidden"], [500, "server"], [200, "invalid"]]) {
  test("clasifica HTTP " + status + " incluso con texto no JSON", async t => {
    t.mock.method(globalThis, "fetch", async () => new Response("token", { status }));
    await assert.rejects(verify(base, { token }), { kind });
  });
}

test("fallo de red no se interpreta como rechazo de token", async t => {
  t.mock.method(globalThis, "fetch", async () => { throw new Error("token"); });
  await assert.rejects(verify(base, { token }), { kind: "offline" });
});

test("timeout aborta la petición", async t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  t.mock.method(globalThis, "fetch", (_, { signal }) =>
    new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))));
  const pending = verify(base, { token });
  t.mock.timers.tick(5000);
  await assert.rejects(pending, { kind: "timeout" });
});
