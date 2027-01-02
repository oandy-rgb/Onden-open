// The browser version setting this browser's own copy up, from the server page's Settings › My devices (docs/architecture/proposals/
// device-mode-choice-2026-12-24.md §2). It joins the server at the same address with the owner's password typed once, takes the notes, waits for
// the whole program, and only then hands the last step to the server page (lib/deviceMode.ts finishOnServerPage), which records the choice
// once no server page, open or closed, still holds anything.
// Until then the server page is still what this browser opens, and 取消 leaves it so. Plain words: this screen is before the app and its dictionary.

import { useEffect, useRef, useState } from "react";
import { admitThisBrowser, finishOnServerPage, goToServerPage } from "../lib/deviceMode";
import { ApiError } from "../lib/api";
import { peerPairing } from "../lib/data";
import { downloadProgramNow, keepProgramNow, useKeptProgram } from "../lib/keptProgram";
import { pageOrigin } from "../lib/pageUrl";
import { peerFailureText } from "../lib/peerStatus";
import { ensureWordingFor } from "../lib/serverErrors";
import { Button, FieldError } from "../components/ui";
import { ServerPasswordField } from "../settings/ServerPasswordField";
import "../settings/JoinDevicesSetting.css";

type Step = "asking" | "joining" | "joined";

const UNREACHABLE = "連不上伺服器。還沒有換，照常可以回去使用。";
const refusal = (error: unknown) => (error instanceof ApiError && error.status === 401
  ? "伺服器網頁已經登出。請按「取消」回去登入，再換一次。"
  : peerFailureText(error, UNREACHABLE));

export default function KeepingCopy({ persisted }: { persisted: boolean }) {
  const [step, setStep] = useState<Step>("asking");
  const [password, setPassword] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [leaving, setLeaving] = useState(false);
  const { copy } = useKeptProgram();
  const recorded = useRef(false);
  // an earlier try may have got this far: the notes are here, only the program was missing
  useEffect(() => { void peerPairing.hubState().then((state) => { if (state?.state === "joined") setStep("joined"); }, () => undefined); }, []);

  // no notes are shown on this page, so the download is started here
  useEffect(() => { if (step === "joined") keepProgramNow(); }, [step]);

  useEffect(() => {
    if (step !== "joined" || copy !== "ready" || recorded.current) return;
    recorded.current = true;
    if (!finishOnServerPage()) void Promise.resolve().then(() => setProblem("沒能記下選擇。請重新整理再試。"));
  }, [step, copy]);

  const join = async () => {
    setProblem(null);
    setStep("joining");
    try {
      let state = await peerPairing.hubState();
      if (state?.state !== "added" && state?.state !== "joined") {
        state = await peerPairing.startPairing(pageOrigin(), "瀏覽器");
        if (state.state !== "pairing") throw new ApiError(409, "{}");
        await admitThisBrowser(state, password);
        state = await peerPairing.collect();
      }
      if (state.state === "added") await peerPairing.join();
      setPassword("");
      setStep("joined");
    } catch (error) {
      if (error instanceof ApiError) await ensureWordingFor(error.code);
      setProblem(refusal(error));
      setStep("asking");
    }
  };

  const cancel = async () => {
    setLeaving(true);
    await peerPairing.cancel().catch(() => undefined);
    // Nothing here is erased: what an earlier try took may hold words written since (a choice the browser cleared), and an empty copy costs nothing.
    await goToServerPage("/");
  };

  const short = copy === "no-space" ? "這台放不下 Onden 的程式。請清出一些空間再試。"
    : copy === "unsupported" || copy === "released" ? "這個瀏覽器存不下 Onden 的程式。" : null;
  return (
    <main className="browser-app-status">
      <h1>改成自己存一份</h1>
      {!persisted ? (
        <p>這個瀏覽器沒有答應保留資料，可能自己清掉，所以這裡只能連著伺服器。把網頁加到主畫面，或在網站設定允許保留資料後再試。</p>
      ) : step === "joined" ? (
        <p role="status">筆記已經在這台。{short ?? (copy === "saving-data" ? "現在開著省流量，還沒下載程式。" : "正在下載程式，下載完就換好了。請先不要關掉。")}</p>
      ) : step === "joining" ? (
        <p role="status">正在把筆記抄到這台。請先不要關掉。</p>
      ) : (
        <>
          <p>打一次你在伺服器的密碼，筆記就會抄一份到這台。抄完之前，什麼都沒有換。</p>
          <ServerPasswordField label="你在伺服器的密碼" value={password} onValue={setPassword} problem={null} />
        </>
      )}
      {problem && <FieldError>{problem}</FieldError>}
      <div className="browser-app-status-actions">
        {persisted && step === "asking" && <Button type="button" onClick={() => void join()} disabled={password.length === 0 || leaving}>開始</Button>}
        {step === "joined" && copy === "saving-data" && <Button type="button" onClick={() => void downloadProgramNow()}>仍要下載</Button>}
        {(step !== "joined" || short || problem) && <Button type="button" variant="secondary" onClick={() => void cancel()} disabled={step === "joining" || leaving}>取消</Button>}
      </div>
    </main>
  );
}
