import assert from "node:assert/strict";
import test from "node:test";
import { command, parseHelp, parseStatus, verify } from "./api.ts";
import { fallback, fromHelp, loadCatalog, policy } from "./catalog.ts";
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

test("HELP, roles, confirmación y fallback local", () => {
  const help = parseHelp('{"user":["ping","PING"],"admin":["ps","NOTA"]}');
  const items = fromHelp(help);
  assert.equal(policy("ping", items).confirm, false);
  assert.equal(policy("ps", items).sensitive, true);
  assert.equal(policy("NOTA", items).confirm, true);
  assert.equal(policy("unknown", items).confirm, true);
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

function tool(command, role = "USER", sensitive = false, confirm = false) {
  return {
    id: "test." + command, name: command, command, description: "Test", category: "test",
    minimumRole: role, min_role: role, sensitive,
    requiresConfirmation: confirm, requires_confirmation: confirm,
    acceptsArgument: command === "PS", accepts_argument: command === "PS",
  };
}

const tools = [...fallback.user.map(name => tool(name)),
  ...fallback.admin.map(name => tool(name, "ADMIN", name === "PS", name === "PS"))];
const legacy = () => Response.json({ ok: true, response: JSON.stringify({ user: ["TIME"], admin: [] }) });
const http = status => new Response(null, { status });

function intercept(t, ...responses) {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([url.slice(base.length), options.method, JSON.parse(options.body)]);
    return responses.shift()();
  });
  return calls;
}

test("tools es principal y conserva los comandos ADMIN y USER sin consultar HELP", async t => {
  const calls = intercept(t, () => Response.json({ ok: true, role: "ADMIN", tools }));
  const result = await loadCatalog(base, token, "ADMIN");
  assert.equal(result.source, "tools");
  assert.deepEqual(calls, [["api/v1/tools", "POST", { token }]]);
  assert.deepEqual(result.items.map(i => i.command), [...fallback.user, ...fallback.admin]);
  assert.deepEqual(policy("PS", result.items), {
    admin: true, sensitive: true, confirm: true, acceptsArgument: true,
  });
  assert.equal(policy("NOTA", result.items).confirm, false);
});

test("USER no ve herramientas ADMIN incluso en una respuesta mixta", async t => {
  intercept(t, () => Response.json({ ok: true, role: "USER", tools }));
  const { items, source } = await loadCatalog(base, token, "USER");
  assert.equal(source, "tools");
  assert.deepEqual(items.map(i => i.command), fallback.user);
});

test("command, sensibilidad y confirmacion son independientes", async t => {
  intercept(t, () => Response.json({ ok: true, role: "ADMIN", tools: [
    { ...tool("NUEVO", "USER", false, true), name: "Etiqueta" },
    tool("PS", "ADMIN", true, false),
  ] }));
  const { items } = await loadCatalog(base, token, "ADMIN");
  assert.equal(policy("NUEVO", items).confirm, true);
  assert.equal(items[0].name, "Etiqueta");
  assert.equal(policy("PS", items).confirm, false);
  assert.equal(policy("PS", items).sensitive, true);
});

for (const [reason, response] of [
  ["404", () => http(404)], ["405", () => http(405)], ["JSON", () => new Response("{")],
  ["metadatos", () => Response.json({ ok: true, role: "USER", tools: [
    { ...tool("PING"), requiresConfirmation: "false" },
  ] })],
]) {
  test("tools " + reason + " usa HELP", async t => {
    const calls = intercept(t, response, legacy);
    const result = await loadCatalog(base, token, "USER");
    assert.equal(result.source, "help");
    assert.deepEqual(result.items.map(i => i.command), ["TIME"]);
    assert.deepEqual(calls[1], ["cmd", "POST", { token, message: "HELP" }]);
  });
}

test("HELP rechazado usa el catalogo local filtrado", async t => {
  intercept(t, () => http(404), () => Response.json({ ok: false, response: "ERROR" }));
  const result = await loadCatalog(base, token, "USER");
  assert.equal(result.source, "local");
  assert.deepEqual(result.items.map(i => i.command), fallback.user);
});

test("fallo temporal permite recuperar tools con el mismo token", async t => {
  const offline = () => { throw new TypeError("offline"); };
  const calls = intercept(t, offline, offline, () => Response.json({ ok: true, role: "ADMIN", tools }));
  assert.equal((await loadCatalog(base, token, "ADMIN")).source, "local");
  assert.equal((await loadCatalog(base, token, "ADMIN")).source, "tools");
  assert.deepEqual(calls[2][2], { token });
});

for (const source of ["tools", "HELP"]) {
  test("401 en " + source + " propaga unauthorized sin continuar el fallback", async t => {
    const calls = intercept(t, ...source === "HELP" ? [() => http(404), () => http(401)] : [() => http(401)]);
    await assert.rejects(loadCatalog(base, token, "USER"), { kind: "unauthorized" });
    assert.equal(calls.length, source === "HELP" ? 2 : 1);
  });
}
