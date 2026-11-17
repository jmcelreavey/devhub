import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import type { NetworkInterfaceInfo } from "node:os";
import type { Server } from "node:http";
import { z } from "zod";
import { profileStateDir } from "../../../../../packages/shared/storage/profile-state";
import { execExternal } from "../exec-external";
import { withMutex } from "../atomic-write";
import { PhoneSessions, type PhoneGate } from "./sessions";
import { createPhonePaseoProxy } from "./paseo-proxy";

const HTTPS_PORT = 8443, PASEO_HTTPS_PORT = 9443;
const PHONE_PORT = 1344, PASEO_PORT = 1345;
const phoneModeSchema = z.enum(["lan", "tailscale"]);
export type PhoneMode = z.infer<typeof phoneModeSchema>;
const configSchema = z.object({ enabled: z.boolean(), origin: z.string().url(), key: z.string().regex(/^[\w-]{43}$/), mode: phoneModeSchema.optional(), requirePairing: z.boolean().optional() });
type Config = z.infer<typeof configSchema>;
type PhoneServerFactory = (origin: string, gate: PhoneGate) => Server;
interface ServeConfig {
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> }>;
  TCP?: Record<string, { HTTPS?: boolean; TCPForward?: string }>;
  AllowFunnel?: Record<string, boolean>;
}
interface TailnetStatus { available: boolean; connected: boolean; dns?: string; ip?: string; error?: string }
export interface LanAddress { name: string; address: string }
let factory: PhoneServerFactory | undefined;
let active: { config: Config; sessions: PhoneSessions; servers: Server[] } | undefined;
let startupError: string | undefined;
let tailnet: { expires: number; pending: Promise<TailnetStatus> } | undefined;
const configFile = () => path.join(profileStateDir(), "phone-access.json");
const proxyTarget = (port: number) => `http://127.0.0.1:${port}`;
const paseoOrigin = (origin: string) => { const url = new URL(origin); url.port = String(originMode(origin) === "lan" ? PASEO_PORT : PASEO_HTTPS_PORT); return url.origin; };
const skippedIface = /^(lo\d*|utun\d*|tailscale\d*|awdl\d*|llw\d*|bridge\d*|ap\d*|gif\d*|stf\d*|anpi\d*|ipsec\d*|ppp\d*)$/i;

/** IPv4 addresses that are safe to bind for home-LAN phone access. Never loopback, never 0.0.0.0, never Tailscale/CGNAT. */
export function isUsableLanIPv4(address: string): boolean {
  const parts = address.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  if (address === "0.0.0.0" || address === "255.255.255.255") return false;
  if (parts[0] === 127) return false;
  if (parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127) return false;
  if (parts[0] === 169 && parts[1] === 254) return false;
  return parts[0] < 224;
}

export function listLanAddresses(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = os.networkInterfaces()): LanAddress[] {
  return Object.entries(interfaces).flatMap(([name, list]) => {
    if (skippedIface.test(name)) return [];
    return (list ?? []).filter(item => !item.internal && item.family === "IPv4" && isUsableLanIPv4(item.address)).map(item => ({ name, address: item.address }));
  });
}

export function selectLanAddress(interfaces: NodeJS.Dict<NetworkInterfaceInfo[]> = os.networkInterfaces()): LanAddress | undefined {
  const addresses = listLanAddresses(interfaces);
  return addresses.find(item => item.name === "en0") ?? addresses[0];
}

export function originMode(origin: string): PhoneMode {
  const url = new URL(origin);
  if (url.pathname !== "/" || url.username || url.password || url.search || url.hash) throw new Error("Invalid phone access address.");
  if (url.protocol === "https:" && url.port === String(HTTPS_PORT) && /^[a-z0-9.-]+\.ts\.net$/.test(url.hostname)) return "tailscale";
  if (url.protocol === "http:" && url.port === String(PHONE_PORT) && isUsableLanIPv4(url.hostname)) return "lan";
  throw new Error("Invalid phone access address.");
}

function configMode(config: Config): PhoneMode {
  return config.mode ?? originMode(config.origin);
}

/** Tailscale always requires a pairing code. Home Wi-Fi does not, unless the setting is on. */
export function pairingRequired(config: Pick<Config, "mode" | "origin" | "requirePairing">): boolean {
  const mode = config.mode ?? originMode(config.origin);
  return mode !== "lan" || config.requirePairing === true;
}

function binary(): string {
  return ["/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale", "/usr/bin/tailscale"].find(file => fs.existsSync(file)) ?? "tailscale";
}
async function tailscale(args: string[]) {
  return (await execExternal(binary(), args, { timeoutMs: 10_000, maxBuffer: 2 * 1024 * 1024, label: "phone:tailscale" })).stdout;
}
function readConfig(): Config | undefined {
  try {
    const config = configSchema.parse(JSON.parse(fs.readFileSync(configFile(), "utf8")));
    originMode(config.origin);
    return config;
  } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
}
function saveConfig(config: Config) {
  fs.mkdirSync(path.dirname(configFile()), { recursive: true, mode: 0o700 });
  const temporary = `${configFile()}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(config), { mode: 0o600 });
    fs.renameSync(temporary, configFile());
  } finally { fs.rmSync(temporary, { force: true }); }
}
export async function tailnetStatus(refresh = false): Promise<TailnetStatus> {
  if (refresh || !tailnet || tailnet.expires < Date.now()) {
    tailnet = { expires: Date.now() + 30_000, pending: (async () => {
      try {
        const raw = JSON.parse(await tailscale(["status", "--json", "--peers=false"])) as { BackendState?: string; Self?: { DNSName?: string; TailscaleIPs?: string[] } };
        const dns = raw.Self?.DNSName?.replace(/\.$/, "").toLowerCase();
        return { available: true, connected: raw.BackendState === "Running" && Boolean(dns && /^[a-z0-9.-]+\.ts\.net$/.test(dns)), dns, ip: raw.Self?.TailscaleIPs?.[0], ...(raw.BackendState !== "Running" ? { error: "Connect Tailscale on this computer to enable phone access." } : {}) };
      } catch { return { available: false, connected: false, error: "Install and connect Tailscale on this computer and your phone." }; }
    })() };
  }
  return tailnet.pending;
}

/** Refuse to replace another service or put this pairing gateway behind public Funnel. */
export function checkPhoneServeSlot(config: ServeConfig, authority: string, target: string): boolean {
  const port = authority.split(":").at(-1)!;
  if (config.AllowFunnel?.[authority]) throw new Error(`Port ${port} has public Funnel enabled. Choose a private Tailscale Serve configuration first.`);
  if (config.TCP?.[port] && (!config.TCP[port].HTTPS || config.TCP[port].TCPForward)) throw new Error(`Tailscale port ${port} is already used by another service.`);
  for (const [host, web] of Object.entries(config.Web ?? {})) {
    if (host.endsWith(`:${port}`) && host !== authority) throw new Error(`Tailscale port ${port} is already used by another address.`);
    if (host === authority && Object.keys(web.Handlers ?? {}).some(path => path !== "/")) throw new Error(`Tailscale port ${port} already hosts another service. Phone access needs its own origin.`);
    const handler = host === authority ? web.Handlers?.["/"] : undefined;
    if (handler && handler.Proxy?.replace(/\/$/, "") !== target) throw new Error(`Tailscale port ${port} is already used by another service.`);
  }
  return config.Web?.[authority]?.Handlers?.["/"]?.Proxy?.replace(/\/$/, "") === target;
}
async function listen(server: Server, port: number, host: string) {
  if (host === "0.0.0.0" || host === "::" || host === "::0") throw new Error("Phone access will not bind every interface.");
  if (host !== "127.0.0.1" && host !== "::1" && host !== "localhost" && !isUsableLanIPv4(host)) throw new Error("Phone access can bind loopback or a home LAN address only.");
  await new Promise<void>((resolve, reject) => {
    const failed = (error: Error) => { server.off("listening", ready); reject(error); };
    const ready = () => { server.off("error", failed); resolve(); };
    server.once("error", failed); server.once("listening", ready); server.listen(port, host);
  });
}
async function closeServers(servers: Server[]) {
  await Promise.all(servers.map(server => new Promise<void>(resolve => { server.close(() => resolve()); server.closeAllConnections(); })));
}
function lanOrigin(address = selectLanAddress()?.address): string {
  if (!address) throw new Error("No home Wi-Fi address is available to bind. Connect this Mac to Wi-Fi and try again.");
  return `http://${address}:${PHONE_PORT}`;
}
async function start(config: Config) {
  if (!factory) throw new Error("Phone access starts with the DevHub core server. Restart this checkout to load it.");
  const mode = configMode(config);
  const resolved = mode === "lan" ? { ...config, mode, origin: lanOrigin(), requirePairing: config.requirePairing === true } : { ...config, mode };
  if (active?.config.origin === resolved.origin && active.config.key === resolved.key && active.config.mode === resolved.mode && pairingRequired(active.config) === pairingRequired(resolved)) return;
  if (active) { await closeServers(active.servers); active = undefined; }
  const bindHost = mode === "lan" ? new URL(resolved.origin).hostname : "127.0.0.1";
  const sessions = new PhoneSessions(resolved.key, resolved.origin, pairingRequired(resolved));
  const servers = [factory(resolved.origin, sessions.gate), createPhonePaseoProxy(paseoOrigin(resolved.origin), sessions.gate)];
  try { await listen(servers[0], PHONE_PORT, bindHost); await listen(servers[1], PASEO_PORT, bindHost); }
  catch (error) { await closeServers(servers); throw error; }
  if (resolved.origin !== config.origin || resolved.mode !== config.mode || resolved.requirePairing !== config.requirePairing) saveConfig(resolved);
  active = { config: resolved, sessions, servers }; startupError = undefined;
}
export async function registerPhoneAccess(serverFactory: PhoneServerFactory, resume = true) {
  factory = serverFactory;
  if (!resume) return;
  try { const config = readConfig(); if (config?.enabled) await start(config); }
  catch (error) { startupError = error instanceof Error ? error.message : "Phone access could not start."; console.warn("[phone]", startupError); }
}
async function removeOwnedMapping(origin: string, port: number, target: string) {
  const authority = new URL(origin).hostname + ":" + port;
  const config = JSON.parse(await tailscale(["serve", "status", "--json"])) as ServeConfig;
  if (config.Web?.[authority]?.Handlers?.["/"]?.Proxy?.replace(/\/$/, "") === target) await tailscale(["serve", `--https=${port}`, "--set-path=/", "off"]);
}
export async function enablePhoneAccess(mode: PhoneMode = "tailscale") {
  return withMutex("phone-access", async () => {
    if (mode === "lan") {
      const origin = lanOrigin();
      const existing = readConfig();
      const config: Config = { enabled: true, mode: "lan", origin, requirePairing: existing?.mode === "lan" && existing.requirePairing === true, key: existing?.origin === origin ? existing.key : randomBytes(32).toString("base64url") };
      await start(config);
      saveConfig(config);
      return { enabled: true, mode: "lan" as const, origin, requirePairing: config.requirePairing };
    }
    const status = await tailnetStatus(true);
    if (!status.connected || !status.dns) throw new Error(status.error || "Tailscale is not connected.");
    const origin = `https://${status.dns}:${HTTPS_PORT}`;
    const existing = readConfig();
    const config: Config = { enabled: true, mode: "tailscale", origin, key: existing?.origin === origin ? existing.key : randomBytes(32).toString("base64url") };
    const serve = JSON.parse(await tailscale(["serve", "status", "--json"])) as ServeConfig;
    const mappings = [[HTTPS_PORT, PHONE_PORT], [PASEO_HTTPS_PORT, PASEO_PORT]].map(([port, target]) => ({ port, target: proxyTarget(target), exists: checkPhoneServeSlot(serve, `${status.dns}:${port}`, proxyTarget(target)) }));
    const created: typeof mappings = [];
    await start(config);
    try {
      for (const mapping of mappings) if (!mapping.exists) {
        await tailscale(["serve", "--bg", `--https=${mapping.port}`, "--set-path=/", "--yes", mapping.target]);
        created.push(mapping);
      }
      saveConfig(config);
    } catch (error) {
      const cleanup = await Promise.allSettled(created.map(mapping => removeOwnedMapping(origin, mapping.port, mapping.target)));
      for (const result of cleanup) if (result.status === "rejected") console.warn("[phone] Could not remove a pairing proxy after failed setup:", result.reason);
      if (active) { await closeServers(active.servers); active = undefined; }
      throw error;
    }
    return { enabled: true, mode: "tailscale" as const, origin };
  });
}
export async function disablePhoneAccess() {
  return withMutex("phone-access", async () => {
    const config = readConfig();
    if (config) saveConfig({ ...config, enabled: false, key: randomBytes(32).toString("base64url") });
    if (active) { await closeServers(active.servers); active = undefined; }
    if (config && configMode(config) === "tailscale") {
      for (const [port, target] of [[HTTPS_PORT, PHONE_PORT], [PASEO_HTTPS_PORT, PASEO_PORT]]) await removeOwnedMapping(config.origin, port, proxyTarget(target));
    }
    return { enabled: false };
  });
}
export async function revokePairedPhones() {
  return withMutex("phone-access", async () => {
    const config = readConfig();
    if (!config?.enabled) throw new Error("Enable phone access first.");
    const updated = { ...config, key: randomBytes(32).toString("base64url") };
    saveConfig(updated); await start(updated);
    return { revoked: true };
  });
}
export async function setLanRequirePairing(requirePairing: boolean) {
  return withMutex("phone-access", async () => {
    const config = readConfig();
    if (!config?.enabled || configMode(config) !== "lan") throw new Error("Enable home Wi-Fi phone access first.");
    const updated: Config = { ...config, mode: "lan", requirePairing };
    saveConfig(updated);
    await start(updated);
    return { enabled: true, mode: "lan" as const, origin: updated.origin, requirePairing };
  });
}
export function createPhonePairing() {
  if (!active) throw new Error(startupError || "Enable phone access first.");
  return active.sessions.createPairing();
}
export function phonePaseoOrigin() { return active ? paseoOrigin(active.config.origin) : undefined; }
export async function phoneAccessStatus(paired = false) {
  const config = readConfig();
  const mode = config ? configMode(config) : undefined;
  const requirePairing = config ? pairingRequired(config) : undefined;
  if (paired) return { enabled: true, active: true, paired: true, mode, requirePairing, origin: config?.origin, manageable: false };
  const connection = await tailnetStatus();
  return {
    enabled: config?.enabled ?? false,
    active: Boolean(active),
    paired: false,
    manageable: Boolean(factory),
    mode,
    requirePairing,
    origin: config?.origin ?? (mode === "lan" || !connection.dns ? undefined : `https://${connection.dns}:${HTTPS_PORT}`),
    tailscale: connection,
    addresses: listLanAddresses(),
    error: startupError,
  };
}
