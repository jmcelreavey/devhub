import { afterEach, describe, expect, it, vi } from "vitest";
import { notify, notifyPermission } from "@/lib/desktop/bridge";

afterEach(() => { vi.unstubAllGlobals(); vi.resetModules(); });

describe("notification runtime boundary", () => {
  it("requests browser permission immediately on the gesture, once across remounts and refresh", async () => {
    const values = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (key: string) => values.get(key), setItem: (key: string, value: string) => values.set(key, value) });
    vi.stubGlobal("window", {});
    const requestPermission = vi.fn().mockResolvedValue("granted");
    vi.stubGlobal("Notification", { permission: "default", requestPermission });
    const { requestFeedNotificationPermission } = await import("./permission");
    const pending = requestFeedNotificationPermission();
    expect(requestPermission).toHaveBeenCalledOnce();
    await pending;
    await requestFeedNotificationPermission();
    vi.resetModules();
    const refreshed = await import("./permission");
    await refreshed.requestFeedNotificationPermission();
    expect(requestPermission).toHaveBeenCalledOnce();
  });

  it("delivers through the Web Notification API without a desktop bridge", async () => {
    vi.stubGlobal("window", {});
    const Notification = vi.fn(function () {});
    Object.assign(Notification, { permission: "granted" });
    vi.stubGlobal("Notification", Notification);
    expect(await notifyPermission()).toBe("granted");
    await notify("DevHub needs you", "An agent needs you.");
    expect(Notification).toHaveBeenCalledWith("DevHub needs you", { body: "An agent needs you." });
  });

  it("uses native permission and delivery when Web Notifications are absent", async () => {
    const invoke = vi.fn().mockResolvedValue(true);
    vi.stubGlobal("window", { __TAURI_INTERNALS__: { invoke } });
    vi.stubGlobal("Notification", undefined);
    expect(await notifyPermission()).toBe("granted");
    await notify("DevHub needs you", "An agent needs you.");
    expect(invoke).toHaveBeenCalledWith("plugin:notification|is_permission_granted");
    expect(invoke).toHaveBeenCalledWith("plugin:notification|notify", { options: { title: "DevHub needs you", body: "An agent needs you." } });
  });
});
