import { describe, expect, it } from "vitest";
import { encodePlace, isGoogleMapsLink, isPlaceShortLink, decodePlace, placeMapsUrl, readPlaceLink, readResolvedPlaceLink, readImportedPlace, PLACE_ATTR } from "./place.js";

// Samples are links of the shapes Google Maps hands out (web address bar, the share sheet of the Android and iOS apps,
// the documented Maps URLs API). Coordinates are those of real places in Taiwan.
const PLACE_LINK = "https://www.google.com/maps/place/%E5%8F%B0%E5%8C%97101/@25.0339639,121.5618973,17z/data=!3m1!4b1!4m6!3m5!1s0x3442abb6da9c9e1f:0x1206bcf082fd10a6!8m2!3d25.0339639!4d121.5644722!16zL20vMDFoc2xm?entry=ttu";
const AT_LINK = "https://www.google.com/maps/@25.0478,121.5170,15z";
const Q_LINK = "https://maps.google.com/?q=25.0136,121.5415";
const API_LINK = "https://www.google.com/maps/search/?api=1&query=22.6273%2C120.3014";
const SEARCH_LINK = "https://www.google.com.tw/maps/search/%E5%9C%8B%E7%AB%8B%E8%87%BA%E7%81%A3%E5%A4%A7%E5%AD%B8/@25.0173405,121.5397518,17z";
const PLACE_PLUS_LINK = "https://www.google.com/maps/place/Taipei+Main+Station/@25.0477505,121.5170599,17z/data=!4m6!3m5!1s0x3442a9727e339109:0xc34a31ce3a4abecb!8m2!3d25.0477505!4d121.5170599";
const SHORT_LINK = "https://maps.app.goo.gl/pQ8cR4qZ1nWj7Kx2A";
const OLD_SHORT_LINK = "https://goo.gl/maps/3fYqJ8uZr2C2";

describe("readPlaceLink: the formats Google Maps hands out", () => {
  it("a /place/ link: the name from the path and the pin from the data, not where the map was looking", () => {
    const r = readPlaceLink(PLACE_LINK);
    expect(r).toEqual({ ok: true, link: { name: "台北101", lat: 25.033964, lng: 121.564472, url: PLACE_LINK } });
  });

  it("a /place/ link whose name is written with + for spaces", () => {
    const r = readPlaceLink(PLACE_PLUS_LINK);
    expect(r.ok && r.link).toMatchObject({ name: "Taipei Main Station", lat: 25.047751, lng: 121.51706 });
  });

  it("a plain map link (@lat,lng,zoom): coordinates, no name", () => {
    expect(readPlaceLink(AT_LINK)).toEqual({ ok: true, link: { name: null, lat: 25.0478, lng: 121.517, url: AT_LINK } });
  });

  it("?q=lat,lng on maps.google.com", () => {
    expect(readPlaceLink(Q_LINK)).toMatchObject({ ok: true, link: { lat: 25.0136, lng: 121.5415, name: null } });
  });

  it("the Maps URLs API form (?api=1&query=lat%2Clng)", () => {
    expect(readPlaceLink(API_LINK)).toMatchObject({ ok: true, link: { lat: 22.6273, lng: 120.3014 } });
  });

  it("a /search/name/@… link on a country domain", () => {
    expect(readPlaceLink(SEARCH_LINK)).toMatchObject({ ok: true, link: { name: "國立臺灣大學", lat: 25.017341, lng: 121.539752 } });
  });

  it("the share sheet's text: the name pasted before the link is the name", () => {
    expect(readPlaceLink(`國立臺灣大學\n${AT_LINK}`)).toMatchObject({ ok: true, link: { name: "國立臺灣大學", url: AT_LINK } });
  });

  it("a share link (maps.app.goo.gl, goo.gl/maps) is left for the server to follow", () => {
    expect(readPlaceLink(SHORT_LINK)).toEqual({ ok: false, reason: "short_link", url: SHORT_LINK });
    expect(readPlaceLink(`台北101 ${OLD_SHORT_LINK}`)).toEqual({ ok: false, reason: "short_link", url: OLD_SHORT_LINK });
    expect(isPlaceShortLink(SHORT_LINK)).toBe(true);
  });

  it("trailing punctuation pasted with the link is not part of it", () => {
    expect(readPlaceLink(`在這裡：${Q_LINK}。`)).toMatchObject({ ok: true, link: { url: Q_LINK } });
  });

  // Negative controls: each says why, and none invents a place.
  it("text without a link", () => {
    expect(readPlaceLink("台北101")).toEqual({ ok: false, reason: "no_link" });
    expect(readPlaceLink("25.03, 121.56")).toEqual({ ok: false, reason: "no_link" });
  });

  it("a link that is not Google Maps (another map, a phishing look-alike, google.com search)", () => {
    expect(readPlaceLink("https://www.openstreetmap.org/#map=17/25.03/121.56")).toEqual({ ok: false, reason: "not_google_maps" });
    expect(readPlaceLink("https://google.com.evil.example/maps/@25.03,121.56,15z")).toEqual({ ok: false, reason: "not_google_maps" });
    expect(readPlaceLink("https://www.google.com/search?q=25.03,121.56")).toEqual({ ok: false, reason: "not_google_maps" });
    expect(readPlaceLink("https://goo.gl/abc")).toEqual({ ok: false, reason: "not_google_maps" });
    expect(isGoogleMapsLink("https://maps.google.com.evil.example/?q=1,2")).toBe(false);
  });

  it("a Google Maps link that does not say where (a search by name, a route without coordinates)", () => {
    expect(readPlaceLink("https://www.google.com/maps/search/%E5%8F%B0%E5%8C%97101")).toEqual({ ok: false, reason: "no_coordinates" });
    expect(readPlaceLink("https://www.google.com/maps/dir/Taipei/Kaohsiung")).toEqual({ ok: false, reason: "no_coordinates" });
  });

  it("coordinates out of range are no place", () => {
    expect(readPlaceLink("https://maps.google.com/?q=95.1,121.5")).toEqual({ ok: false, reason: "no_coordinates" });
    expect(readPlaceLink("https://www.google.com/maps/@25.0,200.0,15z")).toEqual({ ok: false, reason: "no_coordinates" });
  });
});

describe("readResolvedPlaceLink: a share link after the server followed it", () => {
  it("keeps the pasted share link and reads the target", () => {
    expect(readResolvedPlaceLink(SHORT_LINK, PLACE_LINK)).toEqual({ ok: true, link: { name: "台北101", lat: 25.033964, lng: 121.564472, url: SHORT_LINK } });
  });
  it("the name pasted before it, when the target has none", () => {
    expect(readResolvedPlaceLink(`公館\n${SHORT_LINK}`, AT_LINK)).toMatchObject({ ok: true, link: { name: "公館" } });
  });
  it("a target that is not Google Maps, or another short link, is refused", () => {
    expect(readResolvedPlaceLink(SHORT_LINK, "https://consent.google.com/ml?continue=x")).toEqual({ ok: false, reason: "no_coordinates" });
    expect(readResolvedPlaceLink(SHORT_LINK, "https://evil.example/maps/@1,2,3z")).toEqual({ ok: false, reason: "no_coordinates" });
    expect(readResolvedPlaceLink(SHORT_LINK, SHORT_LINK)).toEqual({ ok: false, reason: "no_coordinates" });
    expect(readResolvedPlaceLink(Q_LINK, PLACE_LINK)).toEqual({ ok: false, reason: "no_link" });
  });
});

describe("an http:// link (old bookmarks, shared text): kept as https so the place can be stored", () => {
  it("a full link reads, and the place it gives encodes", () => {
    const read = readPlaceLink("http://maps.google.com/?q=25.03,121.56");
    expect(read).toEqual({ ok: true, link: { name: null, lat: 25.03, lng: 121.56, url: "https://maps.google.com/?q=25.03,121.56" } });
    if (!read.ok) throw new Error("unreachable");
    expect(() => encodePlace({ ...read.link, name: "某處" })).not.toThrow();
  });
  it("a share link is followed over https and kept as https", () => {
    expect(readPlaceLink("http://maps.app.goo.gl/abc")).toEqual({ ok: false, reason: "short_link", url: "https://maps.app.goo.gl/abc" });
    const read = readResolvedPlaceLink("http://maps.app.goo.gl/abc", PLACE_LINK);
    expect(read).toMatchObject({ ok: true, link: { url: "https://maps.app.goo.gl/abc" } });
    if (!read.ok) throw new Error("unreachable");
    expect(() => encodePlace({ ...read.link, name: read.link.name ?? "某處" })).not.toThrow();
  });
});

describe("the stored value", () => {
  it("round-trips and rounds to 6 decimals", () => {
    const value = encodePlace({ name: " 台北101 ", lat: 25.03396391, lng: 121.56447222, url: SHORT_LINK });
    expect(JSON.parse(value)).toEqual({ name: "台北101", lat: 25.033964, lng: 121.564472, url: SHORT_LINK });
    expect(decodePlace(value)).toEqual({ name: "台北101", lat: 25.033964, lng: 121.564472, url: SHORT_LINK });
    expect(PLACE_ATTR).toBe("_place");
  });

  it("refuses what is not a place", () => {
    for (const bad of [
      "", "台北", "null", "[]", "{}",
      JSON.stringify({ name: "", lat: 1, lng: 1 }),
      JSON.stringify({ name: "x", lat: 91, lng: 1 }),
      JSON.stringify({ name: "x", lat: 1, lng: -181 }),
      JSON.stringify({ name: "x", lat: "25", lng: 121 }),
      JSON.stringify({ name: "x", lat: 1, lng: 1, url: "javascript:alert(1)" }),
      JSON.stringify({ name: "x", lat: 1, lng: 1, extra: true }),
      JSON.stringify({ name: "x".repeat(201), lat: 1, lng: 1 }),
    ]) expect(decodePlace(bad), bad).toBeNull();
    expect(() => encodePlace({ name: "  ", lat: 1, lng: 1 })).toThrow();
  });

  it("「在地圖開啟」 is Google Maps' search link for the coordinates", () => {
    expect(placeMapsUrl({ lat: 25.0339639, lng: 121.5644722 })).toBe("https://www.google.com/maps/search/?api=1&query=25.033964,121.564472");
  });
});

describe("readImportedPlace: a `location` of an imported file", () => {
  it("reads any pair of coordinates, and nothing else", () => {
    const at = { lat: 25.033964, lng: 121.564472 };
    for (const value of [["25.033964", "121.564472"], "25.033964, 121.564472", "[25.033964, 121.564472]", ["25.033964,121.564472"], ["121.564472", "25.033964"]])
      expect(readImportedPlace(value), String(value)).toEqual(at);
    for (const value of [undefined, "", "台北", ["台北", "信義"], ["1", "2", "3"], "500, 900", "25.03"])
      expect(readImportedPlace(value), String(value)).toBeNull();
  });

  it("a field of very many spaces is answered at once, and spaces between two coordinates do not hide them", () => {
    const spaces = " ".repeat(200_000);
    const start = performance.now();
    expect(readImportedPlace(`1${spaces}x`)).toBeNull();
    expect(readImportedPlace(`25${spaces}121`)).toEqual({ lat: 25, lng: 121 });
    expect(performance.now() - start).toBeLessThan(1000); // about 40 s before the spaces were collapsed
  });
});
