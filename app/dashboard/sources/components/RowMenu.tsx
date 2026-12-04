"use client";

import { MoreMenu, type MoreMenuItem } from "@/components/ui/more-menu";

export type RowMenuItem = MoreMenuItem;

/** "More options" menu for a source card or row (the shared MoreMenu, row-sized). */
export function RowMenu({ label, items }: { label: string; items: RowMenuItem[] }) {
  return <MoreMenu label={label} items={items} size="sm" className="src-source__more" triggerClassName="src-more-btn" menuClassName="src-menu" />;
}
