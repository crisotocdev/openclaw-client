export type AuthVerifyRequest = { token: string };
export type AuthVerifyResponse = { ok?: boolean; response?: string; role?: string };
export type CommandRequest = AuthVerifyRequest & { message: string; confirmationId?: string };
export type CommandResponse = {
  ok: boolean;
  role: string;
  command: string;
  argument: string;
  response: string;
  code?: string;
  confirmationId?: string;
  expiresInSeconds?: number;
};
export type StatusResponse = {
  status?: string;
  version?: string;
  uptime?: string | number;
  os?: string;
  pid?: number;
  cpu?: number;
  ram_used?: number;
  ram_total?: number;
};
export type HelpResponse = { user: string[]; admin: string[] };

type Failure = "offline" | "timeout" | "unauthorized" | "forbidden" | "invalid" | "server" | "http";

export class ApiError extends Error {
  kind: Failure;
  constructor(kind: Failure, message: string) {
    super(message);
    this.kind = kind;
  }
}

function invalid(): never {
  throw new ApiError("invalid", "Respuesta JSON inválida de MeriCore");
}

function parseObject(text: string): Record<string, unknown> {
  try {
    const value = JSON.parse(text);
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch {
    return invalid();
  }
  return invalid();
}

async function post(base: string, path: "/auth/verify" | "/cmd" | "/api/v1/tools",
  body: AuthVerifyRequest | CommandRequest, timeout: number, signal?: AbortSignal) {
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener("abort", cancel);
  const timer = setTimeout(() => controller.abort(), timeout);
  try {
    const res = await fetch(base.trim().replace(/\/+$/, "") + path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (res.status === 401) throw new ApiError("unauthorized", "Token inválido o vencido (401)");
    if (res.status === 403) throw new ApiError("forbidden", "Acceso denegado (403)");
    if (!res.ok) throw new ApiError(res.status >= 500 ? "server" : "http",
      "Error de MeriCore (HTTP " + res.status + ")");
    return parseObject(await res.text());
  } catch (error) {
    if (error instanceof ApiError) throw error;
    if (controller.signal.aborted) throw new ApiError("timeout", "Tiempo de espera agotado");
    throw new ApiError("offline", "Sin conexión con MeriCore");
  } finally {
    signal?.removeEventListener("abort", cancel);
    clearTimeout(timer);
  }
}

export async function verify(base: string, body: AuthVerifyRequest): Promise<AuthVerifyResponse> {
  const data = await post(base, "/auth/verify", body, 5000);
  if (data.ok === false) throw new ApiError("unauthorized", "Token rechazado");
  if (data.ok !== true && String(data.response).toUpperCase() !== "TOKEN_OK") invalid();
  if (data.role != null && typeof data.role !== "string") invalid();
  return data as AuthVerifyResponse;
}

export async function command(base: string, body: CommandRequest, signal?: AbortSignal): Promise<CommandResponse> {
  const data = await post(base, "/cmd", body, 30000, signal);
  if (typeof data.ok !== "boolean" || typeof data.response !== "string") invalid();
  const [name, ...args] = body.message.trim().split(" ");
  const { code, confirmationId, expiresInSeconds } = data;
  if (code !== undefined && typeof code !== "string") invalid();
  if (code === "CONFIRMATION_REQUIRED") {
    if (body.confirmationId || data.ok || data.response !== code || !isRole(data.role) ||
        data.command !== name.toUpperCase() || data.argument !== args.join(" ") ||
        typeof confirmationId !== "string" || !/^[0-9a-f]{64}$/.test(confirmationId) ||
        typeof expiresInSeconds !== "number" || !Number.isSafeInteger(expiresInSeconds) ||
        expiresInSeconds <= 0) {
      throw new ApiError("invalid", "Desafío de confirmación no válido de MeriCore");
    }
    return { ok: false, role: data.role, command: data.command, argument: data.argument,
      response: code, code, confirmationId, expiresInSeconds };
  }
  // Never forward challenge metadata or an echoed identifier to the terminal.
  const sentId = body.confirmationId;
  if (data.response === "CONFIRMATION_REQUIRED" || confirmationId !== undefined ||
      expiresInSeconds !== undefined || (sentId && Object.values(data).some(value =>
        typeof value === "string" && value.includes(sentId)))) invalid();

  const rejection = code === "INVALID_CONFIRMATION" || code === "CONFIRMATION_UNAVAILABLE";
  return {
    ok: rejection ? false : data.ok,
    code,
    response: rejection ? code : data.response,
    command: typeof data.command === "string" && data.command || name,
    argument: typeof data.argument === "string" ? data.argument : args.join(" "),
    role: typeof data.role === "string" ? data.role : "",
  };
}

export function parseStatus(text: string): StatusResponse {
  const data = parseObject(text);
  const numeric = ["cpu", "ram_used", "ram_total", "pid"];
  const strings = ["status", "version", "os"];
  if (numeric.some(k => data[k] != null && !Number.isFinite(data[k])) ||
      strings.some(k => data[k] != null && typeof data[k] !== "string") ||
      (data.uptime != null && typeof data.uptime !== "string" && !Number.isFinite(data.uptime)) ||
      ![...numeric, ...strings, "uptime"].some(k => data[k] != null)) invalid();
  return data as StatusResponse;
}

export function parseHelp(text: string): HelpResponse {
  const data = parseObject(text);
  function names(items: unknown) {
    if (!Array.isArray(items) || items.some(x => typeof x !== "string" || !x.trim())) invalid();
    return [...new Set<string>(items.map(x => x.trim().toUpperCase()))];
  }
  const user = names(data.user);
  if (!user.length) invalid();
  return { user, admin: names(data.admin) };
}

export type Role = "USER" | "ADMIN";
export type ToolView = {
  id: string;
  command: string;
  name: string;
  description: string;
  category: string;
  minimumRole: Role;
  min_role: Role;
  acceptsArgument: boolean;
  accepts_argument: boolean;
  sensitive: boolean;
  requiresConfirmation: boolean;
  requires_confirmation: boolean;
};
export type ToolsResponse = { ok: true; role: Role; tools: ToolView[] };

function isRole(value: unknown): value is Role {
  return value === "USER" || value === "ADMIN";
}

function isTool(value: unknown): value is ToolView {
  if (!value || typeof value !== "object") return false;
  const t = value as Record<string, unknown>;
  return typeof t.id === "string" && !!t.id.trim() &&
    typeof t.command === "string" && /^\S+$/.test(t.command) &&
    typeof t.name === "string" && !!t.name.trim() &&
    typeof t.description === "string" && typeof t.category === "string" &&
    isRole(t.minimumRole) && t.minimumRole === t.min_role &&
    typeof t.acceptsArgument === "boolean" && t.acceptsArgument === t.accepts_argument &&
    typeof t.sensitive === "boolean" &&
    typeof t.requiresConfirmation === "boolean" && t.requiresConfirmation === t.requires_confirmation;
}

export async function listTools(base: string, body: AuthVerifyRequest): Promise<ToolsResponse> {
  const { ok, role, tools } = await post(base, "/api/v1/tools", body, 5000);
  if (ok !== true || !isRole(role) || !Array.isArray(tools) || !tools.length ||
      !tools.every(isTool) ||
      new Set(tools.map(t => t.command.toUpperCase())).size !== tools.length) invalid();
  return { ok, role, tools };
}
