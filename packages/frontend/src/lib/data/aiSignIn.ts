// The consent page for an AI program that signs in (backend services/aiSignInConsent.ts). Online only, never queued: a
// request runs out in ten minutes and the server decides every step.
//   const details = await aiSignIn.read({ id })              // or { user_code } for a program with no browser; 404: it ran out or was answered
//   const { redirect_to } = await aiSignIn.answer(details.id, choice)
import type { ConnectAnswer, ConnectChoice, ConnectDetails } from "@onden/contract";
import { api } from "../api";

const post = <T>(path: string, body: unknown) => api<T>(path, { method: "POST", body: JSON.stringify(body) });

export const aiSignIn = {
  read: (which: { id: string } | { user_code: string }) => post<ConnectDetails>("/api/oauth/requests/read", which),
  answer: (id: string, choice: ConnectChoice) => post<ConnectAnswer>("/api/oauth/requests/answer", { id, choice }),
};
