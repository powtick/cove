import { createContext } from "react";

/** The session whose page this is: a file or a link in its conversation opens beside it, on its device. */
export const PageSession = createContext<string | null>(null);
