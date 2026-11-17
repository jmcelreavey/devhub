import { expect, it } from "vitest";
import { checkPhoneServeSlot, isUsableLanIPv4, originMode, pairingRequired, selectLanAddress } from "./access";

const authority = "mac.example.ts.net:8443", target = "http://127.0.0.1:1344";
it("never replaces an existing service or reuses a publicly exposed Funnel port", () => {
  expect(checkPhoneServeSlot({}, authority, target)).toBe(false);
  expect(checkPhoneServeSlot({ TCP: { "8443": { HTTPS: true } }, Web: { [authority]: { Handlers: { "/": { Proxy: target } } } } }, authority, target)).toBe(true);
  expect(() => checkPhoneServeSlot({ Web: { [authority]: { Handlers: { "/": { Proxy: "http://127.0.0.1:9000" } } } } }, authority, target)).toThrow("already used");
  expect(() => checkPhoneServeSlot({ TCP: { "8443": { TCPForward: "127.0.0.1:9000" } } }, authority, target)).toThrow("already used");
  expect(() => checkPhoneServeSlot({ AllowFunnel: { [authority]: true } }, authority, target)).toThrow("public Funnel");
});

it("accepts only a home LAN IPv4, never all-interfaces, loopback or Tailscale", () => {
  expect(isUsableLanIPv4("192.168.5.62")).toBe(true);
  expect(isUsableLanIPv4("10.0.0.12")).toBe(true);
  expect(isUsableLanIPv4("172.16.1.4")).toBe(true);
  expect(isUsableLanIPv4("0.0.0.0")).toBe(false);
  expect(isUsableLanIPv4("127.0.0.1")).toBe(false);
  expect(isUsableLanIPv4("100.84.185.72")).toBe(false);
  expect(isUsableLanIPv4("169.254.1.1")).toBe(false);
  expect(isUsableLanIPv4("255.255.255.255")).toBe(false);
});

it("selects the Wi-Fi address and ignores Tailscale and loopback interfaces", () => {
  const chosen = selectLanAddress({
    lo0: [{ address: "127.0.0.1", family: "IPv4", internal: true, mac: "", netmask: "255.0.0.0", cidr: "127.0.0.1/8" }],
    en0: [{ address: "192.168.5.62", family: "IPv4", internal: false, mac: "", netmask: "255.255.255.0", cidr: "192.168.5.62/24" }],
    utun6: [{ address: "100.84.185.72", family: "IPv4", internal: false, mac: "", netmask: "255.192.0.0", cidr: "100.84.185.72/10" }],
  });
  expect(chosen).toEqual({ name: "en0", address: "192.168.5.62" });
  expect(originMode("http://192.168.5.62:1344")).toBe("lan");
  expect(originMode("https://mac.example.ts.net:8443")).toBe("tailscale");
  expect(() => originMode("http://0.0.0.0:1344")).toThrow("Invalid phone access address.");
  expect(() => originMode("http://100.84.185.72:1344")).toThrow("Invalid phone access address.");
  expect(() => originMode("http://127.0.0.1:1344")).toThrow("Invalid phone access address.");
});

it("requires pairing on Tailscale and only on home Wi-Fi when the setting is on", () => {
  expect(pairingRequired({ origin: "https://mac.example.ts.net:8443", mode: "tailscale" })).toBe(true);
  expect(pairingRequired({ origin: "http://192.168.5.62:1344", mode: "lan" })).toBe(false);
  expect(pairingRequired({ origin: "http://192.168.5.62:1344", mode: "lan", requirePairing: false })).toBe(false);
  expect(pairingRequired({ origin: "http://192.168.5.62:1344", mode: "lan", requirePairing: true })).toBe(true);
});
