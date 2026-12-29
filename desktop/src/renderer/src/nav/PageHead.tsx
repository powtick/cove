import type { ReactNode } from "react";
import { PageBar } from "./PageBar";

/** A page without a sidebar begins as every other: the window's bar, and under it the page's name on the column's own edge with what is done from here. */
export function PageHead({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <PageBar />
      <header className="page-head shrink-0">
        <div className="page-column flex min-h-heading items-center gap-1">
          <h1 className="m-0 min-w-0 flex-1 truncate px-1 text-h1 text-text">{title}</h1>
          {children}
        </div>
      </header>
    </>
  );
}
