// Following a Google Maps share link on the server (services/placeLink.ts). The network step is a stub: each test
// says where Google would redirect.
import { describe, expect, it } from "vitest";
import { resolvePlaceLink } from "../services/placeLink.js";

const SHORT = "https://maps.app.goo.gl/pQ8cR4qZ1nWj7Kx2A";
const TARGET = "https://www.google.com/maps/place/%E5%8F%B0%E5%8C%97101/@25.0339639,121.5618973,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d25.0339639!4d121.5644722";
const redirects = (map: Record<string, string | null>) => async (url: string) => map[url] ?? null;

describe("resolvePlaceLink", () => {
  it("a share link is followed to the place it leads to; the pasted link is kept as the source", async () => {
    expect(await resolvePlaceLink(SHORT, redirects({ [SHORT]: TARGET })))
      .toEqual({ ok: true, link: { name: "台北101", lat: 25.033964, lng: 121.564472, url: SHORT } });
  });

  it("an old goo.gl/maps link that leads through maps.app.goo.gl", async () => {
    const old = "https://goo.gl/maps/3fYqJ8uZr2C2";
    expect(await resolvePlaceLink(old, redirects({ [old]: SHORT, [SHORT]: TARGET }))).toMatchObject({ ok: true, link: { lat: 25.033964, url: old } });
  });

  it("a full link is read without any request", async () => {
    let asked = 0;
    const r = await resolvePlaceLink(TARGET, async () => { asked++; return null; });
    expect(r.ok).toBe(true);
    expect(asked).toBe(0);
  });

  // Negative controls.
  it("a redirect that leaves Google Maps is not followed", async () => {
    expect(await resolvePlaceLink(SHORT, redirects({ [SHORT]: "https://evil.example/maps/@1,2,3z" }))).toEqual({ ok: false, reason: "no_coordinates" });
    expect(await resolvePlaceLink(SHORT, redirects({ [SHORT]: "http://127.0.0.1/" }))).toEqual({ ok: false, reason: "no_coordinates" });
  });

  it("a loop of share links ends", async () => {
    const other = "https://maps.app.goo.gl/other";
    expect(await resolvePlaceLink(SHORT, redirects({ [SHORT]: other, [other]: SHORT }))).toEqual({ ok: false, reason: "no_coordinates" });
  });

  it("Google unreachable is said as such", async () => {
    expect(await resolvePlaceLink(SHORT, async () => { throw new Error("offline"); })).toEqual({ ok: false, reason: "unreachable" });
  });
});
