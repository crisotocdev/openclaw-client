import * as Clipboard from "expo-clipboard";
import { ApiError, verify, type StatusResponse } from "@/api";
import { fallback, fromHelp, loadCatalog, policy, visible } from "@/catalog";
import { confirmAction } from "@/confirm";
import { emptyHistory, record, splitCommand } from "@/history";
import { storage, API_KEY, HISTORY_KEY } from "@/storage";
import { router } from "expo-router";
import React, {
  useEffect,
  useMemo,
  useRef,
  useState,
  useCallback,
} from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useAuth } from "../auth/AuthContext";
import { metrics, useCommandHandler } from "../hooks/useCommandHandler";

const CHECK_INTERVAL_MS = 10000;

function CommandBadge({
  label,
  sensitive,
  onPress,
  disabled,
}: {
  label: string;
  sensitive?: boolean;
  onPress?: (cmd: string) => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      onPress={() => {
        if (disabled) return;
        onPress?.(label);
      }}
      style={({ pressed }) => [
        styles.commandBadge,
        pressed && { opacity: 0.7 },
        disabled && { opacity: 0.3 },
      ]}
    >
      <Text style={styles.commandBadgeText}>{label}{sensitive ? " (sensible)" : ""}</Text>
    </Pressable>
  );
}

export default function Home() {
  const { token, signOut, loading: authLoading } = useAuth();

  // =========================
  // STATES
  // =========================

  const [catalog, setCatalog] = useState(() => fromHelp(fallback));
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState(emptyHistory);
  const [historyError, setHistoryError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [apiBase, setApiBase] = useState("");
  const [cmd, setCmd] = useState("PING");
  const [out, setOut] = useState("");
  const [loading, setLoading] = useState(true);
  const [online, setOnline] = useState<null | boolean>(null);
  const [role, setRole] = useState("");
  const [lastCmdOk, setLastCmdOk] = useState<null | boolean>(null);
  const [selectedIndex, setSelectedIndex] = useState(-1);
  const [systemStatus, setSystemStatus] = useState<StatusResponse | null>(null);
  const [initialized, setInitialized] = useState(false);

  // =========================
  // MEMOS
  // =========================

  const base = useMemo(() => apiBase.trim(), [apiBase]);
  const tok = useMemo(() => (token ?? "").trim(), [token]);

  // =========================
  // REFS
  // =========================

  const outScrollRef = useRef<ScrollView | null>(null);

  const backendCheckPromiseRef = useRef<Promise<boolean> | null>(null);
  const catalogRole = useRef<string | null>(null);

  const active = useRef(true);

  function appendOutput(text: string) {
    setOut((prev) => {
      if (!prev) return text;
      return `${prev}\n${text}`;
    });
  }

  // =========================
  // COMMAND HANDLER
  // =========================

  const { executeCommand, cmdLoading, cancelCommand } = useCommandHandler({
    base,
    token: tok,
    saveResult: pushHistory,

    onResult: (text) => {
      appendOutput(text);
    },

    onOk: setLastCmdOk,

    onStatus: setSystemStatus,
    onError: (error) => {
      appendOutput("[ERROR] " + (error instanceof Error ? error.message : String(error)));
      if (error instanceof ApiError && error.kind === "unauthorized") void checkBackend("unauthorized");
      if (error instanceof ApiError && ["offline", "timeout"].includes(error.kind)) {
        setOnline(false);
      }
    },
  });

  const allowedSuggestions = useMemo(() => visible(catalog, role).map(item => item.command), [catalog, role]);

  const historyStats = useMemo(() => history.stats
    .filter(item => allowedSuggestions.includes(item.command))
    .sort((a, b) => b.count - a.count || b.lastUsedAt - a.lastUsedAt),
    [history, allowedSuggestions]);
  const recentHistory = history.recent.filter(id => historyStats.some(item => item.id === id));

  const usage = useMemo(() => {
    const totals = new Map<string, number>();
    for (const item of historyStats) {
      totals.set(item.command, (totals.get(item.command) ?? 0) + item.count);
    }
    return totals;
  }, [historyStats]);

  const suggestions = useMemo(() => {
    const q = cmd.trim().toUpperCase();

    if (!q) return [];
    if (q.includes(" ")) return [];

    const fuzzyMatch = (text: string, query: string) => {
      let ti = 0;
      let qi = 0;

      while (ti < text.length && qi < query.length) {
        if (text[ti] === query[qi]) {
          qi++;
        }

        ti++;
      }

      return qi === query.length;
    };

    const historyMatches = historyStats
      .map((h) => h.command)
      .filter((c) => fuzzyMatch(c, q));

    const baseMatches = allowedSuggestions.filter((c) => fuzzyMatch(c, q));

    const combined = [...new Set([...historyMatches, ...baseMatches])];

    return combined.slice(0, 6);
  }, [cmd, allowedSuggestions, historyStats]);

  const topHistory = useMemo(() => {
    return historyStats.slice(0, 5);
  }, [historyStats]);

  const [copied, setCopied] = useState(false);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  function showCopiedToast() {
    setCopied(true);

    if (copiedTimer.current) {
      clearTimeout(copiedTimer.current);
    }

    copiedTimer.current = setTimeout(() => {
      setCopied(false);
    }, 1200);
  }

  useEffect(() => {
    if (!out) return;
    const id = setTimeout(() => {
      outScrollRef.current?.scrollToEnd({ animated: true });
    }, 30);
    return () => clearTimeout(id);
  }, [out]);

  const loadHistory = useCallback(async () => {
    try {
      setHistory(await storage.loadHistory());
    } catch {
      setHistoryError("Historial en solo lectura. No se pudo recuperar o migrar.");
    }
  }, []);

  async function pushHistory(line: string, ok: boolean) {
    if (historyError) return;
    const next = record(history, line, ok);
    setHistory(next);
    try {
      await storage.setItem(HISTORY_KEY, JSON.stringify(next));
    } catch {
      setHistoryError("No se pudo guardar el historial. Escritura suspendida.");
    }
  }

  const checkBackend = useCallback(
    (reason: string): Promise<boolean> => {
      if (!base || !tok) {
        setOnline(null);
        return Promise.resolve(false);
      }

      // Si ya existe una verificación en curso, reutilizamos la misma.
      if (backendCheckPromiseRef.current) {
        return backendCheckPromiseRef.current;
      }

      const request = (async () => {
        try {
          const data = await verify(base, { token: tok });
          if (!active.current) return false;
          setOnline(true);
          setLoading(false);
          setConnectionError("");
          const verifiedRole = data.role?.toUpperCase() ?? "";
          setRole(verifiedRole);

          if (catalogRole.current !== verifiedRole || reason === "manual") {
            const result = await loadCatalog(base, tok, verifiedRole);
            if (!active.current) return false;
            setCatalog(result.items);
            catalogRole.current = result.source === "local" ? null : verifiedRole;
            if (result.source === "local") {
              setConnectionError("Se usa el catálogo local. No se pudo consultar MeriCore.");
            }
          }
          return true;
        } catch (error) {
          if (!active.current) return false;
          const denied = error instanceof ApiError && error.kind === "forbidden";
          setOnline(denied);
          setConnectionError(error instanceof Error ? error.message : "Error de conexión");
          if (denied) setRole("");
          if (error instanceof ApiError && error.kind === "unauthorized") {
            try {
              cancelCommand();
              await signOut();
            } catch {
              setNotice("No se pudo eliminar la credencial vencida.");
            }
          }
          return false;
        } finally {
          backendCheckPromiseRef.current = null;
        }
      })();

      backendCheckPromiseRef.current = request;

      return request;
    },
    [base, tok, signOut, cancelCommand],
  );

  // =========================
  // INICIALIZACIÓN LOCAL
  // =========================

  useEffect(() => {
    let cancelled = false;

    active.current = true;
    async function initializeLocalState() {
      if (authLoading) return;

      setLoading(true);
      setInitialized(false);
      catalogRole.current = null;
      setRole("");

      setCatalog(fromHelp(fallback));

      if (!tok) {
        setLoading(false);
        router.replace("/login");
        return;
      }

      try {
        const storedApi =
          (await storage.getItem(API_KEY))?.trim() ?? "";

        await loadHistory();

        if (cancelled) return;

        if (!storedApi) {
          setLoading(false);
          router.replace("/login");
          return;
        }

        setApiBase(storedApi);
        setInitialized(true);
      } catch {
        if (cancelled) return;

        setLoading(false);
        router.replace("/login");
      }
    }

    void initializeLocalState();

    return () => {
      active.current = false;
      cancelled = true;
    };
  }, [authLoading, tok, loadHistory]);

  // =========================
  // CONEXIÓN CON EL BACKEND
  // =========================

  useEffect(() => {
    if (!initialized || !base || !tok) return;

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    async function initializeConnection() {
      await checkBackend("init");

      if (cancelled) return;

      setLoading(false);

      timer = setInterval(() => {
        void checkBackend("poll");
      }, CHECK_INTERVAL_MS);
    }

    void initializeConnection();

    return () => {
      cancelled = true;

      if (timer) {
        clearInterval(timer);
      }
    };
  }, [initialized, base, tok, checkBackend]);

  // =========================
  // LIMPIEZA DE TEMPORIZADORES
  // =========================

  useEffect(() => {
    return () => {
      if (copiedTimer.current) {
        clearTimeout(copiedTimer.current);
      }
    };
  }, []);

  const locked = useRef(false);
  const canUse = !!tok && !!base && !cmdLoading && !busy;
  const canSend = !!cmd.trim() && canUse;

  async function sendCmd(value = cmd) {
    if (!canUse || !value.trim() || locked.current) return;
    const { command: name, commandLine } = splitCommand(value);
    const rules = policy(name, catalog);
    locked.current = true;
    setBusy(true);
    try {
      const confirm = rules.confirm ? () => confirmAction(
        rules.sensitive ? "Comando sensible" : rules.admin ? "Acción administrativa" : "Confirmar comando",
        base + "\n" + commandLine,
      ) : undefined;
      if (!active.current) return;
      const data = await executeCommand(commandLine, confirm);
      if (data && active.current) {
        if (name === "VERSION" && data.ok) {
          setSystemStatus(prev => ({ ...prev, version: data.response }));
        }
        void checkBackend("after_cmd");
      }
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  function choose(name: string) {
    setCmd(policy(name, catalog).acceptsArgument ? name + " " : name);
    setSelectedIndex(-1);
  }

  function onSubmitSmart() {
    const suggestion = suggestions[selectedIndex] ?? suggestions[0];
    if (suggestion && !allowedSuggestions.includes(cmd.trim().toUpperCase())) {
      choose(suggestion);
      return;
    }
    if (selectedIndex >= 0 && suggestions[selectedIndex]) {
      choose(suggestions[selectedIndex]);
      return;
    }
    void sendCmd();
  }

  const actions = {
    logout: ["Cerrar sesión", "Se quitará solo el token de este dispositivo."],
    history: ["Limpiar historial", "Se borrarán todos los comandos y argumentos guardados."],
    forget: ["Olvidar MeriCore", "Se cerrará la sesión y se quitará la URL. Se conserva el historial."],
    reset: ["Restablecer MeriPanel", "Se borrarán el token, la URL y todo el historial local."],
    terminal: ["Limpiar terminal", "Se borrará la salida visible. Se conserva el historial."],
  };

  async function localAction(action: keyof typeof actions) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      const [title, detail] = actions[action];
      if (!await confirmAction(title, detail) || !active.current) return;
      setNotice("");
      if (action === "terminal") {
        setOut("");
        setCopied(false);
        setLastCmdOk(null);
        return;
      }
      if (action === "history" || action === "reset") {
        await storage.removeItem(HISTORY_KEY);
        setHistory(emptyHistory());
        setHistoryError("");
        if (action === "history") return;
      }
      if (action === "forget" || action === "reset") await storage.removeItem(API_KEY);
      cancelCommand();
      await signOut();
    } catch {
      setNotice("No se pudo completar la acción local. Revisa el almacenamiento.");
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }

  async function onCopy() {
    try {
      if (await Clipboard.setStringAsync(out) === false) throw new Error();
      setNotice("");
      showCopiedToast();
    } catch {
      setNotice("No se pudo copiar. Selecciona el texto de la terminal.");
    }
  }

  if (loading || authLoading) {
    return (
      <View style={styles.center}>
        <Text>Cargando...</Text>
      </View>
    );
  }

  return (
    <ScrollView
      style={styles.screen}
      contentContainerStyle={styles.container}
      keyboardShouldPersistTaps="handled"
    >
      <View
        style={[
          styles.banner,
          online === true && styles.bannerOk,
          online === false && styles.bannerBad,
        ]}
      >
        <Text style={styles.bannerText}>
          {online === null
            ? "⚪ Estado: verificando..."
            : online
              ? "🟢 MeriCore ONLINE"
              : "🔴 MeriCore OFFLINE"}
        </Text>

        <Pressable
          onPress={() => checkBackend("manual")}
          disabled={cmdLoading}
          style={({ pressed }) => [
            styles.bannerBtn,
            pressed && { opacity: 0.85 },
            cmdLoading && { opacity: 0.6 },
          ]}
        >
          <Text style={styles.bannerBtnText}>Reintentar</Text>
        </Pressable>
      </View>

      {!!connectionError && <Text style={styles.small}>{connectionError}</Text>}
      <Text style={styles.title}>MeriPanel</Text>
      <Text style={styles.small}>{base} · Rol {role || "—"}</Text>
      {systemStatus && (
        <Text style={styles.small}>Últimos datos · {metrics(systemStatus)}</Text>
      )}
      <View style={styles.commandList}>
        {["STATUS", "WHOAMI"].filter(name => allowedSuggestions.includes(name)).map(name => (
          <CommandBadge key={name} label={name} sensitive={policy(name, catalog).sensitive} onPress={sendCmd} disabled={!canUse} />
        ))}
        <CommandBadge label="Cerrar sesión" onPress={() => localAction("logout")} disabled={busy} />
      </View>

      <Text style={styles.label}>Comando</Text>

      <TextInput
        style={styles.input}
        value={cmd}
        onChangeText={(text) => {
          setCmd(text);
          setSelectedIndex(-1);
        }}
        onKeyPress={({ nativeEvent }) => {
          const key = nativeEvent.key;

          if (key === "ArrowDown") {
            setSelectedIndex((prev) =>
              prev < suggestions.length - 1 ? prev + 1 : 0,
            );
          }

          if (key === "ArrowUp") {
            setSelectedIndex((prev) =>
              prev > 0 ? prev - 1 : suggestions.length - 1,
            );
          }
        }}
        autoCapitalize="none"
        autoCorrect={false}
        onSubmitEditing={onSubmitSmart}
        returnKeyType="send"
        editable={!cmdLoading}
        placeholder="PING"
        placeholderTextColor="#7c8796"
      />

      {suggestions.length > 0 && (
        <View style={styles.suggestBox}>
          {suggestions.map((s, index) => (
            <Pressable
              key={s}
              disabled={cmdLoading}
              onPress={() => choose(s)}
              style={({ pressed }) => [
                styles.chip,
                pressed && { opacity: 0.85 },

                index === selectedIndex && {
                  backgroundColor: "#111827",
                  borderColor: "#111827",
                },
              ]}
            >
              <Text
                style={[
                  styles.chipText,

                  index === selectedIndex && {
                    color: "#ffffff",
                  },
                ]}
              >
                {s}{policy(s, catalog).sensitive ? " (sensible)" : ""}
                {usage.get(s) ? " (" + usage.get(s) + ")" : ""}
              </Text>
            </Pressable>
          ))}
        </View>
      )}

      <Pressable
        style={[
          styles.btnWide,
          (!canSend || cmdLoading) && {
            opacity: 0.5,
          },
        ]}
        onPress={() => sendCmd()}
        disabled={!canSend || cmdLoading}
      >
        <Text style={styles.btnText}>
          {cmdLoading ? "Ejecutando..." : "Enviar CMD"}
        </Text>
      </Pressable>

      <View style={styles.commandList}>
        <CommandBadge label={copied ? "Copiado ✓" : "Copiar salida"} onPress={onCopy} disabled={!out || busy} />
        <CommandBadge label="Limpiar terminal" onPress={() => localAction("terminal")} disabled={!out || busy} />
      </View>
      {!!notice && <Text style={styles.small}>{notice}</Text>}

      <View
        style={[
          styles.outShell,
          lastCmdOk === true && styles.outShellOk,
          lastCmdOk === false && styles.outShellBad,
        ]}
      >
        <ScrollView
          ref={outScrollRef}
          style={styles.outBox}
          contentContainerStyle={styles.outBoxContent}
        >
          <Text selectable style={styles.outText}>
            {out || "meribot@panel > esperando comando..."}
          </Text>
        </ScrollView>
      </View>

      {/* ========================= */}
      {/* HELP PANEL */}
      {/* ========================= */}

      <View style={styles.helpPanel}>
        <Text style={styles.helpPanelTitle}>Comandos disponibles</Text>

        <View style={styles.commandSection}>
          <Text style={styles.commandSectionTitle}>USER</Text>

          <View style={styles.commandList}>
            {allowedSuggestions.filter(name => !policy(name, catalog).admin).map((cmdItem) => (
              <CommandBadge
                key={cmdItem}
                label={cmdItem}
                sensitive={policy(cmdItem, catalog).sensitive}
                onPress={choose}
                disabled={cmdLoading}
              />
            ))}
          </View>
        </View>

        {role === "ADMIN" && (
          <View style={styles.commandSection}>
            <Text style={styles.commandSectionTitle}>ADMIN</Text>

            <View style={styles.commandList}>
              {allowedSuggestions.filter(name => policy(name, catalog).admin).map((cmdItem) => (
                <CommandBadge
                  key={cmdItem}
                  label={cmdItem}
                  sensitive={policy(cmdItem, catalog).sensitive}
                  onPress={choose}
                  disabled={cmdLoading}
                />
              ))}
            </View>
          </View>
        )}
      </View>

      {/* ========================= */}
      {/* HISTORY */}
      {/* ========================= */}

      {(history.stats.length > 0 || !!historyError) && (
        <View style={styles.historyBox}>
          <View style={styles.historyHeader}>
            <Text style={styles.historyTitle}>Historial inteligente</Text>

          </View>

          {!!historyError && <Text style={styles.small}>{historyError}</Text>}
          {recentHistory.length > 0 && (
            <View style={styles.historySection}>
              <Text style={styles.historySectionTitle}>Recientes · tocar para cargar</Text>
              {recentHistory.slice(0, 3).map(line => (
                <Pressable key={line} onPress={() => choose(line)} disabled={busy}>
                  <Text numberOfLines={1} style={styles.historyCommand}>{line}</Text>
                </Pressable>
              ))}
            </View>
          )}
          {topHistory.length > 0 && (
            <View style={styles.historySection}>
              <Text style={styles.historySectionTitle}>Más usados</Text>

              <View style={styles.historyList}>
                {topHistory.map((item) => (
                  <View key={item.commandLine} style={styles.historyRow}>
                    <View style={styles.historyInfo}>
                      <Text style={styles.historyCommand}>{item.commandLine}</Text>

                      <Text style={styles.historyMeta}>Usos: {item.count} {item.lastResultOk === null ? "" : item.lastResultOk ? "· OK" : "· Error"}</Text>
                    </View>

                    <View style={styles.historyActions}>
                      <Pressable
                        onPress={() => choose(item.commandLine)}
                        style={styles.secondaryBtn}
                      >
                        <Text style={styles.secondaryBtnText}>Cargar</Text>
                      </Pressable>

                      <Pressable
                        onPress={() => sendCmd(item.commandLine)}
                        style={styles.repeatBtn}
                      >
                        <Text style={styles.repeatBtnText}>Repetir</Text>
                      </Pressable>
                    </View>
                  </View>
                ))}
              </View>
            </View>
          )}
        </View>
      )}

      <View style={styles.commandList}>
        {(["history", "forget", "reset"] as const).map(action => (
          <Pressable key={action} style={styles.secondaryBtn} disabled={busy}
            onPress={() => localAction(action)}>
            <Text style={styles.secondaryBtnText}>{actions[action][0]}</Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}
const styles = StyleSheet.create({
  center: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
  },

  screen: {
    flex: 1,
    backgroundColor: "#f5f7fb",
  },

  container: {
    padding: 20,
    gap: 10,
    paddingTop: 40,
    paddingBottom: 40,
  },

  title: {
    fontSize: 24,
    fontWeight: "700",
  },

  small: {
    fontSize: 12,
    opacity: 0.7,
  },

  row: {
    flexDirection: "row",
    gap: 10,
  },

  label: {
    fontSize: 14,
    opacity: 0.8,
    marginTop: 8,
  },

  input: {
    borderWidth: 1,
    borderColor: "#b8c0cc",
    borderRadius: 12,
    padding: 12,
    backgroundColor: "#ffffff",
    fontWeight: "600",
  },

  btn: {
    backgroundColor: "black",
    padding: 14,
    borderRadius: 12,
    flex: 1,
    alignItems: "center",
  },

  btnWide: {
    backgroundColor: "black",
    padding: 14,
    borderRadius: 12,
    alignItems: "center",
  },

  red: {
    backgroundColor: "#b00020",
  },

  green: {
    backgroundColor: "#0b6b2d",
  },

  btnText: {
    color: "white",
    textAlign: "center",
    fontWeight: "700",
  },

  suggestBox: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },

  helpPanel: {
    marginTop: 6,
    padding: 14,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#d5dbe3",
    backgroundColor: "#ffffff",
    gap: 6,
  },

  helpPanelTitle: {
    fontSize: 16,
    fontWeight: "700",
    marginBottom: 4,
  },

  commandSection: {
    marginTop: 4,
    marginBottom: 6,
  },

  commandSectionTitle: {
    fontSize: 13,
    fontWeight: "700",
    marginBottom: 8,
    opacity: 0.8,
  },

  commandList: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },

  commandBadge: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: "#c8d0da",
    backgroundColor: "#eef3f8",
  },

  commandBadgeText: {
    fontSize: 12,
    fontWeight: "600",
  },

  historyBox: {
    borderWidth: 1,
    borderColor: "#d5dbe3",
    borderRadius: 12,
    padding: 12,
    gap: 12,
    backgroundColor: "#ffffff",
  },

  historyHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },

  historyTitle: {
    fontSize: 14,
    fontWeight: "700",
    opacity: 0.9,
  },

  historyClear: {
    fontSize: 12,
    fontWeight: "700",
    textDecorationLine: "underline",
  },

  historySection: {
    gap: 8,
  },

  historySectionTitle: {
    fontSize: 12,
    fontWeight: "700",
    opacity: 0.8,
  },

  historyList: {
    gap: 8,
  },

  historyRow: {
    borderWidth: 1,
    borderColor: "#d5dbe3",
    borderRadius: 12,
    padding: 10,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
    backgroundColor: "#fafbfd",
  },

  historyInfo: {
    flex: 1,
    gap: 2,
  },

  historyCommand: {
    fontSize: 14,
    fontWeight: "700",
  },

  historyMeta: {
    fontSize: 12,
    opacity: 0.75,
  },

  historyActions: {
    flexDirection: "row",
    gap: 8,
    alignItems: "center",
  },

  historyChips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },

  secondaryBtn: {
    borderWidth: 1,
    borderColor: "#999",
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff",
  },

  secondaryBtnText: {
    fontSize: 12,
    fontWeight: "700",
  },

  repeatBtn: {
    backgroundColor: "black",
    borderRadius: 10,
    paddingVertical: 8,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
  },

  repeatBtnText: {
    color: "white",
    fontSize: 12,
    fontWeight: "700",
  },

  chip: {
    borderWidth: 1,
    borderColor: "#c8d0da",
    borderRadius: 999,
    paddingVertical: 6,
    paddingHorizontal: 10,
    backgroundColor: "#ffffff",
  },

  chipText: {
    fontSize: 12,
    fontWeight: "600",
  },

  outShell: {
    borderRadius: 14,
    overflow: "hidden",
    borderWidth: 1,
    borderColor: "#1f2937",
    backgroundColor: "#0b1220",
    marginTop: 4,
  },

  outShellOk: {
    borderColor: "#14532d",
  },

  outShellBad: {
    borderColor: "#7f1d1d",
  },

  outHeader: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: "rgba(255,255,255,0.08)",
    backgroundColor: "#111827",
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },

  outHeaderText: {
    color: "#e5e7eb",
    fontSize: 12,
    fontWeight: "700",
    letterSpacing: 1,
  },

  outHeaderStatus: {
    color: "#93c5fd",
    fontSize: 11,
    fontWeight: "700",
  },

  outBox: {
    height: 360,
  },

  outBoxContent: {
    padding: 12,
  },

  outText: {
    fontFamily: "monospace",
    color: "#00ff9c",
    lineHeight: 20,
    fontSize: 13,
  },

  banner: {
    borderWidth: 1,
    borderColor: "#999",
    borderRadius: 12,
    paddingVertical: 10,
    paddingHorizontal: 12,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },

  bannerOk: {
    borderColor: "#1b5e20",
    backgroundColor: "rgba(27,94,32,0.10)",
  },

  bannerBad: {
    borderColor: "#b00020",
    backgroundColor: "rgba(176,0,32,0.08)",
  },

  bannerText: {
    fontSize: 13,
    fontWeight: "600",
  },

  bannerBtn: {
    borderWidth: 1,
    borderColor: "#999",
    borderRadius: 10,
    paddingVertical: 6,
    paddingHorizontal: 10,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#ffffff",
  },

  bannerBtnText: {
    fontSize: 12,
    fontWeight: "700",
  },
});
