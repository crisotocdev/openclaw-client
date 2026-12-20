import { runCommand } from "./commandFlow.ts";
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

const required = "CONFIRMATION_REQUIRED";
const challenge = {
  ok: false, role: "ADMIN", command: "PS", argument: "GET_TIME",
  code: required, response: required, confirmationId: "a".repeat(64), expiresInSeconds: 60,
};
const success = { ok: true, response: "done" };

function operation(t, ...responses) {
  const calls = intercept(t, ...responses.map(value =>
    typeof value === "function" ? value : () => Response.json(value)));
  const state = { calls, history: emptyHistory(), writes: [], dialogs: 0 };
  const controller = new AbortController();
  const options = {
    base, token, message: "PS GET_TIME", signal: controller.signal,
    confirm: async () => { state.dialogs++; return true; },
    async saveResult(line, ok) {
      state.history = record(state.history, line, ok);
      state.writes.push(JSON.stringify(state.history));
    },
  };
  return Object.assign(state, {
    run: overrides => runCommand({ ...options, ...overrides }),
    logout: () => controller.abort(),
  });
}

test("PING ejecuta una vez sin pedir permiso", async t => {
  const op = operation(t, { ok: true, response: "PONG" });
  assert.equal((await op.run({ message: "PING", confirm: undefined })).response, "PONG");
  assert.equal(op.calls.length, 1);
  assert.equal(op.dialogs, 0);
});

test("cancelar localmente evita /cmd e historial", async t => {
  const op = operation(t);
  assert.equal(await op.run({ confirm: async () => false }), undefined);
  assert.equal(op.calls.length, 0);
  assert.equal(op.writes.length, 0);
});

test("legacy ejecuta directamente tras una sola confirmacion", async t => {
  const op = operation(t, success);
  assert.equal((await op.run()).ok, true);
  assert.equal(op.dialogs, 1);
  assert.deepEqual(op.calls, [["cmd", "POST", { token, message: "PS GET_TIME" }]]);
});

test("desafio conserva mensaje exacto, token y argumentos V3 sin persistir el ID", async t => {
  const message = 'PS GET_TIME "A  b"';
  const op = operation(t, { ...challenge, argument: message.slice(3) }, success);
  const result = await op.run({ message });
  assert.equal(op.dialogs, 1);
  assert.deepEqual(op.calls, [
    ["cmd", "POST", { token, message }],
    ["cmd", "POST", { token, message, confirmationId: challenge.confirmationId }],
  ]);
  assert.equal(result.response, "done");
  assert.equal(op.writes.length, 1);
  assert.equal(op.history.stats.length, 1);
  const [entry] = op.history.stats;
  assert.equal(entry.commandLine, message);
  assert.equal(entry.argument, message.slice(3));
  assert.equal(entry.count, 1);
  assert.equal(entry.lastResultOk, true);
  const exposed = JSON.stringify([op.writes, result]);
  assert.ok(!exposed.includes(required) && !exposed.includes(challenge.confirmationId));
  assert.ok(!exposed.includes("confirmationId"));
});

test("rechazo final de PS se registra una sola vez", async t => {
  const op = operation(t, { ...challenge, argument: "Get-Process" },
    { ok: false, response: "ACCION_NO_PERMITIDA" });
  const result = await op.run({ message: "PS Get-Process" });
  assert.equal(result.response, "ACCION_NO_PERMITIDA");
  assert.equal(op.calls.length, 2);
  assert.equal(op.history.stats.length, 1);
  assert.equal(op.history.stats[0].count, 1);
  assert.equal(op.history.stats[0].lastResultOk, false);
});

for (const code of ["INVALID_CONFIRMATION", "CONFIRMATION_UNAVAILABLE"]) {
  test(code + " termina sin reintentar", async t => {
    const op = operation(t, challenge, { ok: false, response: code, code });
    assert.equal((await op.run()).response, code);
    assert.equal(op.calls.length, 2);
    assert.equal(op.history.stats[0].lastResultOk, false);
  });
}

test("un segundo desafio se descarta sin tercera solicitud ni historial", async t => {
  const op = operation(t, challenge, challenge);
  await assert.rejects(op.run(), { kind: "invalid" });
  assert.equal(op.calls.length, 2);
  assert.equal(op.writes.length, 0);
});

for (const [field, value] of [
  ["confirmationId", undefined], ["confirmationId", ""], ["confirmationId", "bad"],
  ["confirmationId", "z".repeat(64)], ["confirmationId", 123],
  ["expiresInSeconds", 0], ["expiresInSeconds", undefined], ["expiresInSeconds", 0.5],
  ["command", "OTHER"], ["argument", "WHOAMI"], ["ok", true], ["code", undefined],
]) {
  test("desafio invalido " + field + " (" + typeof value + ", " + String(value).length + ")", async t => {
    const op = operation(t, { ...challenge, [field]: value });
    await assert.rejects(op.run(), { kind: "invalid" });
    assert.equal(op.calls.length, 1);
    assert.equal(op.writes.length, 0);
  });
}

test("sin consentimiento previo no se responde al desafio", async t => {
  const op = operation(t, challenge);
  await assert.rejects(op.run({ confirm: undefined }), { kind: "invalid" });
  assert.equal(op.calls.length, 1);
});

test("USER recibe FORBIDDEN y nunca reenvia", async t => {
  const op = operation(t, { role: "USER", ok: false, response: "FORBIDDEN" });
  assert.equal((await op.run()).response, "FORBIDDEN");
  assert.equal(op.calls.length, 1);
});

test("cerrar sesion con un desafio pendiente impide reenviar o reutilizar el ID", async t => {
  const op = operation(t, () => { op.logout(); return Response.json(challenge); }, success);
  assert.equal(await op.run(), undefined);
  assert.equal(op.calls.length, 1);
  assert.equal(op.writes.length, 0);
  await op.run({ signal: new AbortController().signal, token: "new" });
  assert.deepEqual(op.calls[1][2], { token: "new", message: "PS GET_TIME" });
});

for (const [kind, failure] of [
  ["unauthorized", () => http(401)], ["offline", () => { throw new Error("offline"); }],
]) {
  test("segunda solicitud propaga " + kind + " sin guardar el desafio", async t => {
    const op = operation(t, challenge, failure, success);
    await assert.rejects(op.run(), { kind });
    assert.equal(op.calls.length, 2);
    assert.equal(op.writes.length, 0);
    if (kind === "offline") {
      await op.run();
      assert.deepEqual(op.calls[2][2], { token, message: "PS GET_TIME" });
    }
  });
}

test("texto CONFIRMATION_REQUIRED sin codigo no se reenvia ni se registra", async t => {
  const op = operation(t, { ok: false, response: required });
  await assert.rejects(op.run(), { kind: "invalid" });
  assert.equal(op.calls.length, 1);
  assert.equal(op.writes.length, 0);
});

test("un ID reflejado en la respuesta final no llega a la terminal", async t => {
  const op = operation(t, challenge, { ok: false, response: "error " + challenge.confirmationId });
  await assert.rejects(op.run(), error =>
    error.kind === "invalid" && !error.message.includes(challenge.confirmationId));
  assert.equal(op.calls.length, 2);
  assert.equal(op.writes.length, 0);
});
