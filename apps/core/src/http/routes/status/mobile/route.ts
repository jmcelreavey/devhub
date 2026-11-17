import { z } from "zod";
import { withErrorHandler } from "../../../../lib/api-utils";
import { decideManagement } from "../../../../lib/plugins/management-auth";
import { createPhonePairing, disablePhoneAccess, enablePhoneAccess, phoneAccessStatus, revokePairedPhones, setLanRequirePairing } from "../../../../lib/phone/access";
import { isPhoneRequest } from "../../../../lib/phone/sessions";

export const GET = withErrorHandler(async (request: Request) => {
  if (isPhoneRequest(request)) return Response.json(await phoneAccessStatus(true), { headers: { "Cache-Control": "no-store" } });
  const auth = decideManagement(request);
  if (!auth.ok) return Response.json({ error: "Open Status on this computer to manage phone access." }, { status: auth.status });
  return Response.json(await phoneAccessStatus(), { headers: { "Cache-Control": "no-store" } });
}, "phone:status");

export const POST = withErrorHandler(async (request: Request) => {
  const auth = decideManagement(request);
  if (!auth.ok || isPhoneRequest(request)) return Response.json({ error: "Manage paired phones from DevHub on this computer." }, { status: 403 });
  const { action, mode, requirePairing } = z.object({ action: z.enum(["enable", "disable", "pair", "revoke", "require-pairing"]), mode: z.enum(["lan", "tailscale"]).optional(), requirePairing: z.boolean().optional() }).strict().parse(await request.json());
  try {
    const result = action === "enable" ? await enablePhoneAccess(mode ?? "tailscale") : action === "disable" ? await disablePhoneAccess() : action === "revoke" ? await revokePairedPhones() : action === "require-pairing" ? await setLanRequirePairing(requirePairing === true) : createPhonePairing();
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Phone access could not be changed." }, { status: 409 });
  }
}, "phone:access");
