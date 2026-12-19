// Fixture: a tiny "which write wins" rule. The self-test changes it and checks what the gate says.
export function winner(a: { stamp: number; id: string }, b: { stamp: number; id: string }): "a" | "b" {
  if (a.stamp > b.stamp) return "a";
  if (a.stamp < b.stamp) return "b";
  return a.id > b.id ? "a" : "b";
}
