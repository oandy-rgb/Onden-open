// The discovery documents for signing an AI program in (services/aiSignIn.ts). 404 where sign-in is off.
import { Hono } from "hono";
import { authorizationServerMetadata, protectedResourceMetadata, signInAddress } from "../services/aiSignIn.js";

const router = new Hono();
const document = (make: (base: string) => object) => () => {
  const base = signInAddress();
  return base ? Response.json(make(base)) : Response.json({ error: "not_found" }, { status: 404 });
};
router.get("/oauth-protected-resource", document(protectedResourceMetadata));
router.get("/oauth-protected-resource/api/mcp/protocol", document(protectedResourceMetadata));
router.get("/oauth-authorization-server", document(authorizationServerMetadata));

export default router;
