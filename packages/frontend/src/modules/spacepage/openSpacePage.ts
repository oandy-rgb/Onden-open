import { requestOpenFeature } from "../../lib/featureRequest";

export function openSpacePage(spaceId: string): void {
  requestOpenFeature("spacepage", { page: spaceId });
}
