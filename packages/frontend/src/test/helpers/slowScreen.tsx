// A screen whose first load outlasts a findBy, as a cold chunk does on a busy machine (asyncWaitsForImports.test.tsx).
import { getConfig } from "@testing-library/dom";

await new Promise((resolve) => setTimeout(resolve, getConfig().asyncUtilTimeout + 200));

export default function SlowScreen() {
  return <p>loaded</p>;
}
