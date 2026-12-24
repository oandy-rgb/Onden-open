import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { resetAppState } from "../../lib/appStore";
import { reads, semanticWriter } from "../../lib/data";
import { setLocalePref } from "../../lib/i18n";
import SemanticIndexWidget from "./SemanticIndexWidget";

const owner = vi.hoisted(() => ({ value: false }));
vi.mock("../../lib/capabilities", () => ({ useIsOwner: () => owner.value }));
const asOwner = () => { owner.value = true; };
const ctx = { online: true } as never;
type Status = Awaited<ReturnType<typeof reads.modules.semantic.status>>;
const status = (s: Partial<Status>) => vi.spyOn(reads.modules.semantic, "status")
  .mockResolvedValue({ ready: 0, total: 0, working: false, searching: true, model: null, ...s });
const absent = { state: "absent" as const, received: 0, total: 233_712_076 };

beforeEach(() => { setLocalePref("zh-TW"); });
afterEach(() => { owner.value = false; cleanup(); vi.restoreAllMocks(); resetAppState(); });

describe("SemanticIndexWidget", () => {
  it("says in plain words how many notes are ready", async () => {
    status({ ready: 12, total: 40, working: false });
    render(<SemanticIndexWidget ctx={ctx} />);
    expect(await screen.findByText("40 則筆記裡有 12 則準備好了，可以用意思找。")).toBeTruthy();
  });

  it("while working it reports progress, and when done it says all are ready", async () => {
    status({ ready: 5, total: 40, working: true });
    const { unmount } = render(<SemanticIndexWidget ctx={ctx} />);
    expect(await screen.findByText("正在準備你的筆記… 40 則裡已有 5 則好了。")).toBeTruthy();
    unmount();
    status({ ready: 40, total: 40, working: false });
    render(<SemanticIndexWidget ctx={ctx} />);
    expect(await screen.findByText("40 則筆記都準備好了，可以用意思找。")).toBeTruthy();
  });

  it("offline it says it needs a connection, with no technical words", () => {
    render(<SemanticIndexWidget ctx={{ online: false } as never} />);
    expect(screen.getByText("連上網路才看得到有多少筆記準備好了。")).toBeTruthy();
  });

  it("the owner downloads the model with one click and sees the size and how far it has got", async () => {
    asOwner();
    const read = vi.spyOn(reads.modules.semantic, "status")
      .mockResolvedValueOnce({ ready: 0, total: 3, working: false, searching: false, model: absent })
      .mockResolvedValue({ ready: 0, total: 3, working: false, searching: false, model: { ...absent, state: "downloading", received: 40_000_000 } });
    const post = vi.spyOn(semanticWriter, "downloadModel").mockResolvedValue({});
    render(<SemanticIndexWidget ctx={ctx} />);
    fireEvent.click(await screen.findByRole("button", { name: "下載模型（234 MB）" }));
    expect(await screen.findByText("40／234 MB")).toBeTruthy();
    expect(screen.getByRole("progressbar", { name: "正在下載模型" })).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
    expect(post).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalled();
    expect(screen.queryByText(/準備好/)).toBeNull(); // nothing searches by meaning yet: no count
  });

  it("a failed download says so and offers to try again; the previous model's count stays", async () => {
    asOwner();
    status({ ready: 3, total: 3, model: { ...absent, state: "failed" } });
    const post = vi.spyOn(semanticWriter, "downloadModel").mockResolvedValue({});
    render(<SemanticIndexWidget ctx={ctx} />);
    expect(await screen.findByText("下載失敗")).toBeTruthy();
    expect(screen.getByText("3 則筆記都準備好了，可以用意思找。")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "重試" }));
    await waitFor(() => expect(post).toHaveBeenCalledTimes(1));
  });

  it.each([
    ["failed", "disk_full", "下載失敗：伺服器的磁碟滿了"],
    ["failed", "no_network", "下載失敗：伺服器連不到下載網站"],
    ["ready", "cannot_load", "模型下載好了，但伺服器跑不起來，可能是記憶體不夠。之後會再試。"],
  ] as const)("says why in plain words (%s, %s)", async (state, reason, text) => {
    status({ model: { ...absent, state, reason } });
    render(<SemanticIndexWidget ctx={ctx} />);
    expect(await screen.findByRole("alert")).toHaveProperty("textContent", text);
  });

  it("someone else is offered no download", async () => {
    status({ model: absent });
    render(<SemanticIndexWidget ctx={ctx} />);
    expect(await screen.findByText("你還沒有需要準備的筆記。")).toBeTruthy();
    expect(screen.queryByRole("button")).toBeNull();
  });
});
