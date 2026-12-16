/**
 * Which section of the site a page is in (amendment 6, decision D).
 *
 * One game page serves both sections, so the address is the only thing that
 * tells it which it is. That makes this small function load-bearing: get it
 * wrong one way and Yeti Jump opens runs on Cosmic Jump's leaderboard; get it
 * wrong the other and Cosmic Jump offers a cast it does not have.
 */
import { Mode } from "@cosmic-jump/core";
import { describe, expect, it } from "vitest";
import { EDITIONS, editionOf } from "../src/edition.js";

describe("the edition an address belongs to", () => {
  it("reads Yeti Jump from the section's own paths", () => {
    for (const path of ["/yeti", "/yeti/", "/yeti/play", "/yeti/play/"]) {
      expect(editionOf(path).id, path).toBe("yeti");
    }
  });

  it("reads Cosmic Jump from everything else", () => {
    for (const path of ["/", "/play", "/play/", "", "/index.html"]) {
      expect(editionOf(path).id, path).toBe("cosmic");
    }
  });

  it("matches the first path segment, not a prefix of it", () => {
    // `/yetis-and-friends` is somebody else's page, not this section's.
    expect(editionOf("/yetis-and-friends").id).toBe("cosmic");
    expect(editionOf("/yeti-jump").id).toBe("cosmic");
  });

  it("gives each section its own climb, and only Yeti Jump a fixed one", () => {
    expect(editionOf("/").climb).toBe(Mode.CLASSIC);
    expect(editionOf("/").fixedClimb).toBe(false);
    expect(editionOf("/yeti").climb).toBe(Mode.YETI);
    expect(editionOf("/yeti").fixedClimb).toBe(true);
  });

  it("points each section at its own pages and its own wordmark", () => {
    // A Play button that left the section would be the easiest way to lose a
    // player in the middle of a collaboration.
    for (const edition of EDITIONS) {
      expect(editionOf(edition.play).id, edition.play).toBe(edition.id);
      expect(editionOf(edition.home).id, edition.home).toBe(edition.id);
      expect(edition.wordmark.endsWith(".svg"), edition.id).toBe(true);
    }
    expect(EDITIONS.map((edition) => edition.name)).toEqual(["Cosmic Jump", "Yeti Jump"]);
  });
});
