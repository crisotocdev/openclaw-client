export function splitCommand(value: string) {
  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(value.trim());
  if (!match) throw new Error("Comando vacío");
  const command = match[1].toUpperCase();
  const argument = match[2] ?? "";
  const commandLine = command + (argument ? " " + argument : "");
  return { id: commandLine, command, argument, commandLine };
}

export type Entry = ReturnType<typeof splitCommand> & {
  count: number;
  lastUsedAt: number;
  lastResultOk: boolean | null;
};
export type History = { version: 3; stats: Entry[]; recent: string[] };

export function emptyHistory(): History {
  return { version: 3, stats: [], recent: [] };
}

export function readHistory(raw: string | null, now = Date.now()): History {
  if (raw === null) return emptyHistory();
  const value = JSON.parse(raw);
  const legacy = Array.isArray(value);
  const stats = legacy ? [] : value?.stats;
  const recent = legacy ? value : value?.recent;
  if (!Array.isArray(stats) || !Array.isArray(recent) ||
      (value.version != null && ![2, 3].includes(value.version))) {
    throw new Error("Formato de historial desconocido");
  }
  const entries = new Map<string, Entry>();
  for (const row of stats) {
    const line = splitCommand(value.version === 3 ? row.commandLine : row.command);
    if (!Number.isSafeInteger(row.count) || row.count < 1 || !Number.isFinite(row.lastUsedAt) ||
        (value.version === 3 && ![null, true, false].includes(row.lastResultOk))) {
      throw new Error("Entrada de historial inválida");
    }
    const prev = entries.get(line.id);
    const newest = prev && prev.lastUsedAt > row.lastUsedAt ? prev : row;
    entries.set(line.id, {
      ...line, count: (prev?.count ?? 0) + row.count,
      lastUsedAt: newest.lastUsedAt, lastResultOk: newest.lastResultOk ?? null,
    });
  }
  const ids = new Set<string>();
  for (const item of recent) {
    const line = splitCommand(item);
    if (!entries.has(line.id)) {
      entries.set(line.id, { ...line, count: 1, lastUsedAt: now - ids.size, lastResultOk: null });
    }
    ids.add(line.id);
  }
  return { version: 3, stats: [...entries.values()], recent: [...ids].slice(0, 10) };
}

export function record(history: History, input: string, ok: boolean, now = Date.now()): History {
  const line = splitCommand(input);
  const prev = history.stats.find(x => x.id === line.id);
  const entry = { ...line, count: (prev?.count ?? 0) + 1, lastUsedAt: now, lastResultOk: ok };
  return {
    version: 3,
    stats: [entry, ...history.stats.filter(x => x.id !== line.id)],
    recent: [entry.id, ...history.recent.filter(id => id !== entry.id)].slice(0, 10),
  };
}


type HistoryStore = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

export async function migrateHistory(store: HistoryStore, key: string, legacy: string) {
  const current = await store.getItem(key);
  const raw = current ?? await store.getItem(legacy);
  const history = readHistory(raw);
  const serialized = JSON.stringify(history);
  if (raw !== null && current !== serialized) {
    await store.setItem(key, serialized);
    if (current === null) await store.removeItem(legacy);
  }
  return history;
}
