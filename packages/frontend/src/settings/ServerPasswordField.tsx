// The password of the owner's server, typed for one step the server asks a fresh proof for (MyDevicesSetting.tsx removing a device, StopKeepingCopy.tsx).
// The caller keeps the value and clears it; `problem` is the refusal in plain words.
import { FieldError, TextField } from "../components/ui";

export function ServerPasswordField({ label, value, onValue, problem }: { label: string; value: string; onValue: (value: string) => void; problem: string | null }) {
  return (
    <>
      <label className="join-devices-field">
        <span>{label}</span>
        <TextField type="password" autoComplete="current-password" value={value} onChange={(event) => onValue(event.target.value)} />
      </label>
      {problem && <FieldError>{problem}</FieldError>}
    </>
  );
}
