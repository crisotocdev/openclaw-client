import type { HelpResponse } from "./api";

export type Capability = {
  id: string;
  name: string;
  description?: string;
  role: "USER" | "ADMIN";
  acceptsArgument?: boolean;
  category?: string;
  sensitive?: boolean;
  requiresConfirmation?: boolean;
};

export const fallback: HelpResponse = {
  user: ["PING", "TIME", "PROCESOS", "WHOAMI", "SYSINFO", "STATUS", "HELP", "VERSION"],
  admin: ["NOTA", "VSCODE", "CHROME", "PS"],
};

export function fromHelp(help: HelpResponse): Capability[] {
  return [...new Set([...help.user, ...help.admin])].map(name => ({
    id: name, name,
    role: help.admin.includes(name) || fallback.admin.includes(name) ? "ADMIN" : "USER",
    ...(name === "PS" ? { acceptsArgument: true, sensitive: true } : {}),
  }));
}

// Un adaptador futuro entregará capacidades validadas. Hoy sólo se consulta HELP.
export async function loadCatalog(help: () => Promise<HelpResponse>,
  structured?: () => Promise<Capability[]>) {
  if (structured) {
    try {
      const items = await structured();
      if (items.length) return items;
    } catch {
      // El catálogo estructurado es opcional.
    }
  }
  return fromHelp(await help());
}

export function policy(name: string, catalog: Capability[]) {
  const key = name.toUpperCase();
  const item = catalog.find(c => c.name.toUpperCase() === key);
  const admin = item?.role === "ADMIN" || fallback.admin.includes(key);
  const sensitive = key === "PS" || key === "POWERSHELL" || !!item?.sensitive;
  return {
    admin, sensitive,
    confirm: sensitive || admin || !!item?.requiresConfirmation || !item,
  };
}
