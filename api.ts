export type AuthVerifyRequest = { token: string };
export type AuthVerifyResponse = { ok?: boolean; response?: string; role?: string };
export type CommandRequest = AuthVerifyRequest & { message: string };
export type CommandResponse = {
  ok: boolean;
  role: string;
  command: string;
  argument: string;
  response: string;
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

async function post(base: string, path: "/auth/verify" | "/cmd",
  body: AuthVerifyRequest | CommandRequest, timeout: number) {
  const controller = new AbortController();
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

export async function command(base: string, body: CommandRequest): Promise<CommandResponse> {
  const data = await post(base, "/cmd", body, 30000);
  if (typeof data.ok !== "boolean" || typeof data.response !== "string") invalid();
  const [name, ...args] = body.message.split(" ");
  return {
    ok: data.ok,
    response: data.response,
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
