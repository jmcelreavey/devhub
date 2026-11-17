"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import Link from "@/lib/navigation";
import { ExternalLink, RotateCw, X } from "lucide-react";
import { usePathname, useRouter, useSearchParams } from "@/lib/navigation";
import { SkeletonRows } from "@/components/ui/SkeletonRows";
import { useConfirm } from "@/components/shell/ConfirmDialog";
import { readSidePanelWidth, SidePanel, SidePanelControls } from "@/components/shell/SidePanel";
import { HoverTip } from "@/components/ui/HoverTip";
import { useIsMobile } from "@/lib/hooks/use-is-mobile";
import { useLive } from "@/lib/hooks/use-fetch";
import { AGENT_CONVERSATION_EVENT } from "@/lib/agent-handoff";
import { isDesktop, openInBrowser } from "@/lib/desktop/bridge";
import { requestErrorMessage } from "@/lib/request-error";
import { setPaseoBackground, usePaseoChrome } from "@/lib/paseo/appearance";
import { resolvePaseoLink } from "@/lib/paseo/link";
import { useWorkspaceTabs } from "@/components/shell/WorkspaceTabs";

/**
 * Paseo syncs its stack with history.go() inside the Send gesture. That call
 * shares the window's session history, so it can step DevHub back to the
 * previous page. The sandbox blocks ancestor navigation (including
 * user-activated history traversals) and leaves the frame's own history alone.
 */
const PASEO_FRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals";
const CHAT_PANEL_WIDTH_KEY = "chat-panel-width";
const CHAT_PANEL_DEFAULT_WIDTH = 480;

function availableWidthAtDefaultPageMax(main: HTMLElement, page: HTMLElement): number {
  const previous = page.style.getPropertyValue("--page-max");
  const priority = page.style.getPropertyPriority("--page-max");
  try {
    page.style.setProperty("--page-max", getComputedStyle(document.documentElement).getPropertyValue("--page-max"));
    return main.getBoundingClientRect().right - page.getBoundingClientRect().right;
  } finally {
    if (previous) page.style.setProperty("--page-max", previous, priority);
    else page.style.removeProperty("--page-max");
  }
}

/** This frame has no activity subscriptions: only local navigation can select a chat. */
export function PersistentAgents({ sideRun }: { sideRun?: { id: string; conversationId?: string } } = {}) {
  const router = useRouter();
  const { openHref } = useWorkspaceTabs();
  const chrome = usePaseoChrome();
  const pathname = usePathname();
  const params = useSearchParams();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [panelTop, setPanelTop] = useState(0);
  const autoOpenChecked = useRef(false);
  const isMobile = useIsMobile();
  const { data: connection } = useLive<{ connected: boolean }>(sideRun ? null : "/api/agent/connection", { refreshInterval: 0 });
  const desktopKeyboard = (sidebarOpen || Boolean(sideRun)) && !isMobile;
  const desktopKeyboardRef = useRef(desktopKeyboard);
  const fullPage = pathname === "/agents" && !["connection", "usage", "tools"].includes(params.get("view") ?? "");
  const active = Boolean(sideRun) || sidebarOpen || fullPage;
  const conversation = sideRun?.conversationId ?? (!sideRun && fullPage ? params.get("conversation") : null);
  const runLink = sideRun?.id ?? (fullPage ? params.get("run") : null);
  const [origin, setOrigin] = useState<string>();
  const [error, setError] = useState<string>();
  const [setupHelp, setSetupHelp] = useState<{ detail: string | null; setupHref: string | null }>({ detail: null, setupHref: null });
  const [loading, setLoading] = useState(false);
  const [chatError, setChatError] = useState<string>();
  const [chatRetryable, setChatRetryable] = useState(false);
  const [retry, setRetry] = useState(0);
  const [resolvedUrl, setResolvedUrl] = useState<string>();
  const [frameSrc, setFrameSrc] = useState<string>();
  const [auth, setAuth] = useState<{ type: "skip" } | { type: "credentials"; serverId: string; password: string }>();
  const frame = useRef<HTMLIFrameElement>(null);
  const attempted = useRef(false);
  const appliedLink = useRef("");
  const dismissedLink = useRef("");
  const appliedRequest = useRef(0);
  const [requested, setRequested] = useState<{ id?: string; runId?: string; serial: number }>();
  const [startingLabel, setStartingLabel] = useState<string>();
  const pendingSince = useRef(0);
  const pendingQuery = useRef("");
  const canNavigate = useRef(false);
  const pendingNavigate = useRef<string | null>(null);
  const frameSrcRef = useRef<string | null>(null);
  const confirm = useConfirm();
  useEffect(() => {
    if (sideRun) return;
    const toggle = () => { autoOpenChecked.current = true; setSidebarOpen(value => !value); };
    const close = () => { autoOpenChecked.current = true; setSidebarOpen(false); };
    const events = ["devhub:notes-toggle", "devhub:notes-open-today", "devhub:notes-open-path", "devhub:tasks-toggle", "devhub:diagrams-toggle"];
    window.addEventListener("devhub:agents-toggle", toggle);
    for (const event of events) window.addEventListener(event, close);
    return () => {
      window.removeEventListener("devhub:agents-toggle", toggle);
      for (const event of events) window.removeEventListener(event, close);
    };
  }, [sideRun]);
  useEffect(() => {
    if (sideRun) return;
    window.dispatchEvent(new CustomEvent("devhub:agents-sidebar", { detail: sidebarOpen }));
  }, [sidebarOpen, sideRun]);
  useEffect(() => {
    if (!fullPage) return;
    autoOpenChecked.current = true;
    setSidebarOpen(false);
  }, [fullPage]);
  useEffect(() => {
    if (sideRun || autoOpenChecked.current || !connection) return;
    if (!connection.connected || fullPage || isMobile) { autoOpenChecked.current = true; return; }
    const main = document.getElementById("main-content");
    if (!main) return;
    // Full-width pages also start with a constrained loading skeleton.
    const checkAvailableSpace = () => {
      if (autoOpenChecked.current) return true;
      const activePage = main.querySelector(".workspace-tab-panel:not([hidden])");
      if (!activePage || activePage.querySelector(".page-loading")) return false;
      autoOpenChecked.current = true;
      const page = activePage.querySelector<HTMLElement>(".page-wrapper");
      if (page) {
        const availableWidth = availableWidthAtDefaultPageMax(main, page);
        if (availableWidth >= readSidePanelWidth(CHAT_PANEL_WIDTH_KEY, CHAT_PANEL_DEFAULT_WIDTH)) setSidebarOpen(true);
      }
      return true;
    };
    if (checkAvailableSpace()) return;
    const observer = new MutationObserver(() => { if (checkAvailableSpace()) observer.disconnect(); });
    observer.observe(main, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [connection, fullPage, isMobile, sideRun]);
  useLayoutEffect(() => {
    if (!sidebarOpen || isMobile) return;
    const main = document.getElementById("main-content");
    if (!main) return;
    const updateTop = () => setPanelTop(main.getBoundingClientRect().top);
    updateTop();
    const observer = new ResizeObserver(updateTop);
    observer.observe(main);
    return () => observer.disconnect();
  }, [sidebarOpen, isMobile]);
  useEffect(() => {
    desktopKeyboardRef.current = desktopKeyboard;
    if (origin) frame.current?.contentWindow?.postMessage({ type: "devhub:paseo:keyboard", desktopKeyboard }, origin);
  }, [desktopKeyboard, origin]);
  useEffect(() => { if (!conversation && !runLink) dismissedLink.current = ""; }, [conversation, runLink]);
  useEffect(() => {
    if (!origin || !auth) return;
    // The desktop webview silently answers window.confirm() with false, so Paseo's archive prompts never appear.
    const bridgeConfirm = isDesktop();
    const answerConfirm = async (source: Window, data: { id?: unknown; message?: unknown }) => {
      if (!Number.isSafeInteger(data.id) || typeof data.message !== "string") return;
      // Paseo's web fallback asks for `${title}\n\n${message}`.
      const [title, ...rest] = data.message.slice(0, 4000).split("\n\n");
      const ok = await confirm({ title: title || "Confirm", message: rest.join("\n\n") || undefined });
      source.postMessage({ type: "devhub:paseo:confirm-result", id: data.id, ok }, origin);
    };
    const onFrameMessage = async (event: MessageEvent) => {
      const source = event.source;
      if (!source || event.origin !== origin || source !== frame.current?.contentWindow) return;
      if (event.data?.type === "devhub:paseo:appearance") { if (!sideRun) setPaseoBackground(event.data.background); return; }
      if (event.data?.type === "devhub:paseo:location") {
        try { const target = new URL(event.data.url); if (target.origin === origin) setResolvedUrl(target.href); } catch { /* Ignore malformed frame messages. */ }
        return;
      }
      if (event.data?.type === "devhub:paseo:confirm") { void answerConfirm(source as Window, event.data); return; }
      // The desktop webview blocks window.open() inside the frame, so Paseo sends links here instead.
      if (event.data?.type === "devhub:paseo:open-link") {
        const link = resolvePaseoLink(event.data.url, window.location.origin);
        if (link?.kind === "internal") openHref(link.href, { newTab: true });
        else if (link) void openInBrowser(link.href);
        return;
      }
      if (event.data?.type !== "devhub:paseo:ready") return;
      canNavigate.current = event.data.navigate === true;
      const queued = pendingNavigate.current;
      pendingNavigate.current = null;
      // Unpatched frames cannot switch in place; load the queued chat with one src change.
      if (queued && !canNavigate.current) {
        if (frame.current && frame.current.src !== queued) frame.current.src = queued;
        return;
      }
      // Send navigate before credentials so a still-waiting bootstrap boots on the chat URL.
      if (queued) (source as Window).postMessage({ type: "devhub:paseo:navigate", url: queued }, origin);
      if (auth.type === "skip") {
        (source as Window).postMessage({ type: "devhub:paseo:skip", bridgeConfirm, desktopKeyboard: desktopKeyboardRef.current }, origin);
        return;
      }
      (source as Window).postMessage({ type: "devhub:paseo:credentials", serverId: auth.serverId, password: auth.password, bridgeConfirm, desktopKeyboard: desktopKeyboardRef.current }, origin);
    };
    window.addEventListener("message", onFrameMessage);
    return () => window.removeEventListener("message", onFrameMessage);
  }, [origin, auth, confirm, sideRun, openHref]);
  useEffect(() => {
    const open = (event: Event) => {
      if (sideRun) return;
      const detail = (event as CustomEvent<unknown>).detail;
      const id = typeof detail === "string" ? detail : undefined;
      const runId = detail && typeof detail === "object" && "runId" in detail && typeof detail.runId === "string" ? detail.runId : undefined;
      if (!id && !runId) return;
      autoOpenChecked.current = true;
      setSidebarOpen(true);
      setRequested(previous => ({ id, runId, serial: (previous?.serial ?? 0) + 1 }));
    };
    window.addEventListener(AGENT_CONVERSATION_EVENT, open);
    return () => window.removeEventListener(AGENT_CONVERSATION_EVENT, open);
  }, [sideRun]);

  const connect = useCallback(async () => {
    setLoading(true);
    setError(undefined);
    setSetupHelp({ detail: null, setupHref: null });
    setAuth(undefined);
    setFrameSrc(undefined);
    frameSrcRef.current = null;
    canNavigate.current = false;
    pendingNavigate.current = null;
    try {
      const response = await fetch("/api/agent/connection", { signal: AbortSignal.timeout(15_000) });
      const data = await response.json() as { connected?: boolean; error?: string; origin?: string; phonePaired?: boolean; detail?: unknown; setupHref?: unknown };
      if (!response.ok || !data.connected || typeof data.origin !== "string") {
        setSetupHelp({
          detail: typeof data.detail === "string" ? data.detail : null,
          setupHref: typeof data.setupHref === "string" ? data.setupHref : null,
        });
        throw new Error(data.error || "Paseo isn't running.");
      }
      const address = new URL(data.origin);
      // Paseo's web UI keeps its login per origin: match the dashboard's loopback
      // name so it's asked for once, the same host /api/paseo/open redirects to.
      if (["localhost", "127.0.0.1", "[::1]"].includes(window.location.hostname)) address.hostname = window.location.hostname;
      else if (!data.phonePaired || address.protocol !== "https:" || address.hostname !== window.location.hostname) throw new Error("Pair this phone from Status on your computer to use Agents.");
      const boot = await fetch("/api/agent/connection/bootstrap", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}", cache: "no-store", signal: AbortSignal.timeout(15_000) });
      if (boot.status === 204) setAuth({ type: "skip" });
      else {
        const creds = await boot.json() as { serverId?: string; password?: string; error?: string };
        if (!boot.ok || !creds.serverId || !creds.password) throw new Error(creds.error || "Could not prepare the Paseo connection.");
        setAuth({ type: "credentials", serverId: creds.serverId, password: creds.password });
      }
      setOrigin(address.origin);
    } catch (err) {
      setAuth(undefined);
      setError(requestErrorMessage(err, "Could not connect to Agents."));
    }
    finally { setLoading(false); }
  }, []);

  useEffect(() => {
    if (pathname === "/agents" && params.get("view") === "connection") attempted.current = false;
    if (!active || attempted.current) return;
    attempted.current = true;
    void connect();
  }, [active, connect, pathname, params]);

  const showFrame = useCallback((url: string, frameOrigin: string) => {
    setResolvedUrl(url);
    if (canNavigate.current && frame.current?.contentWindow) {
      frame.current.contentWindow.postMessage({ type: "devhub:paseo:navigate", url }, frameOrigin);
      return;
    }
    if (frameSrcRef.current) {
      pendingNavigate.current = url;
      return;
    }
    frameSrcRef.current = url;
    setFrameSrc(url);
  }, []);

  // Resolve before navigating: a missing chat must never replace Paseo with an API error.
  useEffect(() => {
    if (!active || !origin || !auth) return;
    const explicit = requested && appliedRequest.current !== requested.serial;
    const agent = explicit ? requested.id : conversation;
    const run = explicit ? requested.runId : runLink;
    const query = agent ? `agent=${encodeURIComponent(agent)}` : run ? `run=${encodeURIComponent(run)}` : "";
    if (!query) {
      if (!frameSrcRef.current) {
        const home = `${origin}/`;
        frameSrcRef.current = home;
        setFrameSrc(home);
      }
      return;
    }
    const link = origin + ":" + query;
    if (!explicit && (appliedLink.current === link || dismissedLink.current === link)) return;
    let cancelled = false;
    let timer: number | undefined;
    if (pendingQuery.current !== query) {
      pendingQuery.current = query;
      pendingSince.current = 0;
    }
    void (async () => {
      let retryable = true;
      try {
        const response = await fetch(`/api/paseo/open?${query}&format=json`, { signal: AbortSignal.timeout(15_000) });
        const data = await response.json() as { url?: string; error?: string; starting?: boolean };
        if (cancelled) return;
        if (response.status === 404 && data.starting) {
          if (!pendingSince.current) pendingSince.current = Date.now();
          if (Date.now() - pendingSince.current > 120_000) {
            pendingSince.current = 0;
            setStartingLabel(undefined);
            setChatRetryable(true);
            throw new Error(data.error || "The agent is still starting. Check Activity, then try again.");
          }
          setChatError(undefined);
          setStartingLabel(data.error || "Starting the agent…");
          timer = window.setTimeout(() => { if (!cancelled) setRetry((value) => value + 1); }, 400);
          return;
        }
        pendingSince.current = 0;
        setStartingLabel(undefined);
        if (!response.ok || !data.url) {
          retryable = response.status >= 500;
          setChatRetryable(retryable);
          throw new Error(data.error || "This chat could not be opened.");
        }
        const target = new URL(data.url);
        if (target.origin !== origin) {
          retryable = false;
          setChatRetryable(false);
          throw new Error("This chat belongs to a different Paseo connection.");
        }
        showFrame(target.href, origin);
        appliedLink.current = link;
        if (explicit) appliedRequest.current = requested.serial;
        setChatError(undefined);
      } catch (err) {
        if (!cancelled) { setChatRetryable(retryable); setChatError(requestErrorMessage(err, "This chat could not be opened.")); }
      }
    })();
    return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer); };
  }, [active, origin, auth, conversation, runLink, requested, retry, showFrame]);

  if (!active && !origin) return null;
  return (
    <SidePanel open={active} onClose={() => setSidebarOpen(false)} storageKey={CHAT_PANEL_WIDTH_KEY} defaultWidth={CHAT_PANEL_DEFAULT_WIDTH} topOffset={panelTop} ariaLabel="Agents chats" mode={sidebarOpen ? "panel" : "inline"} keepMounted reserveSpace={sidebarOpen} inlineStyle={{ position: "absolute", inset: sideRun ? "0" : "40px 0 0", background: "var(--bg)" }} style={chrome}>
      {(origin || sidebarOpen) && <div data-panel-drag-handle className={`flex shrink-0 items-center justify-end gap-2 px-3 text-xs ${sideRun || sidebarOpen ? "border-b border-border bg-bg-surface h-12" : "absolute right-0 -top-10 h-10 z-10"}`}>
        {sidebarOpen && <span className="mr-auto font-medium">Chat</span>}
        {origin && <HoverTip label="Open in Paseo"><button type="button" className="hub-icon-btn relative" aria-label="Open in Paseo" onClick={() => void openInBrowser(resolvedUrl ?? origin)}><span aria-hidden className="block h-5 w-5 bg-current" style={{ mask: "url(/icons/paseo.svg) center / contain no-repeat" }} /><ExternalLink size={9} aria-hidden className="absolute -right-0.5 -top-0.5" /></button></HoverTip>}
        {sidebarOpen && <>
          <button className="hub-icon-btn" aria-label="Open chat in full page" title="Open in full page" onClick={() => { setSidebarOpen(false); router.push("/agents"); }}><ExternalLink size={16} /></button>
          <SidePanelControls closeLabel="Close chat panel" />
        </>}
      </div>}
      {startingLabel && active ? <p className="px-4 py-2 text-xs text-text-muted" role="status">{startingLabel}</p> : null}
      {error && <div className="tone-panel tone-panel--warning m-4" role="alert">
        <p>{error}</p>
        {setupHelp.detail ? <details className="mt-2 text-xs"><summary>Developer detail</summary><p className="mt-1">{setupHelp.detail}</p></details> : null}
        <div className="flex gap-3 mt-3">
          {setupHelp.setupHref ? <Link className="btn btn-primary" href={setupHelp.setupHref}>Go to Setup → Tools</Link> : null}
          <Link className="btn btn-ghost" href="/agents?view=connection">Check Paseo</Link>
          <button className="btn btn-ghost" onClick={() => void connect()} disabled={loading}>Retry</button>
        </div>
      </div>}
      {chatError && <div className="tone-panel tone-panel--warning flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-2 text-xs" role="alert">
        <p className="flex-1 min-w-48">{chatError}</p>
        <div className="flex items-center gap-2">
          {chatRetryable && <button className="btn btn-ghost gap-1" onClick={() => setRetry(value => value + 1)}><RotateCw size={12} />Try again</button>}
          <Link className="btn btn-ghost" href="/agents?view=connection">Check connection</Link>
          <button className="btn btn-ghost" aria-label="Dismiss chat error" onClick={() => {
            const query = conversation ? `agent=${encodeURIComponent(conversation)}` : runLink ? `run=${encodeURIComponent(runLink)}` : "";
            if (query) dismissedLink.current = origin + ":" + query;
            setChatError(undefined);
            setRequested(undefined);
            if (!sideRun) router.replace("/agents");
          }}><X size={14} /></button>
        </div>
      </div>}
      {!error && !(origin && auth && frameSrc) && <div className="flex h-full min-h-0 flex-col justify-between p-6" aria-label="Loading Agents"><SkeletonRows count={5} variant="block" height={48} /><div className="skeleton mt-4" style={{ height: 44, borderRadius: "var(--radius)" }} /></div>}
      {origin && auth && frameSrc && <iframe ref={frame} src={frameSrc} title="Agents — Paseo" className="w-full flex-1 border-0 min-h-0" sandbox={PASEO_FRAME_SANDBOX} allow="clipboard-read; clipboard-write" />}
    </SidePanel>
  );
}
