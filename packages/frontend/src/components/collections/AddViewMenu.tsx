import type { ComponentProps } from "react";
import AddViewPanel from "./AddViewPanel";
import { useAddView } from "./useAddView";

type Props = Omit<ComponentProps<typeof AddViewPanel>, "source"> & Parameters<typeof useAddView>[0];

/** The open menu owns its choices. The tab row keeps pending writes alive when the menu closes. */
export default function AddViewMenu({ popover, onEditFields, onClose, ...page }: Props) {
  const source = useAddView(page);
  return <AddViewPanel popover={popover} source={source} onEditFields={onEditFields} onClose={onClose} />;
}
