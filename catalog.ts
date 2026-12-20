import { ApiError, command, listTools, parseHelp, type HelpResponse, type Role } from "./api.ts";

export type Capability = {
  id: string;
  command: string;
  name: string;
  description?: string;
  category?: string;
  role: Role;
  acceptsArgument: boolean;
  sensitive: boolean;
  requiresConfirmation: boolean;
};

export type Catalog = {
  source: "tools" | "help" | "local";
  items: Capability[];
};

export const fallback: HelpResponse = {
  user: ["PING", "TIME", "PROCESOS", "WHOAMI", "SYSINFO", "STATUS", "HELP", "VERSION"],
  admin: ["NOTA", "VSCODE", "CHROME", "PS"],
};

export function fromHelp(help: HelpResponse): Capability[] {
  return [...new Set([...help.user, ...help.admin])].map(name => {
    const admin = help.admin.includes(name) || fallback.admin.includes(name);
    const sensitive = name === "PS" || name === "POWERSHELL";
    return {
      id: name, command: name, name, role: admin ? "ADMIN" : "USER",
      acceptsArgument: name === "PS", sensitive, requiresConfirmation: admin || sensitive,
    };
  });
}

export function visible(items: Capability[], role: string) {
  return items.filter(item => item.role === "USER" || role === "ADMIN");
}

export async function loadCatalog(base: string, token: string, role: string): Promise<Catalog> {
  try {
    const data = await listTools(base, { token });
    const items = data.tools.map(t => ({
      id: t.id, command: t.command.toUpperCase(), name: t.name,
      description: t.description, category: t.category, role: t.minimumRole,
      acceptsArgument: t.acceptsArgument, sensitive: t.sensitive,
      requiresConfirmation: t.requiresConfirmation,
    }));
    return { source: "tools", items: visible(items, data.role === "ADMIN" ? role : "USER") };
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") throw error;
  }

  try {
    const help = await command(base, { token, message: "HELP" });
    if (help.ok) return { source: "help", items: visible(fromHelp(parseHelp(help.response)), role) };
  } catch (error) {
    if (error instanceof ApiError && error.kind === "unauthorized") throw error;
  }
  return { source: "local", items: visible(fromHelp(fallback), role) };
}

export function policy(name: string, catalog: Capability[]) {
  const key = name.toUpperCase();
  const item = catalog.find(c => c.command === key);
  return {
    admin: item ? item.role === "ADMIN" : fallback.admin.includes(key),
    sensitive: item?.sensitive ?? (key === "PS" || key === "POWERSHELL"),
    confirm: item?.requiresConfirmation ?? true,
    acceptsArgument: item?.acceptsArgument ?? false,
  };
}
