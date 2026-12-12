/**
 * Script de déploiement des slash commands.
 * Exécuter séparément si nécessaire : npx tsx src/deploy.ts
 * En production, les commands sont déployées automatiquement au démarrage.
 */
import "dotenv/config";
import { REST, Routes } from "discord.js";
import { readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath, pathToFileURL } from "url";

const __dir = dirname(fileURLToPath(import.meta.url));

function getFiles(dir: string): string[] {
  const out: string[] = [];
  try {
    for (const f of readdirSync(dir)) {
      const p = join(dir, f);
      statSync(p).isDirectory()
        ? out.push(...getFiles(p))
        : ((f.endsWith(".ts") || f.endsWith(".js")) && out.push(p));
    }
  } catch {}
  return out;
}

const commands: unknown[] = [];
const disabledModules = [`${join("commands", "economy")}`, `${join("commands", "levels")}`];
for (const file of getFiles(join(__dir, "commands"))) {
  if (disabledModules.some(part => file.includes(part))) continue;
  try {
    const mod = await import(pathToFileURL(file).href) as Record<string, { data?: { toJSON: () => unknown } } | undefined>;
    for (const c of new Set(Object.values(mod))) if (c && typeof c === "object" && c.data && typeof c.data.toJSON === "function") commands.push(c.data.toJSON());
  } catch { /* ignore */ }
}

const rest = new REST().setToken(process.env["DISCORD_TOKEN"]!);
try {
  await rest.put(
    Routes.applicationGuildCommands(process.env["DISCORD_CLIENT_ID"]!, process.env["DISCORD_GUILD_ID"]!),
    { body: commands }
  );
} catch (e) {
  if ((e as { code?: unknown } | null)?.code === 50001) { console.error("❌ Missing Access (50001) : vérifiez DISCORD_GUILD_ID (nouveau serveur), que le bot est dans ce serveur et qu'il a été invité avec les scopes « bot » ET « applications.commands »."); process.exit(1); }
  throw e;
}
console.log(`✅ ${commands.length} commandes déployées sur le serveur.`);
