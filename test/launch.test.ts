import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { Saved } from "../format";
import { carried } from "../pictures";
import { ADA, GRACE, type Harness, module, start } from "./harness";

let h: Harness | undefined;
afterEach(async () => {
  await h?.cleanup();
  h = undefined;
});

const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const MISSING = {
  status: 404,
  url: "https://scontent.cdninstagram.com/gone.jpg",
  headers: { "content-type": "text/plain" },
  body: "not found",
};

function order(text: string, ...parts: string[]): number[] {
  return parts.map((part) => text.indexOf(part));
}

function ascending(numbers: number[]): boolean {
  return numbers.every((n, i) => n >= 0 && (i === 0 || n > (numbers[i - 1] ?? 0)));
}

test("opening a card reads the thread, older pages included, oldest first", async () => {
  h = await start();
  const item = await module.open?.("dm", ADA);
  expect(item).toMatchObject({
    title: "Ada Lovelace",
    url: `https://www.instagram.com/direct/t/${ADA}/`,
    people: ["Ada Lovelace"],
  });
  const markdown = item?.markdown ?? "";
  expect(
    ascending(
      order(
        markdown,
        "Earlier note about the invoice.",
        "Thanks for the earlier note, Ada.",
        "Hi! The booking page is broken on mobile.",
        "(1 picture)",
        "Sure, send me a screenshot",
        "Can you look at the booking page?",
        "Shared post: https://www.instagram.com/p/CxYz123AbcD/",
      ),
    ),
  ).toBe(true);
  expect(markdown).toContain("> Booking page v2 preview");
  expect(item?.files).toEqual([
    {
      id: "1",
      name: "Picture 1",
      url: "https://scontent.cdninstagram.com/v/t51/screenshot-1.jpg",
    },
  ]);
  const detail = h.helper.fetches("IGDThreadDetailQuery");
  const older = h.helper.fetches("IGDMessageListOffMsysQuery");
  expect(detail).toHaveLength(1);
  expect(older).toHaveLength(1);
  expect(JSON.parse(older[0]?.form["variables"] ?? "{}")).toMatchObject({
    before: "older-cursor-1",
    id: ADA,
  });
  // Opening a card never fetches a picture: it only lists their addresses.
  expect(h.helper.fetches("picture")).toEqual([]);
});

test("a session from a DM carries the thread oldest first, its pictures and the shared post's caption and image", async () => {
  h = await start();
  const launch = await module.launch?.("dm", ADA, "", { again: false });
  expect(launch?.name).toBe("Ada Lovelace");
  const prompt = launch?.prompt ?? "";
  expect(prompt).toContain("An Instagram DM conversation with @ada.codes was picked");
  expect(prompt).toContain(`Thread: https://www.instagram.com/direct/t/${ADA}/`);
  expect(prompt).toContain("The last 6 messages, oldest first:");
  const dir = join(h.folder, "threads", ADA);
  expect(
    ascending(
      order(
        prompt,
        "> ada.codes (",
        "Earlier note about the invoice.",
        "Thanks for the earlier note, Ada.",
        "Hi! The booking page is broken on mobile.",
        `[picture: ${join(dir, "1.png")}]`,
        "Sure, send me a screenshot",
        "Can you look at the booking page?",
        "[shared post by jimmy_dev: https://www.instagram.com/p/CxYz123AbcD/ (media id 3400000000000009999)]",
      ),
    ),
  ).toBe(true);
  // The post's own caption, read from its media info, not only the DM's preview of it.
  expect(prompt).toContain(
    "The shared post (by jimmy_dev): https://www.instagram.com/p/CxYz123AbcD/",
  );
  expect(prompt).toContain("Its caption: Booking page v2 preview. Feedback welcome!");
  expect(prompt).toContain(`Its picture is attached and saved at ${join(dir, "shared-1.png")}`);
  expect(prompt).toContain("2 pictures are attached to this message");
  expect(prompt).toContain("instagram_reply");

  // The thread's picture and the post's picture are both attached and on disk.
  expect(launch?.images).toEqual([
    { mediaType: "image/png", data: PNG },
    { mediaType: "image/png", data: PNG },
  ]);
  expect((await readFile(join(dir, "1.png"))).byteLength).toBeGreaterThan(20);
  expect((await readFile(join(dir, "shared-1.png"))).byteLength).toBeGreaterThan(20);

  const asked = h.helper.fetches("picture").map((c) => c.url);
  expect(asked).toEqual([
    "https://scontent.cdninstagram.com/v/t51/screenshot-1.jpg",
    "https://scontent.cdninstagram.com/v/t51/media-full.jpg",
  ]);
  // Pictures come from the CDN without the reader's cookies.
  for (const call of h.helper.fetches("picture")) {
    expect(call.request.credentials).toBe("omit");
    expect(call.options["cookies"]).toBeUndefined();
  }
  expect(h.helper.fetches("media.info").map((c) => c.url)).toEqual([
    "https://www.instagram.com/api/v1/media/3400000000000009999/info/",
  ]);
});

test("a story reply carries the story's caption and picture from the DM, without asking for its media", async () => {
  h = await start({ before: (helper) => helper.reply("IGDThreadDetailQuery", "thread-story") });
  const launch = await module.launch?.("dm", GRACE, "", { again: false });
  const prompt = launch?.prompt ?? "";
  expect(prompt).toContain(
    "The story that was replied to: https://www.instagram.com/stories/jimmy_dev/3400000000000001234/",
  );
  expect(prompt).toContain(
    "[the story that was replied to: https://www.instagram.com/stories/jimmy_dev/3400000000000001234/]",
  );
  expect(prompt).toContain("Its caption: Sunset over the harbour");
  expect(launch?.images).toHaveLength(1);
  expect(h.helper.fetches("media.info")).toEqual([]);
  expect(h.helper.fetches("picture").map((c) => c.url)).toEqual([
    "https://scontent.cdninstagram.com/v/t51/story-preview.jpg",
  ]);
});

test("when the shared post cannot be read, the DM's own preview of it is used", async () => {
  h = await start({ before: (helper) => helper.reply("media.info", MISSING) });
  const launch = await module.launch?.("dm", ADA, "", { again: false });
  const prompt = launch?.prompt ?? "";
  expect(prompt).toContain("Its caption: Booking page v2 preview\n");
  expect(h.helper.fetches("picture").map((c) => c.url)).toContain(
    "https://scontent.cdninstagram.com/v/t51/shared-preview.jpg",
  );
});

test("pictures that cannot be fetched stay as addresses, and the prompt says so", async () => {
  h = await start({ before: (helper) => helper.reply("picture", MISSING) });
  const launch = await module.launch?.("dm", ADA, "", { again: false });
  const prompt = launch?.prompt ?? "";
  expect(launch?.images).toEqual([]);
  expect(prompt).toContain("[picture: https://scontent.cdninstagram.com/v/t51/screenshot-1.jpg]");
  expect(prompt).toContain("No pictures could be read from it.");
  expect(prompt).toContain("Its picture could not be read.");
});

test("a conversation that already has a session is not started again without 'again'", async () => {
  h = await start();
  await module.launched?.("dm", ADA, "sess-1111");
  const refused = await module.launch?.("dm", ADA, "", { again: false });
  expect(refused?.prompt).toBe("");
  expect(refused?.message).toContain("is already a session");
  const again = await module.launch?.("dm", ADA, "again", { again: true });
  expect(again?.prompt).toContain("An Instagram DM conversation");
  const typed = await module.launch?.("dm", ADA, "also check the invoice", { again: false });
  expect(typed?.prompt).toContain("An Instagram DM conversation");
});

test("a card that is no longer on the board, and a Helper that went away, are said plainly", async () => {
  h = await start();
  await expect(module.launch?.("dm", "no-such-thread", "", { again: false })).rejects.toThrow(
    "not on the board any more",
  );
  await expect(module.open?.("dm", "no-such-thread")).rejects.toThrow("not on the board any more");
  h.helper.setStatus({ userScripts: false });
  await expect(module.launch?.("dm", ADA, "", { again: false })).rejects.toThrow(
    "Switch on user scripts",
  );
});

test("only Instagram's own picture hosts are fetched", async () => {
  h = await start();
  expect(await h.instagram.fetchPicture("https://evil.example/x.jpg")).toBeNull();
  expect(await h.instagram.fetchPicture("https://www.instagram.com/p/x.jpg")).toBeNull();
  expect(h.helper.fetches("picture")).toEqual([]);
  expect(await h.instagram.fetchPicture("https://scontent-arn2-1.xx.fbcdn.net/v/a.jpg")).toEqual({
    mediaType: "image/png",
    base64: PNG,
  });
});

test("a first message carries at most twenty pictures of a type a turn takes", () => {
  const png = (n: number): Saved => ({
    path: `/p/${n}.png`,
    mediaType: "image/png",
    base64: `b${n}`,
  });
  const many = Array.from({ length: 25 }, (_, i) => png(i));
  const out = carried([...many, { path: "/p/x.svg", mediaType: "image/svg+xml", base64: "svg" }]);
  expect(out).toHaveLength(20);
  expect(out[0]?.data).toBe("b5");
  expect(out.at(-1)?.data).toBe("b24");
  expect(
    carried([{ path: "/p/big.png", mediaType: "image/png", base64: "x".repeat(17_000_000) }]),
  ).toEqual([]);
});

test("linking the session makes a chip and tints the card", async () => {
  h = await start();
  await module.launched?.("dm", ADA, "sess-1111");
  expect(h.instagram.sessionsOf(ADA)).toEqual(["sess-1111"]);
  await module.action?.(`conv:${ADA}`, "unlink:sess-1111");
  expect(h.instagram.sessionsOf(ADA)).toEqual([]);
  expect(h.api.shown.at(-1)?.bySession["sess-1111"]).toBeUndefined();
});
